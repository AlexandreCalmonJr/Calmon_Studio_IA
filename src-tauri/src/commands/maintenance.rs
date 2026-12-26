//! Manutenção do sistema: UAC, winget, bloqueio de estação e clipboard.
//!
//! Ações administrativas são enums fechados com scripts FIXOS. O ID do winget
//! passa por formato estrito + allowlist e é entregue como argv (nunca shell).

use serde::Serialize;
use tauri::WebviewWindow;

use crate::commands::error::DesktopError;
use crate::commands::{spawn_detached, spawn_fixed_powershell};
use crate::security::ipc_guard;

/// Limite de caracteres devolvidos pela área de transferência.
pub const MAX_CLIPBOARD_CHARS: usize = 4000;

/// Ações administrativas permitidas (paridade com `calmon:run-uac-update`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UacAction {
    WindowsUpdate,
    WingetUpgrade,
    SfcScan,
}

impl UacAction {
    pub fn parse(raw: &str) -> Result<Self, DesktopError> {
        match raw {
            "windows_update" => Ok(Self::WindowsUpdate),
            "winget_upgrade" => Ok(Self::WingetUpgrade),
            "sfc_scan" => Ok(Self::SfcScan),
            _ => Err(DesktopError::new(
                "invalid_uac_action",
                "Ação administrativa não permitida.",
            )),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::WindowsUpdate => "windows_update",
            Self::WingetUpgrade => "winget_upgrade",
            Self::SfcScan => "sfc_scan",
        }
    }

    /// Script fixo do PowerShell elevado (`Start-Process ... -Verb RunAs`).
    pub const fn script(self) -> &'static str {
        match self {
            Self::WindowsUpdate => {
                "Start-Process powershell.exe -ArgumentList '-NoProfile -Command UsoClient StartScan' -Verb RunAs -Wait"
            }
            Self::WingetUpgrade => {
                "Start-Process powershell.exe -ArgumentList '-NoProfile -Command winget upgrade --all --accept-source-agreements --accept-package-agreements' -Verb RunAs -Wait"
            }
            Self::SfcScan => {
                "Start-Process powershell.exe -ArgumentList '-NoProfile -Command sfc /scannow' -Verb RunAs -Wait"
            }
        }
    }
}

/// Allowlist de pacotes winget que o app aceita instalar.
///
/// A política é deliberadamente pequena: qualquer ID fora dela é recusado,
/// mesmo com formato válido.
pub const WINGET_ALLOWLIST: &[&str] = &[
    "7zip.7zip",
    "Discord.Discord",
    "Git.Git",
    "Google.Chrome",
    "Microsoft.PowerShell",
    "Microsoft.VisualStudioCode",
    "Microsoft.WindowsTerminal",
    "Mozilla.Firefox",
    "Notepad++.Notepad++",
    "Spotify.Spotify",
    "Valve.Steam",
    "Zoom.Zoom",
];

/// Equivalente estrito a `^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$`, sem `..`.
pub fn is_valid_package_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (2..=81).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes[1..]
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && !id.contains("..")
}

/// Formato estrito + allowlist. Devolve o ID normalizado (trim).
pub fn validate_winget_package(raw: &str) -> Result<&str, DesktopError> {
    let id = raw.trim();
    if !is_valid_package_id(id) {
        return Err(DesktopError::new(
            "invalid_package_id",
            "Identificador winget inválido.",
        ));
    }
    if !WINGET_ALLOWLIST.contains(&id) {
        return Err(DesktopError::new(
            "package_not_allowed",
            "Pacote winget fora da allowlist de segurança.",
        ));
    }
    Ok(id)
}

/// Corta por caracteres (não bytes) para nunca estourar o limite.
pub fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct UacUpdateResult {
    pub ok: bool,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetInstallResult {
    pub ok: bool,
    pub package_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LockWorkstationResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardTextResult {
    pub text: String,
}

#[tauri::command]
pub async fn run_uac_update(
    window: WebviewWindow,
    action: String,
) -> Result<UacUpdateResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let action = UacAction::parse(&action)?;

    if !cfg!(target_os = "windows") {
        return Ok(UacUpdateResult {
            ok: false,
            action: action.as_str().to_string(),
            reason: Some("Elevação UAC disponível apenas no Windows.".to_string()),
        });
    }

    spawn_fixed_powershell(action.script()).await?;
    Ok(UacUpdateResult {
        ok: true,
        action: action.as_str().to_string(),
        reason: None,
    })
}

#[tauri::command]
pub async fn run_winget_install(
    window: WebviewWindow,
    package_id: String,
) -> Result<WingetInstallResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let package_id = validate_winget_package(&package_id)?;

    if !cfg!(target_os = "windows") {
        return Ok(WingetInstallResult {
            ok: false,
            package_id: package_id.to_string(),
            reason: Some("winget disponível apenas no Windows.".to_string()),
        });
    }

    // package_id vai como argumento separado: nunca é interpretado por shell.
    spawn_detached(
        "winget.exe",
        &[
            "install",
            "--id",
            package_id,
            "-e",
            "--accept-source-agreements",
            "--accept-package-agreements",
        ],
    )
    .await
    .map_err(|error| {
        DesktopError::new(
            "winget_failed",
            format!("Falha ao iniciar o winget: {error}"),
        )
    })?;

    Ok(WingetInstallResult {
        ok: true,
        package_id: package_id.to_string(),
        reason: None,
    })
}

