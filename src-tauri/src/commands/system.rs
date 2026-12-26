//! Integrações de sistema: bandeja (tray) e notificações nativas.

use tauri::AppHandle;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri_plugin_notification::NotificationExt;

use crate::commands::updater;
use crate::commands::window::{request_quit, show_main_window, toggle_spotlight};
use crate::platform;

const TRAY_ID: &str = "calmon-tray";
const TRAY_OPEN: &str = "tray-open";
const TRAY_SPOTLIGHT: &str = "tray-spotlight";
const TRAY_UPDATE: &str = "tray-update";
const TRAY_QUIT: &str = "tray-quit";

/// Limites de tamanho da notificação (contados em caracteres, não bytes).
pub const MAX_TITLE_CHARS: usize = 120;
pub const MAX_BODY_CHARS: usize = 1000;

/// Falhas de validação antes de a notificação chegar ao sistema operacional.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotificationError {
    EmptyTitle,
    TitleTooLong { max: usize },
    BodyTooLong { max: usize },
    ControlCharacters,
}

impl std::fmt::Display for NotificationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::EmptyTitle => write!(f, "título da notificação não pode ser vazio"),
            Self::TitleTooLong { max } => {
                write!(f, "título da notificação excede {max} caracteres")
            }
            Self::BodyTooLong { max } => {
                write!(f, "corpo da notificação excede {max} caracteres")
            }
            Self::ControlCharacters => {
                write!(f, "notificação contém caracteres de controle inválidos")
            }
        }
    }
}

impl std::error::Error for NotificationError {}

/// Valida e normaliza (trim) título/corpo antes de chegar ao SO.
///
/// O título é uma linha só; no corpo, quebras de linha e tabs são aceitáveis.
pub fn validate_notification(
    title: &str,
    body: &str,
) -> Result<(String, String), NotificationError> {
    let title = title.trim();
    let body = body.trim();
    if title.is_empty() {
        return Err(NotificationError::EmptyTitle);
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(NotificationError::TitleTooLong {
            max: MAX_TITLE_CHARS,
        });
    }
    if body.chars().count() > MAX_BODY_CHARS {
        return Err(NotificationError::BodyTooLong {
            max: MAX_BODY_CHARS,
        });
    }
    if title.chars().any(char::is_control)
        || body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(NotificationError::ControlCharacters);
    }
    Ok((title.to_string(), body.to_string()))
}

/// Único comando de notificação nativa: só título/corpo validados, nada genérico.
#[tauri::command]
pub fn show_notification(app: AppHandle, title: String, body: String) -> Result<(), String> {
    let (title, body) = validate_notification(&title, &body).map_err(|err| err.to_string())?;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|err| format!("Falha ao exibir a notificação nativa: {err}"))
}

/// Bandeja com menu fixo; clique esquerdo/duplo clique abre a janela principal.
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, TRAY_OPEN, "Abrir Calmon Studio", true, None::<&str>)?;
    let spotlight = MenuItem::with_id(
        app,
        TRAY_SPOTLIGHT,
        "Spotlight (Ctrl+Shift+Space)",
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, TRAY_QUIT, "Sair", true, None::<&str>)?;

    // O item de atualização só aparece quando há chave pública real: com a
    // pubkey vazia o updater fica desligado e o menu não oferece a ação.
    let update = if updater::is_enabled(app) {
        Some(MenuItem::with_id(
            app,
            TRAY_UPDATE,
            "Verificar atualizações",
            true,
            None::<&str>,
        )?)
    } else {
        None
    };
    let menu = match &update {
        Some(update) => Menu::with_items(app, &[&open, &spotlight, update, &separator, &quit])?,
        None => Menu::with_items(app, &[&open, &spotlight, &separator, &quit])?,
    };

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Calmon Studio · Controle & IA")
        .menu(&menu)
        // Clique esquerdo abre a janela; o menu fica no clique direito.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_OPEN => show_main_window(app),
            TRAY_SPOTLIGHT => toggle_spotlight(app),
            TRAY_UPDATE => updater::check_for_updates_from_tray(app),
            TRAY_QUIT => request_quit(app),
            other => log::debug!("Item de menu do tray sem ação: {other}"),
        });

    let icon = match Image::from_bytes(include_bytes!("../../icons/icon.png")) {
        Ok(icon) => Some(icon),
        Err(err) => {
            log::warn!("icons/icon.png inválido ({err}); usando o ícone padrão da janela.");
            app.default_window_icon().cloned()
        }
    };
    if let Some(icon) = icon {
        builder = builder.icon(icon);
    }

    // No Linux o tray só entrega o menu; registrar o handler de clique é inútil
    // (e o plugin nem dispara eventos).
    if platform::TRAY_CLICK_EVENTS {
        builder = builder.on_tray_icon_event(|tray, event| {
            let activate = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            );
            if activate {
                show_main_window(tray.app_handle());
            }
        });
    }

    // O TrayIcon fica registrado na tabela de recursos do app: descartar o
    // handle retornado não remove o ícone da bandeja.
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_and_trims_valid_notification() {
        let (title, body) = validate_notification("  Título  ", "  Corpo  ").unwrap();
        assert_eq!(title, "Título");
        assert_eq!(body, "Corpo");
    }

    #[test]
    fn accepts_empty_body_and_multiline_body() {
        assert!(validate_notification("Título", "").is_ok());
        assert!(validate_notification("Título", "linha 1\nlinha 2\ttab").is_ok());
    }

    #[test]
    fn rejects_empty_title() {
        assert_eq!(
            validate_notification("   ", "corpo"),
            Err(NotificationError::EmptyTitle)
        );
    }

    #[test]
    fn rejects_oversized_fields() {
        let title = "a".repeat(MAX_TITLE_CHARS + 1);
        assert!(matches!(
            validate_notification(&title, "corpo"),
            Err(NotificationError::TitleTooLong {
                max: MAX_TITLE_CHARS
            })
        ));
        let body = "b".repeat(MAX_BODY_CHARS + 1);
        assert!(matches!(
            validate_notification("título", &body),
            Err(NotificationError::BodyTooLong {
                max: MAX_BODY_CHARS
            })
        ));
    }

    #[test]
    fn counts_characters_not_bytes() {
        let title = "é".repeat(MAX_TITLE_CHARS);
        assert!(validate_notification(&title, "").is_ok());
    }

    #[test]
    fn rejects_control_characters() {
        assert_eq!(
            validate_notification("ti\u{0}tulo", "corpo"),
            Err(NotificationError::ControlCharacters)
        );
        assert_eq!(
            validate_notification("título", "corpo\u{7}"),
            Err(NotificationError::ControlCharacters)
        );
        assert_eq!(
            validate_notification("tí\ntulo", "corpo"),
            Err(NotificationError::ControlCharacters)
        );
    }
}
