//! Domínio `control-plane` (server/control-plane/controlPlaneRouter.ts) — Lote V.
//!
//! ## Enumeração das 41 rotas (todas com `requireAuth`)
//!
//! | # | Rota | Estado / motor | Situação |
//! |---|---|---|---|
//! | 1 | `GET /control-plane/health` | `killSwitchActive` + contagens estáticas | **migrada** |
//! | 2 | `GET /control-plane/capabilities` | manifesto estático (filtros) | **migrada** |
//! | 3 | `GET /control-plane/commands` | registro estático | **migrada** |
//! | 4 | `GET /control-plane/commands/help` | registro estático | **migrada** |
//! | 5 | `POST /control-plane/commands/resolve` | motor `matchCommands` | adiada (motor de comandos) |
//! | 6 | `POST /control-plane/commands/execute` | executor de capabilities + aprovações | adiada (executor) |
//! | 7 | `POST /control-plane/invoke` | executor de capabilities | adiada (executor) |
//! | 8 | `GET /control-plane/undo` | ledger em memória | **migrada** (header) |
//! | 9 | `POST /control-plane/undo/latest` | executa undo + auditoria | adiada (efeito real) |
//! | 10 | `POST /control-plane/undo/:id` | executa undo | adiada (efeito real) |
//! | 11 | `GET /control-plane/approvals` | `serverState.approvals` | **migrada** (header) |
//! | 12 | `POST /control-plane/approvals/:id/decide` | aprova e executa | adiada (executor/aprovações) |
//! | 13 | `POST /control-plane/live/session` | live session (muta) | adiada (live transport) |
//! | 14 | `GET /control-plane/live/sessions` | live sessions | adiada (live transport) |
//! | 15 | `GET /control-plane/live/session/:id` | live session | adiada (live transport) |
//! | 16 | `DELETE /control-plane/live/session/:id` | live session (muta) | adiada (live transport) |
//! | 17 | `POST /control-plane/live/session/:id/interrupt` | live session (muta) | adiada (live transport) |
//! | 18 | `POST /control-plane/live/session/:id/mute` | live session (muta) | adiada (live transport) |
//! | 19 | `POST /control-plane/live/session/:id/mode` | live session (muta) | adiada (live transport) |
//! | 20 | `POST /control-plane/context/snapshot` | grava snapshot em memória | adiada (muta estado) |
//! | 21 | `GET /control-plane/context` | snapshot em memória por usuário | adiada (estado por usuário) |
//! | 22 | `POST /control-plane/context/redact` | `redactPii` puro | **migrada** |
//! | 23 | `GET /control-plane/proactivity` | preferências (semeia) + decisão | adiada (muta estado + relógio) |
//! | 24 | `POST /control-plane/proactivity/suggest` | muta preferências | adiada (muta estado) |
//! | 25 | `POST /control-plane/proactivity/snooze` | muta preferências | adiada (muta estado) |
//! | 26 | `POST /control-plane/proactivity/configure` | muta preferências | adiada (muta estado) |
//! | 27 | `GET /control-plane/proactivity/queue` | fila + preview | adiada (estado do Node) |
//! | 28 | `POST /control-plane/proactivity/queue` | muta fila | adiada (muta estado) |
//! | 29 | `POST /control-plane/proactivity/tick` | executa tick | adiada (muta estado) |
//! | 30 | `GET /control-plane/memory/summaries` | store de resumos (SQLite + memória) | adiada (estado/limite) |
//! | 31 | `GET /control-plane/memory/summaries/:sessionId` | store de resumos | adiada (estado/limite) |
//! | 32 | `POST /control-plane/memory/summarize` | resume + grava | adiada (muta estado) |
//! | 33 | `GET /control-plane/metrics/summary` | métricas em memória + aprovações | adiada (estado do Node) |
//! | 34 | `GET /control-plane/metrics/trace` | métricas em memória | adiada (estado do Node) |
//! | 35 | `GET /control-plane/metrics/loops` | métricas + relógio | adiada (estado do Node) |
//! | 36 | `GET /control-plane/metrics/export` | SQLite + buffer em memória | adiada (dois donos do dado) |
//! | 37 | `GET /control-plane/metrics/cost` | telemetria + config híbrida | adiada (estado do Node) |
//! | 38 | `GET /control-plane/autonomy` | overrides + métricas | adiada (estado do Node) |
//! | 39 | `POST /control-plane/autonomy` | muta overrides | adiada (muta estado) |
//! | 40 | `GET /control-plane/mcp` | estático | **migrada** |
//! | 41 | `POST /control-plane/mcp` | executor MCP | adiada (executor) |
//!
//! ## Escritas
//!
//! Nenhuma rota de escrita foi migrada: as 21 restantes mutam estado volátil do
//! processo Node (live, proatividade, ledger de undo, métricas, autonomia,
//! contexto) ou executam capabilities/MCP (executor, aprovações, auditoria,
//! WebSocket). Um escritor Axum sem dono do estado criaria uma segunda fonte da
//! verdade, e o domínio não tem escrita persistida que o lease possa proteger.
//! `control-plane` não entra em `CALMON_RUST_WRITES`; a flag é inerte.
//!
//! ## Estado do Node via headers internos
//!
//! `X-Calmon-Kill-Switch` (`0|1`), `X-Calmon-Undo-Ledger` (JSON do ledger) e
//! `X-Calmon-Approvals` (JSON das aprovações). Ausente → 503; inválido ou acima
//! do teto → 400. O proxy OMITE estado acima do teto (nunca trunca) e o Express
//! atende. As demais migradas usam o manifesto estático gerado do Node
//! (`control_plane_manifest.json`, validado pelo contrato).
//!
//! ## Normalizações declaradas
//!
//! - `?limit` do undo é decimal; strings não decimais (ex.: `0x10`) caem em 20 no
//!   Axum, enquanto `Number()` do JS aceita hex (documentado, não exercitado).
//! - Query repetida (`?tag=a&tag=b`): o Express vê array e ignora o filtro; o
//!   Axum responde 400 por chave duplicada (não exercitado).
//! - `namespaces` é ordenado como o `.sort()` do JS (UTF-16); a ordem do Rust é
//!   por code point, idêntica para os namespaces ASCII atuais.
//! - O corpo inválido do `POST /context/redact` reproduz as mensagens do zod v4;
//!   JSON malformado é normalizado (Express `invalid_json` × rejeição do Axum).