#[tauri::command]
pub fn lock_workstation(window: WebviewWindow) -> Result<LockWorkstationResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;

    #[cfg(target_os = "windows")]
    {
        // Chamada Win32 nativa; nenhum processo/shell é criado.
        if unsafe { windows_sys::Win32::System::Shutdown::LockWorkStation() } != 0 {
            return Ok(LockWorkstationResult {
                ok: true,
                reason: None,
            });
        }
        return Err(DesktopError::new(
            "lock_failed",
            "O Windows recusou o bloqueio da estação de trabalho.",
        ));
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(LockWorkstationResult {
            ok: false,
            reason: Some("Bloqueio nativo disponível apenas no Windows.".to_string()),
        })
    }
}

#[tauri::command]
pub async fn read_clipboard_text(
    window: WebviewWindow,
) -> Result<ClipboardTextResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let text = tauri::async_runtime::spawn_blocking(read_clipboard)
        .await
        .map_err(|error| {
            DesktopError::new(
                "clipboard_failed",
                format!("Falha na área de transferência: {error}"),
            )
        })??;
    Ok(ClipboardTextResult {
        text: truncate_chars(&text, MAX_CLIPBOARD_CHARS),
    })
}

#[cfg(target_os = "windows")]
fn read_clipboard() -> Result<String, DesktopError> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, OpenClipboard,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err(DesktopError::new(
                "clipboard_unavailable",
                "Não foi possível abrir a área de transferência.",
            ));
        }
        let handle = GetClipboardData(u32::from(CF_UNICODETEXT));
        if handle.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }
        let pointer = GlobalLock(handle).cast::<u16>();
        if pointer.is_null() {
            CloseClipboard();
            return Err(DesktopError::new(
                "clipboard_unavailable",
                "Não foi possível ler a área de transferência.",
            ));
        }
        // 4000 chars usam no máximo 8000 unidades UTF-16: leitura limitada.
        let max_units = MAX_CLIPBOARD_CHARS * 2;
        let mut len = 0usize;
        while len < max_units && *pointer.add(len) != 0 {
            len += 1;
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(pointer, len));
        GlobalUnlock(handle);
        CloseClipboard();
        Ok(text)
    }
}

#[cfg(not(target_os = "windows"))]
fn read_clipboard() -> Result<String, DesktopError> {
    use std::process::Command;

    // Comandos fixos, sem entrada do usuário; o primeiro disponível vence.
    let candidates: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
        &[("pbpaste", &[])]
    } else {
        &[
            ("wl-paste", &["--no-newline"]),
            ("xclip", &["-selection", "clipboard", "-o"]),
            ("xsel", &["--clipboard", "--output"]),
        ]
    };

    for (program, args) in candidates {
        if let Ok(output) = Command::new(program).args(*args).output() {
            if output.status.success() {
                return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
            }
        }
    }
    Ok(String::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uac_accepts_only_the_closed_enum() {
        for raw in ["windows_update", "winget_upgrade", "sfc_scan"] {
            assert!(UacAction::parse(raw).is_ok());
        }
        for raw in [
            "",
            "WINDOWS_UPDATE",
            "format c:",
            "sfc_scan; whoami",
            "winget upgrade",
        ] {
            assert!(UacAction::parse(raw).is_err(), "{raw:?} deveria falhar");
        }
    }

    #[test]
    fn uac_scripts_are_fixed_and_elevated() {
        for action in [
            UacAction::WindowsUpdate,
            UacAction::WingetUpgrade,
            UacAction::SfcScan,
        ] {
            let script = action.script();
            assert!(script.contains("-Verb RunAs"));
            assert!(!script.contains('{') && !script.contains('}'));
        }
    }

    #[test]
    fn package_id_format_matches_the_strict_regex() {
        for valid in [
            "Microsoft.PowerShell",
            "7zip.7zip",
            "Git.Git",
            "a1",
            "A_b-c.d",
        ] {
            assert!(is_valid_package_id(valid), "{valid} deveria ser válido");
        }
        for invalid in [
            "",
            "a",
            ".hidden",
            "-leading",
            "_leading",
            "has space",
            "semi;colon",
            "quote'",
            "double\"quote",
            "$(whoami)",
            "a..b",
            "a/b",
            "a\\b",
            "pkg&calc",
            "pkg|calc",
            "pkg\ncalc",
            "áéí",
        ] {
            assert!(
                !is_valid_package_id(invalid),
                "{invalid:?} deveria ser inválido"
            );
        }
        assert!(!is_valid_package_id(&format!("a{}", "b".repeat(81))));
        assert!(is_valid_package_id(&format!("a{}", "b".repeat(80))));
    }

    #[test]
    fn winget_requires_allowlist_membership() {
        assert_eq!(
            validate_winget_package("  Microsoft.PowerShell  "),
            Ok("Microsoft.PowerShell")
        );
        assert_eq!(
            validate_winget_package("Evil.Package").unwrap_err().code,
            "package_not_allowed"
        );
        assert_eq!(
            validate_winget_package("Microsoft.PowerShell & calc")
                .unwrap_err()
                .code,
            "invalid_package_id"
        );
    }

    #[test]
    fn truncates_by_characters_not_bytes() {
        assert_eq!(truncate_chars("abc", 10), "abc");
        assert_eq!(truncate_chars("abcdef", 3), "abc");
        assert_eq!(truncate_chars("áéíóú", 2), "áé");
        assert_eq!(truncate_chars("😀😀😀", 2), "😀😀");
        assert_eq!(truncate_chars("abc", 0), "");
    }
}
