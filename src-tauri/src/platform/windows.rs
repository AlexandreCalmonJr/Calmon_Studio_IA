//! Comportamento específico do Windows.

use tauri::WebviewWindow;

/// Atalho global do Spotlight (Ctrl, como no Electron e no rótulo do tray).
pub const SPOTLIGHT_SHORTCUT: &str = "Ctrl+Shift+Space";

/// O shell do Windows entrega cliques e duplo clique do tray.
pub const TRAY_CLICK_EVENTS: bool = true;

/// Reaplica always-on-top (o z-order se perde ao exibir sem foco) e mantém a
/// janela fora da barra de tarefas. Falhas viram erro textual: o chamador loga.
pub fn configure_spotlight(window: &WebviewWindow) -> Result<(), String> {
    window
        .set_always_on_top(true)
        .map_err(|err| format!("always-on-top indisponível: {err}"))?;
    window
        .set_skip_taskbar(true)
        .map_err(|err| format!("skip-taskbar indisponível: {err}"))
}

/// Foca o Spotlight. As restrições de foreground do Windows podem recusar;
/// nesse caso apenas registramos o motivo.
pub fn focus_spotlight(window: &WebviewWindow) {
    let _ = window.set_always_on_top(true);
    if let Err(err) = window.set_focus() {
        log::debug!("Windows recusou o foco do Spotlight: {err}");
    }
}
