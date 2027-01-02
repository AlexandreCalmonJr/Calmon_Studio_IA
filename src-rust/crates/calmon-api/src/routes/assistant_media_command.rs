//! Domínio `assistant_media_command` (`server/routes/assistantMediaCommand.ts`)
//! — Lote V da Fase 4.
//!! ## Comandos de mídia do assistente
//! Este módulo declara os comandos de mídia que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use crate::auth::{require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Extension, Router};

// Rota POST /assistant/media - comando de mídia do assistente
// (extraído de assistantMediaCommand.ts)
pub async fn assistant_media_command(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

pub fn router(_state: AppState) -> Router<AppState> {
    Router::new()
}
