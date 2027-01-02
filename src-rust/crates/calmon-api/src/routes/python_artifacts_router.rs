//! Proxy autenticado dos artefatos determinísticos do Worker Python.
//!
//! O frontend chama `/api/v1/python/artifacts/*`; o Axum valida a sessão e
//! encaminha apenas caminhos explicitamente permitidos ao FastAPI. O token
//! interno do Worker nunca é exposto ao navegador.

use axum::extract::{Extension, Path, State};
use axum::http::{Method, StatusCode};
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::any;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::auth::{csrf_origin_guard, require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;

const ARTIFACT_TIMEOUT_MS: u64 = calmon_services::python_worker::LONG_TIMEOUT_MS;

fn worker_path(path: &str) -> Option<&'static str> {
    match path {
        "spreadsheet" => Some("/artifacts/spreadsheet"),
        "slides" => Some("/artifacts/slides"),
        "pdf" => Some("/artifacts/pdf"),
        "image" => Some("/render/image"),
        "animation" => Some("/render/animation"),
        "notebook" => Some("/artifacts/notebook"),
        "chart" => Some("/render/chart"),
        "dashboard" => Some("/artifacts/dashboard"),
        "document" => Some("/artifacts/document"),
        "video" => Some("/render/video"),
        _ => None,
    }
}

async fn python_artifacts_handler(
    State(state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
    Path(path): Path<String>,
    method: Method,
    body: Option<Json<Value>>,
) -> Result<impl IntoResponse, ApiError> {
    let config = state
        .python_worker
        .as_deref()
        .cloned()
        .unwrap_or_else(calmon_services::python_worker::PythonWorkerConfig::from_env);

    if path == "status" {
        if method != Method::GET {
            return Err(ApiError::new(
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                "A consulta de capacidades aceita somente GET.",
            ));
        }
        let health = calmon_services::python_worker::call_worker_route(
            &config,
            "/health",
            "GET",
            None,
            Some(ARTIFACT_TIMEOUT_MS),
        )
        .await;
        let response = match health {
            Some(health) => json!({
                "available": true,
                "url": config.base_url,
                "kind": health.get("kind").cloned().unwrap_or(Value::Null),
                "artifacts": health.get("artifacts").cloned().unwrap_or(Value::Null),
                "tts": health.get("sidecar").cloned().unwrap_or(Value::Null),
            }),
            None => json!({
                "available": false,
                "url": config.base_url,
                "kind": Value::Null,
                "artifacts": Value::Null,
                "tts": Value::Null,
            }),
        };
        return Ok(Json(response));
    }

    if method != Method::POST {
        return Err(ApiError::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
            "A geração de artefatos aceita somente POST.",
        ));
    }
    let Some(worker_endpoint) = worker_path(&path) else {
        return Err(ApiError::not_found(
            "Tipo de artefato Python não reconhecido.",
        ));
    };
    let payload = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let result = calmon_services::python_worker::call_worker_route(
        &config,
        worker_endpoint,
        "POST",
        Some(&payload),
        Some(ARTIFACT_TIMEOUT_MS),
    )
    .await
    .ok_or_else(|| {
        ApiError::service_unavailable(
            "Worker Python indisponível ou não conseguiu gerar o artefato solicitado.",
        )
    })?;
    Ok(Json(result))
}

pub fn router(state: AppState) -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/python/artifacts/{*path}",
            any(python_artifacts_handler),
        )
        .route_layer(middleware::from_fn(
            crate::auth::require_password_change_cleared,
        ))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}
