//! Origem dos comandos nativos: apenas a janela principal.
//!
//! O ACL de capabilities do Tauri 2 cobre comandos de plugins; comandos do
//! próprio app não passam por ele. Por isso cada comando sensível recebe a
//! `WebviewWindow` chamadora e valida o rótulo aqui: o Spotlight (e qualquer
//! outra janela) fica sem acesso a abrir apps, arquivos, PowerShell etc.

/// Rótulo da janela principal (mesmo de `commands::window`).
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Falha de origem IPC, convertida em erro tipado no limite do comando.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IpcError {
    UnauthorizedWindow { label: String },
}

impl IpcError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnauthorizedWindow { .. } => "unauthorized_window",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::UnauthorizedWindow { label } => format!(
                "Janela '{label}' não pode invocar comandos nativos: apenas a janela principal."
            ),
        }
    }
}

impl std::fmt::Display for IpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for IpcError {}

/// Aceita somente a janela principal; qualquer outro rótulo é recusado.
pub fn ensure_main_window(label: &str) -> Result<(), IpcError> {
    if label == MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err(IpcError::UnauthorizedWindow {
            label: label.to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_main_window() {
        assert_eq!(ensure_main_window("main"), Ok(()));
    }

    #[test]
    fn rejects_spotlight_and_unknown_labels() {
        for label in ["spotlight", "", "MAIN", "main2"] {
            assert_eq!(
                ensure_main_window(label),
                Err(IpcError::UnauthorizedWindow {
                    label: label.to_string()
                })
            );
        }
    }

    #[test]
    fn error_is_typed_and_human_readable() {
        let error = ensure_main_window("spotlight").unwrap_err();
        assert_eq!(error.code(), "unauthorized_window");
        assert!(error.message().contains("spotlight"));
    }
}
