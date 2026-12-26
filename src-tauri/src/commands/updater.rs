//! Updater assinado (Fase 8): checagem, consentimento e instalação.
//!
//! Regras de segurança:
//! - Sem `plugins.updater.pubkey` (ou sem endpoint), o updater fica
//!   **desativado** em runtime: o app abre normalmente e só loga o motivo.
//! - Nunca instala silenciosamente: o usuário confirma em diálogo nativo.
//! - Só instala depois de baixar e verificar a assinatura; antes disso o
//!   sidecar é encerrado com checkpoint/close do SQLite para preservar o banco.
//! - Nenhum comando genérico de shell/fs é exposto para o updater.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

use crate::commands::error::DesktopError;
use crate::runtime::update::{
    UPDATER_PLUGIN_CONFIG_KEY, UpdateDecision, UpdaterSettings, decide_update,
    format_update_message, parse_manifest, parse_version,
};
use crate::security::ipc_guard;
use crate::state::AppState;

/// Evita duas checagens/instalações simultâneas (tray + comando + clique duplo).
static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

/// Trava RAII liberada mesmo em erro (o processo saindo na instalação dispensa).
struct UpdateLock;

impl UpdateLock {
    fn acquire() -> Option<Self> {
        UPDATE_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for UpdateLock {
    fn drop(&mut self) {
        UPDATE_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

/// Configuração `plugins.updater` lida do `tauri.conf.json` em runtime.
pub fn settings(app: &AppHandle) -> UpdaterSettings {
    UpdaterSettings::from_plugin_config(app.config().plugins.0.get(UPDATER_PLUGIN_CONFIG_KEY))
}

/// `true` só com chave pública real e endpoint configurado.
pub fn is_enabled(app: &AppHandle) -> bool {
    settings(app).is_enabled()
}

/// Loga uma única vez no setup se o updater está ligado ou não (sem panic).
pub fn log_updater_status(app: &AppHandle) {
    let settings = settings(app);
    if settings.is_enabled() {
        log::info!(
            "Updater habilitado ({} endpoint(s) configurado(s)).",
            settings.endpoints.len()
        );
    } else {
        log::info!(
            "Updater desativado: 'plugins.updater.pubkey' vazia ou sem endpoints em tauri.conf.json \
             (ver docs/referencia/UPDATER_TAURI.md). O app segue normalmente."
        );
    }
}

/// Estado final de uma checagem (contrato estável para o frontend).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    /// Chave pública ausente/vazia: nada foi consultado.
    Disabled,
    /// Nenhuma versão mais nova anunciada.
    UpToDate,
    /// Havia atualização, mas o usuário recusou o diálogo.
    Declined,
    /// Baixada, verificada e entregue ao instalador.
    Installed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateCheckResult {
    pub status: UpdateStatus,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
}

impl UpdateCheckResult {
    fn new(status: UpdateStatus, current: &str, latest: Option<&str>, notes: Option<&str>) -> Self {
        Self {
            status,
            current_version: current.to_string(),
            latest_version: latest.map(str::to_string),
            notes: notes.map(str::to_string),
        }
    }
}

/// De onde a checagem partiu: o tray mostra diálogos de resultado; o comando
/// devolve o resultado tipado ao frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpdateOrigin {
    Command,
    Tray,
}

/// Comando do frontend (somente janela principal): consulta, pede
/// consentimento e instala se o usuário aceitar.
#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<UpdateCheckResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    run_update_flow(&app, UpdateOrigin::Command).await
}

/// Ação do item de tray "Verificar atualizações" (só existe quando habilitado).
pub fn check_for_updates_from_tray(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        match run_update_flow(&handle, UpdateOrigin::Tray).await {
            Ok(result) => log::info!("Updater (tray): {:?}.", result.status),
            Err(err) => {
                log::warn!("Updater (tray) falhou: {err}");
                show_message(
                    &handle,
                    "Atualização",
                    format!("Não foi possível verificar ou instalar a atualização.\n\n{err}"),
                );
            }
        }
    });
}

