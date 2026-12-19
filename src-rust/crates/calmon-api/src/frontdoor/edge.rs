//! Cabeçalhos de borda do frontdoor: CORS/Origin e headers de segurança.
//!
//! No modo frontdoor o Express deixa de ser a primeira camada HTTP: ele
//! continua aplicando `corsAllowlist()` nas respostas que produz (e o proxy as
//! repassa intactas), mas as respostas servidas pelo Axum precisam dos mesmos
//! cabeçalhos. Esta camada:
//!
//! - replica a allowlist do Express (`corsAllowlist.ts`) para respostas locais;
//! - NUNCA sobrescreve cabeçalhos já presentes (nada é duplicado ou removido);
//! - responde ao preflight OPTIONS como o Express (204 permitido / 403 negado);
//! - reaplica os headers de `securityHeaders.ts` quando ausentes.
//!
//! CSRF continua onde sempre esteve: o guard de origem/token roda no Express
//! para as rotas dele e no `csrf_origin_guard` do Axum para as rotas migradas.

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;

use crate::auth::{allowed_csrf_origins, normalize_origin};
use crate::state::AppState;

const ALLOWED_METHODS: &str = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";
const ALLOWED_HEADERS: &str = "Accept, Accept-Language, Authorization, Cache-Control, Content-Language, Content-Type, If-Match, If-None-Match, Pragma, Range, X-calmon-Session, X-CSRF-Token, X-Correlation-ID, X-Force-Refresh, X-Request-ID, X-Requested-With";
const EXPOSED_HEADERS: &str = "Accept-Ranges, Content-Disposition, Content-Range, X-Correlation-ID";

fn append_vary_origin(headers: &mut HeaderMap) {
    let existing: Vec<String> = headers
        .get_all(header::VARY)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(|value| value.to_ascii_lowercase())
        .collect();
    if existing.is_empty() {
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    } else if !existing.iter().any(|value| value.contains("origin")) {
        // `res.vary('Origin')` do Express reescreve o header com a lista unida.
        let joined = headers
            .get_all(header::VARY)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .collect::<Vec<_>>()
            .join(", ");
        if let Ok(value) = HeaderValue::from_str(&format!("{joined}, Origin")) {
            headers.insert(header::VARY, value);
        }
    }
}

fn set_if_absent(headers: &mut HeaderMap, name: HeaderName, value: &'static str) {
    if !headers.contains_key(&name) {
        headers.insert(name, HeaderValue::from_static(value));
    }
}

/// Middleware de borda aplicado só no modo frontdoor.
pub(crate) async fn edge_layer(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let Some(_config) = state.frontdoor.clone() else {
        return next.run(req).await;
    };

    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let is_preflight = req.method() == Method::OPTIONS
        && req
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);

    let allowed = origin
        .as_deref()
        .and_then(normalize_origin)
        .map(|normalized| {
            let configured = std::env::var("calmon_ALLOWED_ORIGINS").unwrap_or_default();
            let is_production = std::env::var("NODE_ENV")
                .map(|value| value.trim().eq_ignore_ascii_case("production"))
                .unwrap_or(false);
            allowed_csrf_origins(req.headers(), &configured, is_production).contains(&normalized)
        })
        .unwrap_or(false);

    // Preflight: mesma decisão do Express, sem chegar ao roteador.
    if is_preflight && origin.is_some() {
        let mut response = if allowed {
            Response::builder()
                .status(StatusCode::NO_CONTENT)
                .body(axum::body::Body::empty())
                .expect("preflight")
        } else {
            Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(axum::body::Body::empty())
                .expect("preflight negado")
        };
        if allowed {
            let headers = response.headers_mut();
            if let Some(origin) = origin.as_deref().and_then(normalize_origin) {
                if let Ok(value) = HeaderValue::from_str(&origin) {
                    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
                }
            }
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
                HeaderValue::from_static("true"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static(ALLOWED_METHODS),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(ALLOWED_HEADERS),
            );
            headers.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("600"),
            );
        }
        append_vary_origin(response.headers_mut());
        return response;
    }

    let mut response = next.run(req).await;
    let is_upgrade = response.status() == StatusCode::SWITCHING_PROTOCOLS;
    let headers = response.headers_mut();
    append_vary_origin(headers);

    if allowed {
        if let Some(origin) = origin.as_deref().and_then(normalize_origin) {
            if !headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN) {
                if let Ok(value) = HeaderValue::from_str(&origin) {
                    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
                    headers.insert(
                        header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
                        HeaderValue::from_static("true"),
                    );
                    headers.insert(
                        header::ACCESS_CONTROL_EXPOSE_HEADERS,
                        HeaderValue::from_static(EXPOSED_HEADERS),
                    );
                }
            }
        }
    }

    // Mesmos headers do `securityHeaders()` do Express quando o upstream não
    // os trouxe (respostas locais). Num 101 de upgrade nada disso se aplica.
    if !is_upgrade {
        set_if_absent(
            headers,
            HeaderName::from_static("x-content-type-options"),
            "nosniff",
        );
        set_if_absent(
            headers,
            HeaderName::from_static("referrer-policy"),
            "strict-origin-when-cross-origin",
        );
        set_if_absent(
            headers,
            HeaderName::from_static("x-frame-options"),
            "SAMEORIGIN",
        );
        set_if_absent(
            headers,
            HeaderName::from_static("permissions-policy"),
            "camera=(), microphone=(self), geolocation=(), payment=()",
        );
    }

    response
}
