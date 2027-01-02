//! Domínio `assistant_media_command` (`server/routes/assistantMediaCommand.ts`)
//! — Lote V da Fase 4.
//!! ## Comandos de mídia do assistente
//! Este módulo declara os comandos de mídia que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use crate::auth::SessionUser;
use crate::state::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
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
