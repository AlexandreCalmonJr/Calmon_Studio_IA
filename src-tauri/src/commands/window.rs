//! Janelas do shell: janela principal, Spotlight e atalho global.
//!
//! - A janela principal fecha para a bandeja (`hide`) em vez de encerrar.
//! - O Spotlight é criado em runtime (720x480, sem moldura, sempre no topo),
//!   carrega `<backend_endpoint>/chat` e esconde ao perder o foco.
//! - "Sair" (tray) marca a flag de saída e encerra o app de verdade.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::state::{AppState, BackendStatus};

pub const MAIN_WINDOW_LABEL: &str = "main";

/// Evento emitido à janela principal sempre que ela é escondida/mostrada.
///
/// O WebView2 no Windows não atualiza `document.visibilityState` quando a
/// janela nativa é escondida, então o frontend depende deste sinal explícito
/// (o mesmo nome é usado em src/services/desktop/tauriAdapter.ts).
pub const MAIN_WINDOW_VISIBILITY_EVENT: &str = "calmon:main-window-visibility";
pub const SPOTLIGHT_LABEL: &str = "spotlight";
pub const SPOTLIGHT_WIDTH: f64 = 720.0;
pub const SPOTLIGHT_HEIGHT: f64 = 480.0;

/// Rota da SPA servida pelo Express para o Spotlight.
const SPOTLIGHT_PATH: &str = "/chat";
/// Página neutra enquanto o backend ainda não está pronto.
const SPOTLIGHT_FALLBACK_URL: &str = "about:blank";
/// Polling curto que navega o Spotlight quando o backend fica pronto.
const SPOTLIGHT_SYNC_INTERVAL: Duration = Duration::from_millis(250);
const SPOTLIGHT_SYNC_TIMEOUT: Duration = Duration::from_secs(40);

/// Marcada por "Sair" (tray) ou encerramento do app: o próximo
/// `CloseRequested` deixa de esconder para a bandeja.
static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Modo benchmark (harness da Fase 1): janela oculta e close encerra de verdade,
/// para paridade com o baseline Electron executado em modo E2E.
fn bench_mode() -> bool {
    std::env::var("CALMON_BENCH_MODE").ok().as_deref() == Some("1")
}

pub fn is_quit_requested() -> bool {
    QUIT_REQUESTED.load(Ordering::SeqCst)
}

