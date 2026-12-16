//! Comandos do shell Tauri do Calmon Studio.
//!
//! Todos os comandos nativos recebem parâmetros fechados/validados no Rust
//! antes de qualquer spawn: nunca há shell genérico, interpolação de entrada
//! do usuário em scripts ou execução arbitrária.

pub mod backend;
pub mod error;
pub mod files;
pub mod maintenance;
pub mod media;
pub mod system;
pub mod updater;
pub mod window;

use std::process::Stdio;

use error::DesktopError;

/// Flags do CreateProcess para não abrir console nas crianças do Windows.
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Spawna um processo já validado, sem shell e sem herdar stdio.
///
/// O filho é destacado: soltar o handle não o encerra.
pub(crate) async fn spawn_detached(
    program: &str,
    args: &[&str],
) -> Result<(), std::io::Error> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command.spawn().map(|_child| ())
}

/// PowerShell com script FIXO vindo de um enum fechado (nunca do frontend).
pub(crate) async fn spawn_fixed_powershell(script: &str) -> Result<(), DesktopError> {
    spawn_detached(
        "powershell.exe",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    )
    .await
    .map_err(|error| {
        DesktopError::new(
            "spawn_failed",
            format!("Falha ao executar o PowerShell: {error}"),
        )
    })
}