use std::sync::OnceLock;

use axum::extract::Query;
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

/// `serverState.killSwitchActive` (`1`/`0`). Ausente = false, como no `system`.
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
/// Ledger de undo em memória (`listUndo(100)` no proxy).
const UNDO_LEDGER_HEADER: &str = "x-calmon-undo-ledger";
/// `serverState.approvals` serializado pelo proxy.
const APPROVALS_HEADER: &str = "x-calmon-approvals";

/// Ledger bounded em 100 entradas pequenas (`id`, rótulo, ator, datas).
pub const MAX_UNDO_LEDGER_HEADER_BYTES: usize = 12_288;
/// Aprovações carregam o payload da capability; acima do teto o proxy omite.
pub const MAX_APPROVALS_HEADER_BYTES: usize = 32_768;

const MANIFEST_JSON: &str = include_str!("control_plane_manifest.json");

#[derive(Debug, Deserialize)]
struct Manifest {
    capabilities: Vec<Value>,
    commands: Vec<Value>,
    command_groups: Vec<Value>,
}

fn manifest() -> &'static Manifest {
    static MANIFEST: OnceLock<Manifest> = OnceLock::new();
    MANIFEST.get_or_init(|| {
        serde_json::from_str(MANIFEST_JSON).expect("manifesto estático do control-plane inválido")
    })
}

pub fn router(state: AppState) -> Router<AppState> {
    let session_routes = Router::new()
        .route("/api/v1/control-plane/health", get(health))
        .route("/api/v1/control-plane/capabilities", get(capabilities))
        .route("/api/v1/control-plane/commands", get(commands))
        .route("/api/v1/control-plane/commands/help", get(commands_help))
        .route("/api/v1/control-plane/undo", get(undo))
        .route("/api/v1/control-plane/approvals", get(approvals))
        .route("/api/v1/control-plane/context/redact", post(redact))
        .route("/api/v1/control-plane/mcp", get(mcp))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

fn kill_switch(headers: &HeaderMap) -> Result<bool, ApiError> {
    match headers.get(KILL_SWITCH_HEADER) {
        None => Ok(false),
        Some(value) => match value.to_str() {
            Ok("1") => Ok(true),
            Ok("0") => Ok(false),
            _ => Err(ApiError::bad_request(
                "invalid_kill_switch_header",
                "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
            )),
        },
    }
}

/// `GET /control-plane/health`.
async fn health(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "ok": true,
        "capabilities": manifest().capabilities.len(),
        "commands": manifest().commands.len(),
        "kill_switch_active": kill_switch(&headers)?,
    })))
}

