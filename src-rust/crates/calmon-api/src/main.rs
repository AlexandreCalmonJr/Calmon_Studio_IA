use calmon_api::{build_app, state::AppState};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .init();

    let port: u16 = std::env::var("CALMON_AXUM_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(4310);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    tracing::info!(port, "calmon-api (Axum) ouvindo em 127.0.0.1");

    axum::serve(listener, build_app(AppState::from_env())).await?;
    Ok(())
}