/// Encerra o app de verdade, ignorando o hide-on-close da janela principal.
pub fn request_quit(app: &AppHandle) {
    QUIT_REQUESTED.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Payload do evento de visibilidade da janela principal: `{ hidden: bool }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MainWindowVisibility {
    pub hidden: bool,
}

impl MainWindowVisibility {
    pub const HIDDEN: Self = Self { hidden: true };
    pub const SHOWN: Self = Self { hidden: false };
}

fn emit_main_window_visibility(window: &WebviewWindow, visibility: MainWindowVisibility) {
    if let Err(err) = window.emit(MAIN_WINDOW_VISIBILITY_EVENT, visibility) {
        log::warn!("Falha ao sinalizar visibilidade da janela principal: {err}");
    }
}

/// Esconde a janela principal e avisa o frontend explicitamente.
pub fn hide_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        log::warn!("Janela principal não encontrada para esconder.");
        return;
    };
    match window.hide() {
        Ok(()) => emit_main_window_visibility(&window, MainWindowVisibility::HIDDEN),
        Err(err) => log::error!("Falha ao esconder a janela principal: {err}"),
    }
}

/// Mostra e foca a janela principal (tray, duplo clique, segunda instância).
pub fn show_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        log::warn!("Janela principal não encontrada para exibir.");
        return;
    };
    let _ = window.unminimize();
    if let Err(err) = window.show() {
        log::error!("Falha ao mostrar a janela principal: {err}");
        return;
    }
    emit_main_window_visibility(&window, MainWindowVisibility::SHOWN);
    if let Err(err) = window.set_focus() {
        log::debug!("Foco da janela principal recusado: {err}");
    }
}

/// Comando: estado atual da janela principal.
///
/// O hide do setup (benchmark) acontece antes de o WebView carregar, quando o
/// evento ainda não tem quem o escute; o frontend consulta este comando ao
/// assinar para não ficar com o estado inicial errado.
#[tauri::command]
pub fn is_main_window_hidden(app: AppHandle) -> bool {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .and_then(|window| window.is_visible().ok())
        .map(|visible| !visible)
        .unwrap_or(false)
}

/// Decisão ao receber `CloseRequested` na janela principal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Esconde para a bandeja (comportamento padrão do app).
    Hide,
    /// Encerra o app de verdade (benchmark ou "Sair" já pedido).
    Exit,
}

/// Fechar esconde para a bandeja, exceto em benchmark ou após "Sair".
pub fn close_action(bench_mode: bool, quit_requested: bool) -> CloseAction {
    if bench_mode || quit_requested {
        CloseAction::Exit
    } else {
        CloseAction::Hide
    }
}

/// Fechar a janela principal esconde para a bandeja (comportamento do Electron).
pub fn setup_window_lifecycle(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        log::warn!("Janela principal ausente no setup; hide-on-close não aplicado.");
        return;
    };
    if bench_mode() {
        // Paridade com o baseline Electron (janela oculta no modo E2E).
        hide_main_window(app);
    }
    let window = main.clone();
    main.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            // O encerramento é sempre coordenado por nós: hide para o tray ou
            // `app.exit(0)` no benchmark. Nunca deixamos o destroy implícito.
            api.prevent_close();
            match close_action(bench_mode(), is_quit_requested()) {
                CloseAction::Hide => hide_main_window(window.app_handle()),
                CloseAction::Exit => {
                    if !is_quit_requested() {
                        request_quit(window.app_handle());
                    }
                }
            }
        }
    });
}

/// Monta a URL do Spotlight a partir do endpoint do backend (`.../chat`).
///
/// Só aceita HTTP(S) absoluto com host: o Spotlight nunca navega para
/// esquemas como `file:`, `javascript:` ou `data:`.
pub fn spotlight_url(endpoint: &str) -> Result<Url, String> {
    let base = endpoint.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("endpoint do backend vazio".to_string());
    }
    let mut url = Url::parse(base).map_err(|err| format!("endpoint inválido ({base}): {err}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(format!(
            "esquema não suportado para o Spotlight: {}",
            url.scheme()
        ));
    }
    if url.host_str().is_none() {
        return Err(format!("endpoint sem host: {base}"));
    }
    url.set_path(SPOTLIGHT_PATH);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// Cria (se necessário) a janela Spotlight e devolve o handle existente.
fn ensure_spotlight(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(SPOTLIGHT_LABEL) {
        return Ok(window);
    }

    let endpoint = app.state::<AppState>().snapshot().url;
    let ready_url = endpoint.as_deref().and_then(|raw| spotlight_url(raw).ok());
    let needs_sync = ready_url.is_none();
    let url = match ready_url {
        Some(url) => WebviewUrl::External(url),
        None => WebviewUrl::External(
            Url::parse(SPOTLIGHT_FALLBACK_URL)
                .map_err(|err| format!("URL de fallback inválida: {err}"))?,
        ),
    };

    let window = WebviewWindowBuilder::new(app, SPOTLIGHT_LABEL, url)
        .title("Calmon Spotlight")
        .inner_size(SPOTLIGHT_WIDTH, SPOTLIGHT_HEIGHT)
        .decorations(false)
        .always_on_top(true)
        .resizable(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|err| format!("Falha ao criar a janela Spotlight: {err}"))?;

    // Comportamento do Electron: some ao perder o foco.
    let spotlight = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Focused(false)) {
            let _ = spotlight.hide();
        }
    });

    if let Err(err) = crate::platform::configure_spotlight(&window) {
        log::warn!("Ajustes de plataforma do Spotlight falharam: {err}");
    }

    if needs_sync {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            wait_for_backend_and_sync(handle).await;
        });
    }

    Ok(window)
}

fn show_spotlight(window: &WebviewWindow) {
    if let Err(err) = window.show() {
        log::error!("Falha ao mostrar o Spotlight: {err}");
        return;
    }
    crate::platform::focus_spotlight(window);
}

/// Alterna o Spotlight (atalho global e item do tray).
pub fn toggle_spotlight(app: &AppHandle) {
    match ensure_spotlight(app) {
        Ok(window) => match window.is_visible() {
            Ok(true) => {
                if let Err(err) = window.hide() {
                    log::warn!("Falha ao esconder o Spotlight: {err}");
                }
            }
            Ok(false) => show_spotlight(&window),
            Err(err) => {
                log::warn!("Visibilidade do Spotlight indisponível ({err}); exibindo.");
                show_spotlight(&window);
            }
        },
        Err(err) => log::error!("{err}"),
    }
}

/// Resultado do comando `sync_spotlight_url` (sem dados sensíveis).
#[derive(Debug, Clone, Serialize)]
pub struct SpotlightSync {
    pub navigated: bool,
    pub reason: Option<String>,
}

impl SpotlightSync {
    fn skipped(reason: impl Into<String>) -> Self {
        Self {
            navigated: false,
            reason: Some(reason.into()),
        }
    }
}

/// Comando: navega o Spotlight para `<endpoint>/chat` se o backend estiver pronto.
#[tauri::command]
pub fn sync_spotlight_url(app: AppHandle) -> SpotlightSync {
    sync_spotlight_now(&app)
}

fn sync_spotlight_now(app: &AppHandle) -> SpotlightSync {
    let Some(spotlight) = app.get_webview_window(SPOTLIGHT_LABEL) else {
        return SpotlightSync::skipped("janela Spotlight não existe");
    };
    let snapshot = app.state::<AppState>().snapshot();
    if snapshot.status != BackendStatus::Ready {
        return SpotlightSync::skipped(format!("backend ainda não pronto ({:?})", snapshot.status));
    }
    let Some(endpoint) = snapshot.url.as_deref() else {
        return SpotlightSync::skipped("backend pronto sem endpoint");
    };
    let url = match spotlight_url(endpoint) {
        Ok(url) => url,
        Err(err) => return SpotlightSync::skipped(err),
    };
    match spotlight.navigate(url) {
        Ok(()) => SpotlightSync {
            navigated: true,
            reason: None,
        },
        Err(err) => SpotlightSync::skipped(format!("navegação recusada: {err}")),
    }
}

/// Aguarda o backend ficar pronto e navega o Spotlight criado com fallback.
async fn wait_for_backend_and_sync(app: AppHandle) {
    let deadline = Instant::now() + SPOTLIGHT_SYNC_TIMEOUT;
    loop {
        if sync_spotlight_now(&app).navigated {
            log::info!("Spotlight navegado para o backend pronto.");
            return;
        }
        let status = app.state::<AppState>().snapshot().status;
        if matches!(status, BackendStatus::Failed | BackendStatus::Stopped) {
            log::warn!("Spotlight mantido no fallback: backend {status:?}.");
            return;
        }
        if app.get_webview_window(SPOTLIGHT_LABEL).is_none() {
            return;
        }
        if Instant::now() >= deadline {
            log::warn!("Spotlight mantido no fallback: timeout aguardando o backend.");
            return;
        }
        tokio::time::sleep(SPOTLIGHT_SYNC_INTERVAL).await;
    }
}

/// Registra Ctrl+Shift+Space. Se o atalho já estiver em uso por outro app,
/// apenas loga e o tray continua funcionando.
pub fn register_spotlight_shortcut(app: &AppHandle) {
    let shortcut = crate::platform::SPOTLIGHT_SHORTCUT;
    let result = app
        .global_shortcut()
        .on_shortcut(shortcut, |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                toggle_spotlight(app);
            }
        });
    match result {
        Ok(()) => log::info!("Atalho global {shortcut} registrado para o Spotlight."),
        Err(err) => log::warn!("Atalho global {shortcut} indisponível: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_spotlight_url_from_endpoint() {
        let url = spotlight_url("http://127.0.0.1:3000").unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:3000/chat");
    }

    #[test]
    fn normalizes_trailing_slash_and_whitespace() {
        let url = spotlight_url("  http://127.0.0.1:3000/  ").unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:3000/chat");
    }

    #[test]
    fn discards_query_and_fragment_from_endpoint() {
        let url = spotlight_url("http://127.0.0.1:3000/api?token=abc#x").unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:3000/chat");
    }

    #[test]
    fn rejects_empty_or_invalid_endpoints() {
        assert!(spotlight_url("").is_err());
        assert!(spotlight_url("   ").is_err());
        assert!(spotlight_url("not a url").is_err());
        assert!(spotlight_url("ftp://127.0.0.1:3000").is_err());
        assert!(spotlight_url("file:///etc/passwd").is_err());
        assert!(spotlight_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn close_hides_to_tray_only_outside_bench_and_quit() {
        assert_eq!(close_action(false, false), CloseAction::Hide);
        assert_eq!(close_action(true, false), CloseAction::Exit);
        assert_eq!(close_action(false, true), CloseAction::Exit);
        assert_eq!(close_action(true, true), CloseAction::Exit);
    }

    #[test]
    fn visibility_payload_is_a_simple_hidden_flag() {
        assert_eq!(
            serde_json::to_value(MainWindowVisibility::HIDDEN).unwrap(),
            serde_json::json!({ "hidden": true })
        );
        assert_eq!(
            serde_json::to_value(MainWindowVisibility::SHOWN).unwrap(),
            serde_json::json!({ "hidden": false })
        );
    }
}
