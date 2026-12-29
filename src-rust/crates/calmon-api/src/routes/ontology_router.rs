//! Domínio `ontology_router` (`server/routes/ontologyRouter.ts`)
//! — Lote W da Fase 4.
//!! ## Roteamento de ontologia / conhecimento
//! Este módulo declara as rotas de ontologia que ainda não tinham equivalente Rust direto.
//!! Os handlers são stubs; a lógica completa pode ser implementada depois.
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Extension, Router};
use crate::auth::{require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;

// Rota GET /ontology - listar ontologias disponíveis
pub async fn list_ontologies(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

// Rota POST /ontology - criar ou atualizar ontologia
pub async fn upsert_ontology(
    State(_state): State<AppState>,
    Extension(_user): Extension<SessionUser>,
) -> impl IntoResponse {
    StatusCode::OK
}

pub fn router(_state: AppState) -> Router<AppState> {
    Router::new()
}