#[derive(Debug, Deserialize)]
struct CapabilitiesQuery {
    namespace: Option<String>,
    risk: Option<String>,
    tag: Option<String>,
}

/// `GET /control-plane/capabilities?namespace=&risk=&tag=`.
async fn capabilities(Query(query): Query<CapabilitiesQuery>) -> Json<Value> {
    let capabilities: Vec<Value> = manifest()
        .capabilities
        .iter()
        .filter(|capability| matches_capability(capability, &query))
        .cloned()
        .collect();
    // `Array.from(new Set(listCapabilities().map(c => c.namespace))).sort()`:
    // o conjunto usa TODAS as capacidades, não as filtradas.
    let namespaces: Vec<String> = {
        let mut unique = std::collections::BTreeSet::new();
        for capability in &manifest().capabilities {
            if let Some(namespace) = capability["namespace"].as_str() {
                unique.insert(namespace.to_owned());
            }
        }
        unique.into_iter().collect()
    };
    Json(json!({
        "total": capabilities.len(),
        "namespaces": namespaces,
        "capabilities": capabilities,
    }))
}

fn matches_capability(capability: &Value, query: &CapabilitiesQuery) -> bool {
    if let Some(namespace) = &query.namespace {
        let by_namespace = capability["namespace"].as_str() == Some(namespace.as_str());
        let by_prefix = capability["id"]
            .as_str()
            .map(|id| id.starts_with(&format!("{namespace}.")))
            .unwrap_or(false);
        if !by_namespace && !by_prefix {
            return false;
        }
    }
    if let Some(risk) = &query.risk {
        if capability["risk"].as_str() != Some(risk.as_str()) {
            return false;
        }
    }
    if let Some(tag) = &query.tag {
        let has_tag = capability["tags"]
            .as_array()
            .map(|tags| tags.iter().any(|value| value.as_str() == Some(tag.as_str())))
            .unwrap_or(false);
        if !has_tag {
            return false;
        }
    }
    true
}

/// `GET /control-plane/commands`.
async fn commands() -> Json<Value> {
    Json(json!({
        "total": manifest().commands.len(),
        "commands": manifest().commands.clone(),
    }))
}

/// `GET /control-plane/commands/help`.
async fn commands_help() -> Json<Value> {
    Json(json!({ "groups": manifest().command_groups.clone() }))
}

/// `GET /control-plane/mcp` (manifesto estático; o POST executor é adiado).
async fn mcp() -> Json<Value> {
    Json(json!({
        "protocolVersion": "2025-06-18",
        "server": "calmon-studio-control-plane",
        "tools": manifest().capabilities.len(),
        "endpoint": "/control-plane/mcp",
    }))
}

#[derive(Debug, Deserialize)]
struct UndoQuery {
    limit: Option<String>,
}

/// `GET /control-plane/undo?limit=`.
async fn undo(headers: HeaderMap, Query(query): Query<UndoQuery>) -> Result<Json<Value>, ApiError> {
    let entries = state_header_array(
        &headers,
        UNDO_LEDGER_HEADER,
        MAX_UNDO_LEDGER_HEADER_BYTES,
        "invalid_undo_ledger_header",
    )?;
    let take = slice_end(js_limit(query.limit.as_deref()), entries.len());
    Ok(Json(json!({
        "entries": entries.into_iter().take(take).collect::<Vec<_>>(),
    })))
}

/// `Number(raw) || 20` do Express.
fn js_limit(raw: Option<&str>) -> f64 {
    let value = raw
        .map(|text| text.trim().parse::<f64>().unwrap_or(f64::NAN))
        .unwrap_or(f64::NAN);
    if value == 0.0 || value.is_nan() {
        20.0
    } else {
        value
    }
}

