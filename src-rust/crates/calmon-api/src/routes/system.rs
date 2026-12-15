use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::UpdateCheckResponse;

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/v1/system/update-check", get(update_check))
}

/// Espelha `GET /system/update-check` do server/routes/systemRouter.ts.
async fn update_check(State(state): State<AppState>) -> Json<UpdateCheckResponse> {
    Json(UpdateCheckResponse::stable(state.app_version))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::{build_app, state::AppState};

    async fn get(uri: &str) -> (StatusCode, Option<String>, serde_json::Value) {
        let response = build_app(AppState::new("4.2.1"))
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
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
}
