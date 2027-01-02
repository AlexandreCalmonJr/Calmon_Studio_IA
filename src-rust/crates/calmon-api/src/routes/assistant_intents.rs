//! Domínio `assistant_intents` (`server/routes/assistantIntents/`)
//! — Lote U da Fase 4.
//!! ## Rotas de intenções do assistente
//! Este módulo declara as rotas de intenções que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use crate::auth::SessionUser;
use crate::state::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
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
