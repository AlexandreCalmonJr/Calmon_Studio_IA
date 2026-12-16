//! API Axum do Calmon Studio.
//!
//! Durante a Fase 4 o Express continua sendo a porta pública; este processo
//! escuta apenas em loopback e recebe os domínios já migrados via proxy.

pub mod auth;
pub mod error;
pub mod routes;
pub mod state;
pub mod writer;

use axum::Router;

use crate::state::AppState;

/// Monta o roteador completo com o estado compartilhado.
pub fn build_app(state: AppState) -> Router {
    Router::new()
        .merge(routes::system::router(state.clone()))
        .merge(routes::skills::router(state.clone()))
        .merge(routes::notebooks::router(state.clone()))
        .merge(routes::media::router(state.clone()))
        .merge(routes::models::router(state.clone()))
        .merge(routes::workflows::router(state.clone()))
        .merge(routes::workspace::router(state.clone()))
        .merge(routes::knowledge::router(state.clone()))
        .merge(routes::packs::router(state.clone()))
        .merge(routes::remote_control::router(state.clone()))
        .merge(routes::maestro::router(state.clone()))
        .merge(routes::sync::router(state.clone()))
        .merge(routes::studios::router(state.clone()))
        .merge(routes::studio_extensions::router(state.clone()))
        .merge(routes::agents::router(state.clone()))
        .merge(routes::chat::router(state.clone()))
        .merge(routes::security::router(state.clone()))
        .merge(routes::voice::router(state.clone()))
        .merge(routes::assistant::router(state.clone()))
        .merge(routes::brain::router(state.clone()))
        .merge(routes::integrations::router(state.clone()))
        .merge(routes::intelligence::router(state.clone()))
        .merge(routes::control_plane::router(state.clone()))
        .merge(routes::auth::router(state.clone()))
        .fallback(error::not_found)
        .with_state(state)
}
