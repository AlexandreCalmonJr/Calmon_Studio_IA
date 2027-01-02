//! API Axum do Calmon Studio.
//!
//! Durante a migração, o Axum pode operar em compatibilidade com um upstream
//! legado ou em modo standalone. No modo standalone, rotas ainda não migradas
//! respondem explicitamente 501 e nunca são encaminhadas para outro processo.

pub mod auth;
pub mod control_plane;
pub mod error;
pub mod event_bridge;
pub mod frontdoor;
pub mod lane_queue;
pub mod platform;
pub mod provider_probe;
pub mod python_bridge;
pub mod rate_limit;
pub mod routes;
pub mod state;
pub mod writer;

use axum::routing::any;
use axum::{middleware, Router};

use crate::state::AppState;

/// Monta o roteador completo com o estado compartilhado.
pub fn build_app(state: AppState) -> Router {
    let app = Router::new()
        .merge(routes::system::router(state.clone()))
        .merge(routes::skills::router(state.clone()))
        .merge(routes::notebooks::router(state.clone()))
        .merge(routes::media::router(state.clone()))
        .merge(routes::models::router(state.clone()))
        .merge(routes::web_search::router(state.clone()))
        .merge(routes::workflows::router(state.clone()))
        .merge(routes::workspace::router(state.clone()))
        .merge(routes::knowledge::router(state.clone()))
        .merge(routes::packs::router(state.clone()))
        .merge(routes::presentations::router(state.clone()))
        .merge(routes::remote_control::router(state.clone()))
        .merge(routes::maestro::router(state.clone()))
        .merge(routes::sync::router(state.clone()))
        .merge(routes::studios::router(state.clone()))
        .merge(routes::studio_extensions::router(state.clone()))
        .merge(routes::agents::router(state.clone()))
        .merge(routes::chat::router(state.clone()))
        .merge(routes::security::router(state.clone()))
        .merge(routes::assistant_command_handler::router(state.clone()))
        .merge(routes::assistant_intents::router(state.clone()))
        .merge(routes::assistant_media_command::router(state.clone()))
        .merge(routes::ontology_router::router(state.clone()))
        .merge(routes::personal_channels_router::router(state.clone()))
        .merge(routes::python_artifacts_router::router(state.clone()))
        .merge(routes::voice::router(state.clone()))
        .merge(routes::assistant::router(state.clone()))
        .merge(routes::brain::router(state.clone()))
        .merge(routes::brand_kits::router(state.clone()))
        .merge(routes::integrations::router(state.clone()))
        .merge(routes::intelligence::router(state.clone()))
        .merge(routes::control_plane::router(state.clone()))
        .merge(routes::auth::router(state.clone()))
        .layer(middleware::from_fn(routes::system::collect_route_metrics));

    routes::system::initialize_runtime_metrics();

    // Fase 4b: frontdoor desligado = comportamento da Fase 4 (fallback 404).
    let app = if state.frontdoor.is_some() {
        // Com o WebSocket nativo (`CALMON_RUST_WS=1`) o Axum é dono dos
        // clientes e atende o endpoint interno que o Express reencaminha; sem
        // ele, o caminho existe só no Express e na porta pública é 404 local
        // (nunca proxiado).
        let internal_events = if state.native_ws && state.internal_event_token.is_some() {
            any(frontdoor::internal_events::broadcast)
        } else {
            any(frontdoor::proxy::block_internal_endpoint)
        };
        app.route(event_bridge::INTERNAL_EVENT_PATH, internal_events)
            .route("/ws", any(frontdoor::ws::proxy_ws))
            .fallback(frontdoor::proxy::fallback)
            .method_not_allowed_fallback(frontdoor::proxy::method_not_allowed)
            .layer(middleware::from_fn_with_state(
                state.clone(),
                frontdoor::proxy::dispatch,
            ))
    } else if state.native_ws {
        // Runtime Rust standalone: sem proxy/frontdoor, mas com WebSocket
        // nativo disponível quando explicitamente habilitado.
        app.route("/ws", any(frontdoor::ws::proxy_ws))
            .fallback(error::not_found)
    } else {
        app.fallback(error::not_found)
    };

    if state.frontdoor.is_some() {
        app.layer(middleware::from_fn_with_state(
            state.clone(),
            frontdoor::edge_layer,
        ))
        .with_state(state)
    } else {
        app.with_state(state)
    }
}

#[cfg(test)]
mod standalone_router_tests {
    use super::build_app;
    use crate::state::AppState;
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn websocket_nativo_fica_registrado_sem_frontdoor() {
        let app = build_app(AppState::new("test").with_native_ws(true));
        let response = app
            .oneshot(Request::builder().uri("/ws").body(Body::empty()).unwrap())
            .await
            .unwrap();

        // Sem credencial, o handler nativo responde 401. 404 significaria
        // que a rota não foi registrada no runtime standalone.
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn websocket_nao_e_registrado_quando_desabilitado() {
        let app = build_app(AppState::new("test"));
        let response = app
            .oneshot(Request::builder().uri("/ws").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
