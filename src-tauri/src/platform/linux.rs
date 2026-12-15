//! Comportamento específico do Linux (X11/Wayland).

use tauri::WebviewWindow;

/// Atalho global do Spotlight no Linux.
pub const SPOTLIGHT_SHORTCUT: &str = "Ctrl+Shift+Space";

/// Tray via libappindicator/ksni só entrega o menu: não há eventos de clique.
pub const TRAY_CLICK_EVENTS: bool = false;

/// Wayland pode recusar skip-taskbar/always-on-top; aplica best-effort.
pub fn configure_spotlight(window: &WebviewWindow) -> Result<(), String> {
    if let Err(err) = window.set_always_on_top(true) {
        log::debug!("Compositor recusou always-on-top: {err}");
    }
    if let Err(err) = window.set_skip_taskbar(true) {
        log::debug!("Compositor recusou skip-taskbar: {err}");
    }
    Ok(())
}

/// Alguns compositores negam foco a janelas abertas por atalho; apenas loga.
pub fn focus_spotlight(window: &WebviewWindow) {
    if let Err(err) = window.set_focus() {
        log::debug!("Compositor recusou o foco do Spotlight: {err}");
    }
}
