//! Erro tipado dos comandos nativos, serializado para o frontend.

use serde::Serialize;

use crate::security::ipc_guard::IpcError;
use crate::security::path_guard::PathError;

/// `{ code, message }`: o `code` é estável para o contrato TS; a mensagem é
/// para o usuário. Nunca há panic: toda falha vira este erro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DesktopError {
    pub code: &'static str,
    pub message: String,
}

impl DesktopError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for DesktopError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for DesktopError {}

impl From<PathError> for DesktopError {
    fn from(error: PathError) -> Self {
        Self::new(error.code(), error.message())
    }
}

impl From<IpcError> for DesktopError {
    fn from(error: IpcError) -> Self {
        Self::new(error.code(), error.message())
    }
}
