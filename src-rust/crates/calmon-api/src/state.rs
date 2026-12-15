use std::sync::Arc;

use calmon_storage::ReadOnlyDb;

/// Estado compartilhado entre os handlers do processo Axum.
#[derive(Debug, Clone)]
pub struct AppState {
    pub app_version: String,
    /// Acesso somente leitura ao SQLite escrito pelo Node. `None` quando o
    /// banco não está disponível; rotas que exigem sessão respondem 503.
    pub storage: Option<Arc<ReadOnlyDb>>,
}

impl AppState {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self {
            app_version: app_version.into(),
            storage: None,
        }
    }

    /// Anexa o acesso read-only ao SQLite compartilhado.
    pub fn with_storage(mut self, storage: Arc<ReadOnlyDb>) -> Self {
        self.storage = Some(storage);
        self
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
