use std::net::SocketAddr;
use std::sync::Arc;

use calmon_api::{build_app, state::AppState};
use calmon_storage::ReadOnlyDb;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .init();

    let port: u16 = std::env::var("CALMON_AXUM_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(4310);

    let mut state = AppState::from_env();
    match ReadOnlyDb::connect_from_env().await {
        Ok(storage) => {
            tracing::info!(
                path = %storage.path().display(),
                "SQLite aberto em modo somente leitura"
            );
            state = state.with_storage(Arc::new(storage));
        }
        Err(err) => {
            // O processo continua de pé: rotas que exigem sessão responderão
            // 503 até o banco existir.
            tracing::warn!(error = %err, "SQLite indisponível para autenticação");
        }
    }

    // Servidor Python como componente de primeira classe: o supervisor sobe
    // o worker quando habilitado (mesmo autostart do Node).
    state = state.with_python_supervisor(Arc::new(
        calmon_api::control_plane::python_supervisor::PythonSupervisor::from_env(),
    ));
    if let Some(supervisor) = state.python_supervisor.clone() {
        supervisor.autostart().await;
    }

    // Daemon 24/7 do agendador: sobe só no processo dono das escritas do
    // Cérebro (o Express desliga o dele no mesmo cenário, em brainRouter.ts).
    calmon_api::routes::brain::autostart_scheduler_daemon(&state);
    // Timers persistidos usam o lease do domínio assistant e notificam via WS.
    calmon_api::routes::assistant::autostart_timer_daemon(&state);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    tracing::info!(port, "calmon-api (Axum) ouvindo em 127.0.0.1");

    // ConnectInfo alimenta o X-Forwarded-For do frontdoor (o Express continua
    // vendo o IP real do cliente para rate limits e logs).
    axum::serve(
        listener,
        build_app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}
