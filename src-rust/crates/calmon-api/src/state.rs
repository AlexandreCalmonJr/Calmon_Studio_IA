use std::sync::{Arc, Mutex};

use calmon_contracts::PonytailState;
use calmon_storage::ReadOnlyDb;

use crate::skills_writer::SkillsWriter;

/// Estado inicial do "ponytail" (mesmo objeto de `serverState.ts`).
pub fn default_ponytail() -> PonytailState {
    PonytailState {
        level: "senior".to_owned(),
        active: true,
        description: "Validação de contexto, integridade de patch e revisão de segurança antes de alterações críticas."
            .to_owned(),
    }
}

/// Estado compartilhado entre os handlers do processo Axum.
#[derive(Debug, Clone)]
pub struct AppState {
    pub app_version: String,
    /// Acesso somente leitura ao SQLite escrito pelo Node. `None` quando o
    /// banco não está disponível; rotas que exigem sessão respondem 503.
    pub storage: Option<Arc<ReadOnlyDb>>,
    /// Escritor do domínio `skills`: existe só com `CALMON_RUST_WRITES=skills`
    /// (ou quando o teste injeta um). Sem ele, as rotas de escrita não são
    /// registradas e o comportamento é o da Fase 4.
    pub skills_writer: Option<Arc<SkillsWriter>>,
    /// Estado em memória de `POST/GET /skills/ponytail` (o Node também não
    /// persiste isso no SQLite).
    pub ponytail: Arc<Mutex<PonytailState>>,
}

impl AppState {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self {
            app_version: app_version.into(),
            storage: None,
            skills_writer: None,
            ponytail: Arc::new(Mutex::new(default_ponytail())),
        }
    }

    /// Anexa o acesso read-only ao SQLite compartilhado.
    pub fn with_storage(mut self, storage: Arc<ReadOnlyDb>) -> Self {
        self.storage = Some(storage);
        self
    }

    /// Anexa o escritor do domínio `skills` (habilita as rotas de escrita).
    pub fn with_skills_writer(mut self, writer: Arc<SkillsWriter>) -> Self {
        self.skills_writer = Some(writer);
        self
    }

    /// Lê `CALMON_APP_VERSION` com o mesmo fallback do Express (`3.9.0`).
    pub fn from_env() -> Self {
        let app_version = std::env::var("CALMON_APP_VERSION")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "3.9.0".to_owned());
        let mut state = Self::new(app_version);
        if let Some(writer) = SkillsWriter::from_env() {
            state = state.with_skills_writer(Arc::new(writer));
        }
        state
    }
}
