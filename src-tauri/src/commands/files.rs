//! Abertura de apps permitidos e de caminhos validados.
//!
//! Allowlist EXATA e nenhum comando como
//! argumento: o frontend manda um nome de app ou um caminho, nunca um argv.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

use crate::commands::error::DesktopError;
use crate::commands::spawn_detached;
use crate::security::ipc_guard;
use crate::security::path_guard::PathGuard;

/// Allowlist exata de apps/URLs, idêntica à do Electron.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllowedApp {
    Calculator,
    Notepad,
    Explorer,
    VsCode,
    Spotify,
    Google,
}

impl AllowedApp {
    pub fn parse(raw: &str) -> Result<Self, DesktopError> {
        match raw.trim() {
            "calc.exe" => Ok(Self::Calculator),
            "notepad.exe" => Ok(Self::Notepad),
            "explorer.exe" => Ok(Self::Explorer),
            "code" => Ok(Self::VsCode),
            "spotify:" => Ok(Self::Spotify),
            "https://www.google.com" => Ok(Self::Google),
            _ => Err(DesktopError::new(
                "app_not_allowed",
                "Aplicativo não autorizado pela política de segurança.",
            )),
        }
    }

    pub const fn target(self) -> &'static str {
        match self {
            Self::Calculator => "calc.exe",
            Self::Notepad => "notepad.exe",
            Self::Explorer => "explorer.exe",
            Self::VsCode => "code",
            Self::Spotify => "spotify:",
            Self::Google => "https://www.google.com",
        }
    }

    const fn is_url(self) -> bool {
        matches!(self, Self::Spotify | Self::Google)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenAllowedAppResult {
    pub ok: bool,
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RevealInExplorerResult {
    pub ok: bool,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenValidatedFileResult {
    pub ok: bool,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Raízes permitidas para caminhos vindos do frontend: home do usuário, temp
/// e diretórios de dados do app. Tudo canonicalizado pelo [`PathGuard`].
fn default_path_guard(app: &AppHandle) -> PathGuard {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        roots.push(PathBuf::from(home));
    }
    roots.push(std::env::temp_dir());
    if let Ok(dir) = app.path().app_data_dir() {
        roots.push(dir);
    }
    if let Ok(dir) = app.path().app_local_data_dir() {
        roots.push(dir);
    }
    PathGuard::new(roots)
}

/// Abre um app/URL da allowlist exata. URLs usam o opener do sistema; apps
/// são spawnados por nome fixo, sem argumentos e sem shell.
#[tauri::command]
pub async fn open_allowed_app(
    app: AppHandle,
    window: WebviewWindow,
    target: String,
) -> Result<OpenAllowedAppResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let allowed = AllowedApp::parse(&target)?;

    if allowed.is_url() {
        app.opener()
            .open_url(allowed.target(), None::<String>)
            .map_err(|error| {
                DesktopError::new(
                    "open_failed",
                    format!("Falha ao abrir {}: {error}", allowed.target()),
                )
            })?;
        return Ok(OpenAllowedAppResult {
            ok: true,
            target: allowed.target().to_string(),
            reason: None,
        });
    }

    if !cfg!(target_os = "windows")
        && matches!(
            allowed,
            AllowedApp::Calculator | AllowedApp::Notepad | AllowedApp::Explorer
        )
    {
        return Ok(OpenAllowedAppResult {
            ok: false,
            target: allowed.target().to_string(),
            reason: Some("Aplicativo nativo disponível apenas no Windows.".to_string()),
        });
    }

    spawn_detached(allowed.target(), &[])
        .await
        .map_err(|error| {
            DesktopError::new(
                "open_failed",
                format!("Falha ao abrir {}: {error}", allowed.target()),
            )
        })?;

    Ok(OpenAllowedAppResult {
        ok: true,
        target: allowed.target().to_string(),
        reason: None,
    })
}

/// Mostra o item no Explorer/Finder/gerenciador de arquivos do sistema.
#[tauri::command]
pub async fn reveal_in_explorer(
    app: AppHandle,
    window: WebviewWindow,
    target_path: String,
) -> Result<RevealInExplorerResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let path = default_path_guard(&app).validate(&target_path)?;
    let display = path.to_string_lossy().into_owned();

    app.opener().reveal_item_in_dir(&path).map_err(|error| {
        DesktopError::new(
            "reveal_failed",
            format!("Falha ao revelar {display}: {error}"),
        )
    })?;

    Ok(RevealInExplorerResult {
        ok: true,
        path: display,
        reason: None,
    })
}

/// Abre um arquivo existente com o aplicativo padrão do sistema.
#[tauri::command]
pub async fn open_validated_file(
    app: AppHandle,
    window: WebviewWindow,
    target_path: String,
) -> Result<OpenValidatedFileResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let path = default_path_guard(&app).validate_file(&target_path)?;
    let display = path.to_string_lossy().into_owned();

    match app.opener().open_path(display.clone(), None::<String>) {
        Ok(()) => Ok(OpenValidatedFileResult {
            ok: true,
            path: display,
            error: None,
            reason: None,
        }),
        Err(error) => Ok(OpenValidatedFileResult {
            ok: false,
            path: display,
            error: Some(error.to_string()),
            reason: Some("O sistema não abriu o arquivo.".to_string()),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_exactly_the_electron_allowlist() {
        for target in [
            "calc.exe",
            "notepad.exe",
            "explorer.exe",
            "code",
            "spotify:",
            "https://www.google.com",
        ] {
            assert!(
                AllowedApp::parse(target).is_ok(),
                "{target} deveria ser aceito"
            );
        }
    }

    #[test]
    fn trims_surrounding_whitespace() {
        assert_eq!(
            AllowedApp::parse("  calc.exe  ").unwrap().target(),
            "calc.exe"
        );
    }

    #[test]
    fn rejects_anything_outside_the_allowlist() {
        for target in [
            "",
            "evil.exe",
            "cmd.exe",
            "powershell.exe",
            "calc",
            "CALC.EXE",
            "calc.exe --flag",
            "https://www.google.com.evil.example",
            "http://www.google.com",
            "spotify:evil",
            "file:///C:/Windows/System32",
            "code; rm -rf /",
        ] {
            assert!(
                AllowedApp::parse(target).is_err(),
                "{target} deveria ser recusado"
            );
        }
    }

    #[test]
    fn classifies_urls_versus_executables() {
        assert!(AllowedApp::parse("spotify:").unwrap().is_url());
        assert!(
            AllowedApp::parse("https://www.google.com")
                .unwrap()
                .is_url()
        );
        assert!(!AllowedApp::parse("calc.exe").unwrap().is_url());
    }
}
