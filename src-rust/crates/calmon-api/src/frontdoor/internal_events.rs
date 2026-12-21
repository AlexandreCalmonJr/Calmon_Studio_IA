//! `POST /internal/realtime/broadcast` servido pelo Axum quando ele é dono
//! dos clientes WebSocket (`CALMON_RUST_WS=1`).
//!
//! Origem Node: o endpoint homônimo de `server.ts:652-722`, que recebe
//! `{type, payload, target?}` da ponte Axum → Express. Com o WebSocket nativo,
//! a direção inverte: o Express continua produzindo eventos
//! (`broadcastRealtimeEvent`/`sendRealtimeEventToTarget`) e os reencaminha
//! para o hub do Axum por este endpoint.
//!
//! Contrato preservado do Express:
//! - só loopback (`403` fora dele), token interno obrigatório
//!   (`CALMON_INTERNAL_EVENT_TOKEN`, comparação em tempo constante → `401`);
//! - corpo JSON ≤ 16 KB (`413` do `payloadErrorHandler`), JSON inválido
//!   (`400 invalid_json`);
//! - `type` de 1-64 caracteres `[A-Za-z0-9_.:-]` e `target` restrito a
//!   `sessionId`/`username` (`400 api_error`);
//! - evento normalizado acima de 16 KB → `413 payload_too_large`;
//! - sucesso: `{ok:true}` depois de entregar no [`crate::control_plane::realtime`].
//!
//! Diferença declarada: sem `Content-Type: application/json` o corpo é
//! ignorado (o `express.json` não parseia), então `type` ausente vira o mesmo
//! `400` de tipo inválido.

use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Map, Value};

use crate::event_bridge::{
    InternalToken, RealtimeEvent, RealtimeTarget, INTERNAL_EVENT_TOKEN_HEADER, MAX_EVENT_BODY_BYTES,
};
use crate::state::AppState;

fn json_response(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn payload_too_large() -> Response {
    json_response(
        StatusCode::PAYLOAD_TOO_LARGE,
        json!({
            "error": "Payload Too Large",
            "detail": "Corpo da requisição excede o limite desta rota.",
            "code": "payload_too_large",
            "status": 413,
        }),
    )
}

fn invalid_event_size() -> Response {
    json_response(
        StatusCode::PAYLOAD_TOO_LARGE,
        json!({
            "detail": "Evento excede o limite de 16 KB.",
            "code": "payload_too_large",
        }),
    )
}

fn api_error(detail: &str) -> Response {
    json_response(
        StatusCode::BAD_REQUEST,
        json!({ "detail": detail, "code": "api_error" }),
    )
}

fn is_loopback(peer: Option<SocketAddr>) -> bool {
    peer.is_some_and(|addr| addr.ip().is_loopback())
}

fn token_matches(token: &InternalToken, headers: &HeaderMap) -> bool {
    let provided = headers
        .get(INTERNAL_EVENT_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    token.matches(provided)
}

/// `true` quando o corpo deve ser interpretado como JSON (mesmo critério do
/// `express.json`, que só parseia `application/json`).
fn is_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        .unwrap_or(false)
}

fn valid_event_type(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':' | b'-'))
}

/// Extrai e valida o evento do corpo, devolvendo erro HTTP no formato do
/// Express ou o evento pronto para o hub.
fn parse_event(body: &Value) -> Result<RealtimeEvent, Response> {
    let event_type = match body.get("type").and_then(Value::as_str) {
        Some(value) => value.trim(),
        None => "",
    };
    if !valid_event_type(event_type) {
        return Err(api_error(
            "Campo type inválido (1-64 caracteres [A-Za-z0-9_.:-]).",
        ));
    }

    let mut target: Option<RealtimeTarget> = None;
    if let Some(raw_target) = body.get("target") {
        let Some(object) = raw_target.as_object() else {
            return Err(api_error("Campo target inválido."));
        };
        let session_id = object
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let username = object.get("username").and_then(Value::as_str).unwrap_or("");
        if session_id.is_empty() && username.is_empty() {
            return Err(api_error("target exige sessionId ou username."));
        }
        target = Some(RealtimeTarget {
            session_id: (!session_id.is_empty()).then(|| session_id.to_owned()),
            username: (!username.is_empty()).then(|| username.to_owned()),
        });
    }

    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    // Mesma checagem do Express: tamanho do evento JÁ normalizado.
    let mut normalized = Map::new();
    normalized.insert("type".to_owned(), Value::String(event_type.to_owned()));
    normalized.insert("payload".to_owned(), payload.clone());
    if let Some(target) = target.as_ref() {
        if let Ok(value) = serde_json::to_value(target) {
            normalized.insert("target".to_owned(), value);
        }
    }
    if Value::Object(normalized).to_string().len() > MAX_EVENT_BODY_BYTES {
        return Err(invalid_event_size());
    }

    Ok(RealtimeEvent {
        event_type: event_type.to_owned(),
        payload,
        target,
    })
}

