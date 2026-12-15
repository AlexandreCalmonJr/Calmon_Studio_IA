/// Estado compartilhado entre os handlers do processo Axum.
#[derive(Debug, Clone)]
pub struct AppState {
    pub app_version: String,
}

impl AppState {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self {
            app_version: app_version.into(),
        }
    }

    /// Lê `CALMON_APP_VERSION` com o mesmo fallback do Express (`3.9.0`).
    pub fn from_env() -> Self {
        let app_version = std::env::var("CALMON_APP_VERSION")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "3.9.0".to_owned());
        Self::new(app_version)
    }
}
