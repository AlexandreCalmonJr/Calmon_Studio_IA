//! Domínio `python_artifacts_router` (`server/routes/pythonArtifactsRouter.ts`)
//! — Lote Y da Fase 4.
//!! ## Artifacts via Python sidecar
//! Este módulo declara as rotas de artifacts do Python sidecar que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Router};
use crate::auth::{require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;

// Rota POST /python-artifacts - handler de artifacts do Python sidecar
pub async fn python_artifacts_handler(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

pub fn router(_state: AppState) -> Router<AppState> {
    Router::new()
        .route("/python-artifacts", post(python_artifacts_handler))
}