/// Handler do endpoint interno. Só é registrado com `CALMON_RUST_WS=1` e um
/// token configurado; o guard de token aqui é defensivo.
pub(crate) async fn broadcast(State(state): State<AppState>, req: Request) -> Response {
    let Some(token) = state.internal_event_token.as_ref() else {
        return crate::error::not_found().await.into_response();
    };
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    let provided_token_ok = token_matches(token, req.headers());
    let json_content_type = is_json_content_type(req.headers());
    let bytes = match axum::body::to_bytes(req.into_body(), MAX_EVENT_BODY_BYTES + 1).await {
        Ok(bytes) => bytes,
        Err(_) => return payload_too_large(),
    };
    if bytes.len() > MAX_EVENT_BODY_BYTES {
        return payload_too_large();
    }
    let body = if json_content_type && !bytes.is_empty() {
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(value) => value,
            Err(_) => {
                return json_response(
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": "Bad Request",
                        "detail": "JSON inválido no corpo da requisição.",
                        "code": "invalid_json",
                        "status": 400,
                    }),
                )
            }
        }
    } else {
        Value::Null
    };

    // Ordem do Express: o parser de corpo roda antes (413/400), depois
    // loopback, token e validação do evento.
    if !is_loopback(peer) {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({
                "detail": "Endpoint interno acessível apenas por loopback.",
                "code": "forbidden",
            }),
        );
    }
    if !provided_token_ok {
        return json_response(
            StatusCode::UNAUTHORIZED,
            json!({ "detail": "Token interno inválido.", "code": "unauthorized" }),
        );
    }

    let event = match parse_event(&body) {
        Ok(event) => event,
        Err(response) => return response,
    };
    state.publish_realtime(&event);
    json_response(StatusCode::OK, json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::routing::post;
    use axum::Router;
    use http_body_util::BodyExt;
    use serde_json::Value;
    use tokio::sync::mpsc;
    use tower::ServiceExt;

    use super::*;

    fn test_state() -> AppState {
        AppState::new("internal-events-test")
            .with_native_ws(true)
            .with_internal_event_token(InternalToken::new("token-de-teste").unwrap())
    }

    fn app(state: AppState) -> Router {
        Router::new()
            .route("/internal/realtime/broadcast", post(broadcast))
            .with_state(state)
    }

    fn request(peer: Option<SocketAddr>, token: Option<&str>, body: &str) -> Request {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/internal/realtime/broadcast")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            builder = builder.header(INTERNAL_EVENT_TOKEN_HEADER, token);
        }
        let mut request = builder.body(Body::from(body.to_owned())).unwrap();
        if let Some(peer) = peer {
            request
                .extensions_mut()
                .insert(ConnectInfo::<SocketAddr>(peer));
        }
        request
    }

    fn loopback() -> Option<SocketAddr> {
        Some("127.0.0.1:5555".parse().unwrap())
    }

    async fn body_json(response: Response) -> Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn subscribe(state: &AppState) -> mpsc::UnboundedReceiver<String> {
        let (tx, rx) = mpsc::unbounded_channel();
        state
            .realtime
            .register(Some("admin".into()), Some("sess-1".into()), tx);
        rx
    }

    #[tokio::test]
    async fn ws_interno_entrega_broadcast_no_hub() {
        let state = test_state();
        let mut rx = subscribe(&state).await;
        let response = app(state)
            .oneshot(request(
                loopback(),
                Some("token-de-teste"),
                r#"{"type":"bridge_probe","payload":{"source":"express"}}"#,
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body_json(response).await, json!({ "ok": true }));

        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "bridge_probe");
        assert_eq!(frame["payload"]["source"], "express");
        assert!(frame["timestamp"].as_str().unwrap().ends_with('Z'));
    }

    #[tokio::test]
    async fn ws_interno_entrega_por_alvo_como_o_express() {
        let state = test_state();
        let mut admin = subscribe(&state).await;
        let (other_tx, mut other) = mpsc::unbounded_channel();
        state
            .realtime
            .register(Some("beto".into()), Some("sess-2".into()), other_tx);

        let response = app(state)
            .oneshot(request(
                loopback(),
                Some("token-de-teste"),
                r#"{"type":"bridge_targeted","payload":{"only":"admin"},"target":{"username":"admin"}}"#,
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let frame: Value = serde_json::from_str(&admin.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "bridge_targeted");
        assert!(other.try_recv().is_err());
    }

    #[tokio::test]
    async fn ws_interno_recusa_fora_do_loopback_e_sem_token() {
        let state = test_state();
        let outsider: SocketAddr = "10.0.0.5:1234".parse().unwrap();
        let forbidden = app(state.clone())
            .oneshot(request(Some(outsider), Some("token-de-teste"), "{}"))
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
        assert_eq!(body_json(forbidden).await["code"], "forbidden");

        for token in [None, Some("token-errado")] {
            let unauthorized = app(state.clone())
                .oneshot(request(loopback(), token, "{}"))
                .await
                .unwrap();
            assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(body_json(unauthorized).await["code"], "unauthorized");
        }
    }

    #[tokio::test]
    async fn ws_interno_valida_corpo_como_o_endpoint_do_express() {
        let state = test_state();
        let too_large = "x".repeat(MAX_EVENT_BODY_BYTES + 10);
        let long_type = format!(r#"{{"type":"{}"}}"#, "a".repeat(65));
        let cases: Vec<(&str, &str, StatusCode, &str)> = vec![
            (
                "json inválido",
                "{nao-json",
                StatusCode::BAD_REQUEST,
                "invalid_json",
            ),
            (
                "type inválido",
                r#"{"type":"com espaço"}"#,
                StatusCode::BAD_REQUEST,
                "api_error",
            ),
            (
                "type longo",
                long_type.as_str(),
                StatusCode::BAD_REQUEST,
                "api_error",
            ),
            (
                "target não-objeto",
                r#"{"type":"ok","target":[]}"#,
                StatusCode::BAD_REQUEST,
                "api_error",
            ),
            (
                "target vazio",
                r#"{"type":"ok","target":{}}"#,
                StatusCode::BAD_REQUEST,
                "api_error",
            ),
        ];
        for (label, body, status, code) in cases {
            let response = app(state.clone())
                .oneshot(request(loopback(), Some("token-de-teste"), body))
                .await
                .unwrap();
            assert_eq!(response.status(), status, "{label}");
            assert_eq!(body_json(response).await["code"], code, "{label}");
        }

        let oversized = app(state)
            .oneshot(request(
                loopback(),
                Some("token-de-teste"),
                &format!(r#"{{"type":"ok","payload":{{"blob":"{too_large}"}}}}"#),
            ))
            .await
            .unwrap();
        assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(body_json(oversized).await["code"], "payload_too_large");
    }

    #[tokio::test]
    async fn ws_interno_parser_do_corpo_vem_antes_do_token_como_no_express() {
        let state = test_state();
        let oversized = format!(
            r#"{{"type":"ok","payload":{{"blob":"{}"}}}}"#,
            "x".repeat(MAX_EVENT_BODY_BYTES)
        );
        let response = app(state.clone())
            .oneshot(request(loopback(), None, &oversized))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let response = app(state)
            .oneshot(request(loopback(), None, "{nao-json"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(response).await["code"], "invalid_json");
    }

    #[tokio::test]
    async fn ws_interno_normaliza_payload_ausente_para_null() {
        let state = test_state();
        let mut rx = subscribe(&state).await;
        let response = app(state)
            .oneshot(request(
                loopback(),
                Some("token-de-teste"),
                r#"{"type":"sem_payload"}"#,
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["payload"], Value::Null);
    }

    #[tokio::test]
    async fn ws_interno_sem_content_type_json_ignora_o_corpo() {
        let state = test_state();
        let request = Request::builder()
            .method("POST")
            .uri("/internal/realtime/broadcast")
            .header(INTERNAL_EVENT_TOKEN_HEADER, "token-de-teste")
            .extension(ConnectInfo::<SocketAddr>(loopback().unwrap()))
            .body(Body::from(r#"{"type":"ok"}"#))
            .unwrap();
        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(response).await["code"], "api_error");
    }
}
