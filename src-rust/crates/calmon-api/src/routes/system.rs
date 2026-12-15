use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::{HealthResponse, UpdateCheckResponse};

use crate::error::ApiError;
use crate::state::AppState;

/// Header interno injetado pelo proxy do Express a partir de
/// `serverState.killSwitchActive`. Nesta fase o Node continua sendo a fonte
/// da verdade do kill-switch; o Axum apenas reflete o valor recebido.
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/system/update-check", get(update_check))
        .route("/api/v1/system/health", get(health))
}

/// Espelha `GET /system/update-check` do server/routes/systemRouter.ts.
async fn update_check(State(state): State<AppState>) -> Json<UpdateCheckResponse> {
    Json(UpdateCheckResponse::stable(state.app_version))
}

/// Espelha `GET /system/health` do server/routes/systemRouter.ts.
///
/// `X-Calmon-Kill-Switch` aceita apenas `"1"` (true) ou `"0"`/ausente (false);
/// qualquer outro valor responde 400 no envelope `{detail,error,code}`.
async fn health(headers: HeaderMap) -> Result<Json<HealthResponse>, ApiError> {
    let global_killed = match headers.get(KILL_SWITCH_HEADER) {
        None => false,
        Some(value) => match value.to_str() {
            Ok("1") => true,
            Ok("0") => false,
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_kill_switch_header",
                    "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
                ))
            }
        },
    };
    Ok(Json(HealthResponse::from_kill_switch(global_killed)))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::{build_app, state::AppState};

    async fn get_with_headers(
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Option<String>, serde_json::Value) {
        let mut request = Request::builder().uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = build_app(AppState::new("4.2.1"))
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        (status, content_type, json)
    }

    async fn get(uri: &str) -> (StatusCode, Option<String>, serde_json::Value) {
        get_with_headers(uri, &[]).await
    }

    #[tokio::test]
    async fn update_check_preserva_o_contrato_do_express() {
        let (status, content_type, json) = get("/api/v1/system/update-check").await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "current_version": "4.2.1",
                "latest_version": "4.2.1",
                "update_available": false,
                "channel": "stable",
                "status": "ok",
            })
        );
    }

    #[tokio::test]
    async fn rota_desconhecida_usa_o_envelope_de_erro() {
        let (status, content_type, json) = get("/api/v1/system/inexistente").await;

        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(json["code"], "not_found");
        assert!(json["detail"].is_string());
        assert_eq!(json["detail"], json["error"]);
    }

    #[tokio::test]
    async fn health_sem_header_reporta_kill_switch_desligado() {
        let (status, content_type, json) = get("/api/v1/system/health").await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "status": "healthy",
                "components": {
                    "security_core": "active",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": false },
                },
            })
        );
    }

    #[tokio::test]
    async fn health_com_header_um_reporta_kill_switch_ligado() {
        let (status, content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "1")]).await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "status": "degraded",
                "components": {
                    "security_core": "contained",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": true },
                },
            })
        );
    }

    #[tokio::test]
    async fn health_com_header_zero_reporta_kill_switch_desligado() {
        let (status, _content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "0")]).await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["status"], "healthy");
        assert_eq!(json["components"]["kill_switch"]["global_killed"], false);
    }

    #[tokio::test]
    async fn health_com_header_invalido_responde_400_no_envelope() {
        let (status, content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "talvez")]).await;

        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(json["code"], "invalid_kill_switch_header");
        assert!(json["detail"].is_string());
        assert_eq!(json["detail"], json["error"]);
    }
}