/// `array.slice(0, Math.max(0, limit))` (ToIntegerOrInfinity trunca para zero).
fn slice_end(limit: f64, len: usize) -> usize {
    let limit = limit.max(0.0);
    if limit == f64::INFINITY {
        return len;
    }
    let truncated = limit.trunc();
    if truncated >= len as f64 {
        len
    } else {
        truncated as usize
    }
}

#[derive(Debug, Deserialize)]
struct ApprovalsQuery {
    status: Option<String>,
}

/// `GET /control-plane/approvals?status=pending|all|<status>`.
async fn approvals(
    headers: HeaderMap,
    Query(query): Query<ApprovalsQuery>,
) -> Result<Json<Value>, ApiError> {
    let approvals = state_header_array(
        &headers,
        APPROVALS_HEADER,
        MAX_APPROVALS_HEADER_BYTES,
        "invalid_approvals_header",
    )?;
    let status = query.status.unwrap_or_else(|| "pending".to_owned());
    let filtered: Vec<Value> = approvals
        .into_iter()
        .filter(|item| status == "all" || item["status"].as_str() == Some(status.as_str()))
        .collect();
    Ok(Json(json!({ "approvals": filtered })))
}

/// `POST /control-plane/context/redact` (`ContextRedactSchema` do Express).
async fn redact(Json(body): Json<Value>) -> Response {
    match validate_redact_body(&body) {
        Ok(text) => {
            let (text, found) = redact_pii(&text);
            Json(json!({ "text": text, "found": found })).into_response()
        }
        Err(payload) => (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    }
}

/// Validação do zod v4 (`{text: string().min(1).max(60_000)}` + `.strict()`),
/// com as mesmas mensagens e o mesmo envelope de `parseBody`.
fn validate_redact_body(body: &Value) -> Result<String, Value> {
    let Some(object) = body.as_object() else {
        return Err(validation_payload(vec![(
            "_root",
            format!(
                "Invalid input: expected object, received {}",
                json_type_name(body)
            ),
        )]));
    };

    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let text = match object.get("text") {
        None => {
            fields.push((
                "text",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            // `.max()` do zod conta unidades UTF-16 (`value.length`).
            let length = text.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "text",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 60_000 {
                fields.push((
                    "text",
                    "Too big: expected string to have <=60000 characters".to_owned(),
                ));
                None
            } else {
                Some(text.clone())
            }
        }
        Some(other) => {
            fields.push((
                "text",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };

    let extras: Vec<&String> = object
        .keys()
        .filter(|key| key.as_str() != "text")
        .collect();
    if !extras.is_empty() {
        let quoted = extras
            .iter()
            .map(|key| format!("\"{key}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let message = if extras.len() == 1 {
            format!("Unrecognized key: {quoted}")
        } else {
            format!("Unrecognized keys: {quoted}")
        };
        fields.push(("_root", message));
    }

    if fields.is_empty() {
        Ok(text.unwrap_or_default())
    } else {
        Err(validation_payload(fields))
    }
}

fn validation_payload(fields: Vec<(&str, String)>) -> Value {
    let mut map = Map::new();
    for (key, message) in fields {
        map.insert(key.to_owned(), Value::String(message));
    }
    json!({ "error": { "code": "validation_error", "fields": map } })
}

fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Regras do `PII_RULES` do `contextService.ts`, na mesma ordem. `(?-u)`
/// mantém `\b`, `\d`, `\s` e as classes com a semântica ASCII do JS (o
/// `\s` do JS ainda aceita espaços Unicode; diferença documentada).
const PII_RULES: &[(&str, &str)] = &[
    ("cpf", r"(?-u)\b[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}\b"),
    (
        "cnpj",
        r"(?-u)\b[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}\b",
    ),
    (
        "email",
        r"(?i-u)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b",
    ),
    (
        "phone",
        r"(?-u)(?:\+?55\s*)?\(?[0-9]{2}\)?\s*9?[0-9]{4}[-.\s]?[0-9]{4}\b",
    ),
    ("credit_card", r"(?-u)\b(?:[0-9][ -]*?){13,16}\b"),
    (
        "api_key",
        r"(?-u)\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b",
    ),
];

fn redact_pii(text: &str) -> (String, Vec<&'static str>) {
    let mut output = text.to_owned();
    let mut found = Vec::new();
    for (name, pattern) in PII_RULES {
        let re = regex::Regex::new(pattern).expect("regra de PII válida");
        if re.is_match(&output) {
            found.push(*name);
            let replacement = format!("[{}_REDACTED]", name.to_ascii_uppercase());
            output = re.replace_all(&output, replacement.as_str()).into_owned();
        }
    }
    (output, found)
}

/// Header interno obrigatório com um array JSON. Ausente → 503; não ASCII,
/// acima do teto ou fora do tipo → 400.
fn state_header_array(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} inválido (não ASCII)."),
        )
    })?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} excede {max_bytes} bytes."),
        ));
    }
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um array JSON."),
        )
    })?;
    match parsed {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um array JSON."),
        )),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    struct Response {
        status: StatusCode,
        json: serde_json::Value,
    }

    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = if let Some(body) = body {
            builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        Response { status, json }
    }

    async fn app() -> (AppState, Fixture) {
        let fixture = FixtureBuilder::new().await.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn auth_headers() -> Vec<(&'static str, &'static str)> {
        vec![("x-calmon-session", SESSION)]
    }

    #[tokio::test]
    async fn todas_as_migradas_sem_sessao_respondem_401_no_envelope() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/control-plane/health"),
            (Method::GET, "/api/v1/control-plane/capabilities"),
            (Method::GET, "/api/v1/control-plane/commands"),
            (Method::GET, "/api/v1/control-plane/commands/help"),
            (Method::GET, "/api/v1/control-plane/undo"),
            (Method::GET, "/api/v1/control-plane/approvals"),
            (Method::POST, "/api/v1/control-plane/context/redact"),
            (Method::GET, "/api/v1/control-plane/mcp"),
        ] {
            let response = send(state.clone(), method, uri, &[], Some("{}")).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }

    #[tokio::test]
    async fn health_reflete_o_kill_switch_do_header() {
        let (state, _fixture) = app().await;
        let mut headers = auth_headers();

        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/health",
            &headers,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["ok"], true);
        assert_eq!(response.json["kill_switch_active"], false);

        headers.push(("x-calmon-kill-switch", "1"));
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/health",
            &headers,
            None,
        )
        .await;
        assert_eq!(response.json["kill_switch_active"], true);

        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/health",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "x")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_kill_switch_header");
    }

    #[tokio::test]
    async fn health_usa_as_contagens_do_manifesto() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/health",
            &auth_headers(),
            None,
        )
        .await;
        let manifest = super::manifest();
        assert_eq!(
            response.json["capabilities"],
            manifest.capabilities.len()
        );
        assert_eq!(response.json["commands"], manifest.commands.len());
    }

    #[tokio::test]
    async fn capabilities_filtra_por_namespace_risk_e_tag() {
        let (state, _fixture) = app().await;
        let first = super::manifest().capabilities[0].clone();
        let namespace = first["namespace"].as_str().unwrap();
        let risk = first["risk"].as_str().unwrap();

        let response = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/control-plane/capabilities?namespace={namespace}&risk={risk}"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let expected = super::manifest()
            .capabilities
            .iter()
            .filter(|capability| {
                capability["namespace"].as_str() == Some(namespace)
                    && capability["risk"].as_str() == Some(risk)
            })
            .count();
        assert_eq!(response.json["total"], expected);
        let namespaces = response.json["namespaces"].as_array().unwrap();
        assert!(namespaces.iter().any(|value| value == namespace));
    }

    #[tokio::test]
    async fn capabilities_por_prefixo_de_id_e_tag() {
        let (state, _fixture) = app().await;
        let id = super::manifest().capabilities[0]["id"].as_str().unwrap();
        let prefix = id.split('.').next().unwrap();
        let response = send(
            state,
            Method::GET,
            &format!("/api/v1/control-plane/capabilities?namespace={prefix}"),
            &auth_headers(),
            None,
        )
        .await;
        let expected = super::manifest()
            .capabilities
            .iter()
            .filter(|capability| {
                capability["namespace"].as_str() == Some(prefix)
                    || capability["id"].as_str().unwrap().starts_with(&format!("{prefix}."))
            })
            .count();
        assert_eq!(response.json["total"], expected);
    }

    #[tokio::test]
    async fn commands_e_help_espelham_o_manifesto() {
        let (state, _fixture) = app().await;
        let commands = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/commands",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(commands.status, StatusCode::OK);
        assert_eq!(commands.json["total"], super::manifest().commands.len());

        let help = send(
            state,
            Method::GET,
            "/api/v1/control-plane/commands/help",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(help.status, StatusCode::OK);
        assert_eq!(
            help.json["groups"].as_array().unwrap().len(),
            super::manifest().command_groups.len()
        );
    }

    #[tokio::test]
    async fn mcp_get_e_estatico() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/mcp",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["protocolVersion"], "2025-06-18");
        assert_eq!(response.json["endpoint"], "/control-plane/mcp");
        assert_eq!(response.json["tools"], super::manifest().capabilities.len());
    }

    #[tokio::test]
    async fn undo_respeita_limit_como_o_slice_do_js() {
        let (state, _fixture) = app().await;
        let ledger = r#"[{"id":"u1"},{"id":"u2"},{"id":"u3"}]"#;
        let headers = || {
            vec![
                ("x-calmon-session", SESSION),
                ("x-calmon-undo-ledger", ledger),
            ]
        };
        for (limit, expected) in [
            ("2", 2usize),
            ("abc", 3),
            ("0", 3),
            ("-5", 0),
            ("2.9", 2),
            ("100", 3),
        ] {
            let response = send(
                state.clone(),
                Method::GET,
                &format!("/api/v1/control-plane/undo?limit={limit}"),
                &headers(),
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "limit={limit}");
            assert_eq!(
                response.json["entries"].as_array().unwrap().len(),
                expected,
                "limit={limit}"
            );
        }
    }

    #[tokio::test]
    async fn undo_sem_header_503_e_header_invalido_400() {
        let (state, _fixture) = app().await;
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/undo",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");

        let invalid = send(
            state,
            Method::GET,
            "/api/v1/control-plane/undo",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-undo-ledger", "{nao-e-array"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_undo_ledger_header");
    }

    #[tokio::test]
    async fn approvals_filtra_por_status() {
        let (state, _fixture) = app().await;
        let approvals = r#"[{"id":"a1","status":"pending"},{"id":"a2","status":"executed"},{"id":"a3"}]"#;
        let headers = |status: Option<&'static str>| {
            let mut headers = vec![
                ("x-calmon-session", SESSION),
                ("x-calmon-approvals", approvals),
            ];
            if let Some(status) = status {
                headers.push(("status", status));
            }
            headers
        };

        let default = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/approvals",
            &headers(None),
            None,
        )
        .await;
        assert_eq!(default.json["approvals"].as_array().unwrap().len(), 1);
        assert_eq!(default.json["approvals"][0]["id"], "a1");

        let all = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/approvals?status=all",
            &headers(Some("all")),
            None,
        )
        .await;
        assert_eq!(all.json["approvals"].as_array().unwrap().len(), 3);

        let executed = send(
            state,
            Method::GET,
            "/api/v1/control-plane/approvals?status=executed",
            &headers(Some("executed")),
            None,
        )
        .await;
        assert_eq!(executed.json["approvals"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn redact_espelha_as_regras_de_pii() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some(r#"{"text":"CPF 123.456.789-00, email a.b@example.com, chave sk-abcdefghijklmnopqrst"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["text"],
            "CPF [CPF_REDACTED], email [EMAIL_REDACTED], chave [API_KEY_REDACTED]"
        );
        assert_eq!(response.json["found"], serde_json::json!(["cpf", "email", "api_key"]));
    }

    #[tokio::test]
    async fn redact_invalido_422_com_o_envelope_do_parse_body() {
        let (state, _fixture) = app().await;
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(missing.json["error"]["code"], "validation_error");
        assert_eq!(
            missing.json["error"]["fields"]["text"],
            "Invalid input: expected string, received undefined"
        );

        let extra = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some(r#"{"text":"x","extra":1}"#),
        )
        .await;
        assert_eq!(extra.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            extra.json["error"]["fields"]["_root"],
            "Unrecognized key: \"extra\""
        );
    }

    #[tokio::test]
    async fn redact_cookie_sem_csrf_403_e_troca_de_senha_403() {
        let (state, _fixture) = app().await;
        let csrf = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[("cookie", "calmon_session=sess-ana")],
            Some(r#"{"text":"x"}"#),
        )
        .await;
        assert_eq!(csrf.status, StatusCode::FORBIDDEN);
        assert_eq!(csrf.json["code"], "forbidden");
        assert!(csrf.json.get("error").is_none());

        let password = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[("x-calmon-session", "sess-dora-troca")],
            Some(r#"{"text":"x"}"#),
        )
        .await;
        assert_eq!(password.status, StatusCode::FORBIDDEN);
        assert_eq!(password.json["code"], "password_change_required");
    }

    #[tokio::test]
    async fn redact_cookie_com_double_submit_passa() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=token"),
                ("x-csrf-token", "token"),
            ],
            Some(r#"{"text":"sem pii"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["text"], "sem pii");
    }

    /// As 33 adiadas continuam no Express: o Axum responde 404 (ou 405 quando o
    /// caminho existe só em outro método). Qualquer rota nova no Axum sem
    /// contrato documentado quebra este teste.
    #[tokio::test]
    async fn dominio_control_plane_adiado_continua_fora_do_axum() {
        let (state, _fixture) = app().await;
        let deferred: &[(Method, &str)] = &[
            (Method::POST, "/api/v1/control-plane/commands/resolve"),
            (Method::POST, "/api/v1/control-plane/commands/execute"),
            (Method::POST, "/api/v1/control-plane/invoke"),
            (Method::POST, "/api/v1/control-plane/undo/latest"),
            (Method::POST, "/api/v1/control-plane/undo/u1"),
            (Method::POST, "/api/v1/control-plane/approvals/a1/decide"),
            (Method::POST, "/api/v1/control-plane/live/session"),
            (Method::GET, "/api/v1/control-plane/live/sessions"),
            (Method::GET, "/api/v1/control-plane/live/session/l1"),
            (Method::DELETE, "/api/v1/control-plane/live/session/l1"),
            (Method::POST, "/api/v1/control-plane/live/session/l1/interrupt"),
            (Method::POST, "/api/v1/control-plane/live/session/l1/mute"),
            (Method::POST, "/api/v1/control-plane/live/session/l1/mode"),
            (Method::POST, "/api/v1/control-plane/context/snapshot"),
            (Method::GET, "/api/v1/control-plane/context"),
            (Method::GET, "/api/v1/control-plane/proactivity"),
            (Method::POST, "/api/v1/control-plane/proactivity/suggest"),
            (Method::POST, "/api/v1/control-plane/proactivity/snooze"),
            (Method::POST, "/api/v1/control-plane/proactivity/configure"),
            (Method::GET, "/api/v1/control-plane/proactivity/queue"),
            (Method::POST, "/api/v1/control-plane/proactivity/queue"),
            (Method::POST, "/api/v1/control-plane/proactivity/tick"),
            (Method::GET, "/api/v1/control-plane/memory/summaries"),
            (Method::GET, "/api/v1/control-plane/memory/summaries/s1"),
            (Method::POST, "/api/v1/control-plane/memory/summarize"),
            (Method::GET, "/api/v1/control-plane/metrics/summary"),
            (Method::GET, "/api/v1/control-plane/metrics/trace"),
            (Method::GET, "/api/v1/control-plane/metrics/loops"),
            (Method::GET, "/api/v1/control-plane/metrics/export"),
            (Method::GET, "/api/v1/control-plane/metrics/cost"),
            (Method::GET, "/api/v1/control-plane/autonomy"),
            (Method::POST, "/api/v1/control-plane/autonomy"),
            (Method::POST, "/api/v1/control-plane/mcp"),
        ];
        assert_eq!(deferred.len(), 33);
        for (method, uri) in deferred {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &auth_headers(),
                Some("{}"),
            )
            .await;
            let expected = if *uri == "/api/v1/control-plane/mcp" {
                StatusCode::METHOD_NOT_ALLOWED
            } else {
                StatusCode::NOT_FOUND
            };
            assert_eq!(response.status, expected, "{method} {uri}");
        }
    }
}
