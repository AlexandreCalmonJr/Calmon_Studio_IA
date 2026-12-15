//! Diferenças de plataforma do shell desktop.
//!
//! O tray e a janela Spotlight não se comportam igual em todo SO:
//! - Windows: cliques no tray chegam como eventos; a janela sempre-no-topo
//!   pode perder o z-order ao ser exibida sem foco.
//! - Linux: o tray (libappindicator/ksni) só entrega o menu; o compositor
//!   (especialmente Wayland) pode recusar always-on-top/skip-taskbar.
//!
//! Toda operação é best-effort: indisponibilidade vira log, nunca panic.

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "windows")]
use windows as imp;
#[cfg(target_os = "linux")]
use linux as imp;

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod imp {
    //! Fallback para macOS e demais alvos desktop do Tauri.

    use tauri::WebviewWindow;

    /// Atalho global do Spotlight (Command no macOS, como no Electron).
    pub const SPOTLIGHT_SHORTCUT: &str = "Command+Shift+Space";
    /// O tray do macOS entrega eventos de clique.
    pub const TRAY_CLICK_EVENTS: bool = true;

    pub fn configure_spotlight(window: &WebviewWindow) -> Result<(), String> {
        window
            .set_always_on_top(true)
            .map_err(|err| err.to_string())
    }

    pub fn focus_spotlight(window: &WebviewWindow) {
        let _ = window.set_focus();
    }
}

pub use imp::{SPOTLIGHT_SHORTCUT, TRAY_CLICK_EVENTS};
pub use imp::{configure_spotlight, focus_spotlight};