async fn run_update_flow(
    app: &AppHandle,
    origin: UpdateOrigin,
) -> Result<UpdateCheckResult, DesktopError> {
    let current = parse_version(&app.package_info().version.to_string()).map_err(|err| {
        DesktopError::new(
            "invalid_app_version",
            format!("Versão do app inválida: {err}"),
        )
    })?;
    let current_version = current.to_string();

    if !is_enabled(app) {
        log::info!("Updater desativado: nenhuma verificação foi feita.");
        if origin == UpdateOrigin::Tray {
            show_message(
                app,
                "Atualizações",
                "O updater está desativado nesta build (chave pública não configurada)."
                    .to_string(),
            );
        }
        return Ok(UpdateCheckResult::new(
            UpdateStatus::Disabled,
            &current_version,
            None,
            None,
        ));
    }

    let Some(_lock) = UpdateLock::acquire() else {
        return Err(DesktopError::new(
            "update_in_progress",
            "Já existe uma verificação ou instalação de atualização em andamento.",
        ));
    };

    let updater = app.updater_builder().build().map_err(map_updater_error)?;
    let update = updater.check().await.map_err(map_updater_error)?;
    let Some(update) = update else {
        log::info!("Nenhuma atualização disponível (versão {current_version}).");
        if origin == UpdateOrigin::Tray {
            show_message(
                app,
                "Atualizações",
                format!("Você já está na versão mais recente ({current_version})."),
            );
        }
        return Ok(UpdateCheckResult::new(
            UpdateStatus::UpToDate,
            &current_version,
            None,
            None,
        ));
    };

    // Defesa extra antes do download: o manifest cru precisa ser coerente com
    // o que o plugin anunciou (versão legível, url e assinatura não vazias).
    let manifest = parse_manifest(&update.raw_json.to_string()).map_err(|err| {
        DesktopError::new(
            "invalid_update_manifest",
            format!("Manifesto de atualização inválido: {err}"),
        )
    })?;
    let latest = parse_version(&update.version).map_err(|err| {
        DesktopError::new(
            "invalid_update_manifest",
            format!("Versão anunciada inválida: {err}"),
        )
    })?;
    let latest_version = latest.to_string();

    if manifest.version != latest {
        return Err(DesktopError::new(
            "invalid_update_manifest",
            format!(
                "Manifesto anuncia {} mas o updater recebeu {latest}.",
                manifest.version
            ),
        ));
    }

    if decide_update(&current, &latest) == UpdateDecision::UpToDate {
        log::info!("Updater anunciou {latest}, mas não é mais novo que {current_version}.");
        if origin == UpdateOrigin::Tray {
            show_message(
                app,
                "Atualizações",
                format!("Você já está na versão mais recente ({current_version})."),
            );
        }
        return Ok(UpdateCheckResult::new(
            UpdateStatus::UpToDate,
            &current_version,
            Some(&latest_version),
            None,
        ));
    }

    let notes = update.body.clone().or_else(|| manifest.notes.clone());
    let message = format_update_message(&current, &latest, notes.as_deref());
    if !confirm(app, &message).await {
        log::info!("Atualização {latest} recusada pelo usuário.");
        return Ok(UpdateCheckResult::new(
            UpdateStatus::Declined,
            &current_version,
            Some(&latest_version),
            notes.as_deref(),
        ));
    }

    log::info!("Baixando atualização {latest}…");
    // `download` baixa e valida a assinatura com a pubkey configurada; nada foi
    // instalado ainda e nenhum dado do usuário foi tocado.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(map_updater_error)?;

    // Encerra o sidecar com shutdown gracioso (checkpoint WAL/close do SQLite)
    // antes de entregar o processo ao instalador. Banco e configurações vivem em
    // app_data_dir e são preservados pelo updater.
    if let Some(state) = app.try_state::<AppState>() {
        state.shutdown();
    }

    if let Err(err) = update.install(bytes) {
        log::error!("Instalação falhou após encerrar o backend ({err}); reiniciando o backend.");
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            crate::commands::backend::initialize_backend(handle).await;
        });
        return Err(map_updater_error(err));
    }

    log::info!("Atualização {latest} instalada.");
    // No Windows o plugin sai do processo após lançar o instalador; nas demais
    // plataformas é preciso reiniciar para carregar a versão nova.
    #[cfg(not(windows))]
    app.restart();

    #[cfg(windows)]
    Ok(UpdateCheckResult::new(
        UpdateStatus::Installed,
        &current_version,
        Some(&latest_version),
        notes.as_deref(),
    ))
}

/// Diálogo nativo de consentimento (Ok = baixar e instalar).
async fn confirm(app: &AppHandle, message: &str) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .message(message.to_string())
        .title("Atualização do Calmon Studio")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Baixar e instalar".to_string(),
            "Agora não".to_string(),
        ));
    if let Some(window) = visible_main_window(app) {
        dialog = dialog.parent(&window);
    }
    dialog.show(move |confirmed| {
        let _ = tx.send(confirmed);
    });
    rx.await.unwrap_or(false)
}

/// Diálogo informativo sem espera (resultado de tray/erros).
fn show_message(app: &AppHandle, title: &str, message: String) {
    let mut dialog = app.dialog().message(message).title(title.to_string());
    if let Some(window) = visible_main_window(app) {
        dialog = dialog.parent(&window);
    }
    dialog.show(|_| {});
}

/// Só ancora o diálogo na janela principal quando ela está visível: o tray
/// pode disparar a checagem com a janela escondida.
fn visible_main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(crate::commands::window::MAIN_WINDOW_LABEL)
        .filter(|window| window.is_visible().unwrap_or(false))
}

fn map_updater_error(error: tauri_plugin_updater::Error) -> DesktopError {
    DesktopError::new("updater_failed", format!("Falha no updater: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn result_serializes_snake_case_status() {
        let result = UpdateCheckResult::new(
            UpdateStatus::UpToDate,
            "1.0.0",
            Some("1.1.0"),
            Some("notas"),
        );
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "status": "up_to_date",
                "current_version": "1.0.0",
                "latest_version": "1.1.0",
                "notes": "notas"
            })
        );
    }

    #[test]
    fn lock_is_exclusive_and_released_on_drop() {
        let first = UpdateLock::acquire().expect("primeira trava");
        assert!(UpdateLock::acquire().is_none());
        drop(first);
        assert!(UpdateLock::acquire().is_some());
    }
}
