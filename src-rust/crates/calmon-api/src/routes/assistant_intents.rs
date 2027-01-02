//! Domínio `assistant_intents` (`server/routes/assistantIntents/`)
//! — Lote U da Fase 4.
//!! ## Rotas de intenções do assistente
//! Este módulo declara as rotas de intenções que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use crate::auth::{require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Extension, Router};

// Rota GET /assistant/intents - listar intenções disponíveis
pub async fn list_intents(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

// Rota POST /assistant/intents - processar intenção
pub async fn resolve_intent(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

pub fn router(_state: AppState) -> Router<AppState> {
    Router::new()
}
