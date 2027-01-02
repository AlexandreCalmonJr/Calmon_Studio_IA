//! Domínio `personal_channels_router` (`server/routes/personalChannelsRouter.ts`)
//! — Lote X da Fase 4.
//!! ## Canais pessoais e integrações customizadas
//! Este módulo declara as rotas de canais pessoais que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use crate::auth::{require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Extension, Router};

// Rota GET /personal-channels - listar canais pessoais
pub async fn list_personal_channels(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

// Rota POST /personal-channels - registrar ou atualizar canal
pub async fn register_personal_channel(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

pub fn router(_state: AppState) -> Router<AppState> {
    Router::new()
}
