//! Comandos Tauri e inicialização do backend local.

use std::time::Duration;

use tauri::{AppHandle, Manager, State};

use crate::runtime::health::wait_for_readiness;
use crate::runtime::ports::find_free_port;
use crate::runtime::sidecar::{
    NativeBackendOptions, NATIVE_RUST_RUNTIME_ENV, SidecarEnv, SidecarOptions, is_dev_mode,
    RuntimeSecrets, load_or_create_secrets, resolve_dev_endpoint, resolve_native_axum_binary,
    resolve_production_paths, start_native_backend, start_sidecar,
};
use crate::state::{AppState, BackendSnapshot};

const READY_TIMEOUT: Duration = Duration::from_secs(30);

/// Único contrato exposto ao frontend: endpoint atual e status do backend.
#[tauri::command]
pub fn get_backend_endpoint(state: State<'_, AppState>) -> BackendSnapshot {
    state.snapshot()
}

/// Executado uma vez no `setup`: resolve o endpoint (dev) ou sobe o sidecar
/// Node (produção) e aguarda readiness.
pub async fn initialize_backend(app: AppHandle) {
    if is_dev_mode() {
        initialize_dev(app).await;
    } else {
        initialize_production(app).await;
    }
}

async fn initialize_dev(app: AppHandle) {
    let state = app.state::<AppState>();
    let endpoint = resolve_dev_endpoint();
    state.set_starting(&endpoint);
    log::info!("Modo dev: reutilizando o Express já iniciado em {endpoint}.");

    match wait_for_readiness(&endpoint, READY_TIMEOUT).await {
        Ok(()) => {
            state.set_ready(&endpoint);
            log::info!("Backend dev pronto em {endpoint}.");
        }
        Err(err) => {
            log::error!("Backend dev indisponível em {endpoint}: {err}");
            state.set_failed(Some(&endpoint));
        }
    }
}

async fn initialize_production(app: AppHandle) {
    let state = app.state::<AppState>();

    let app_data = match app.path().app_data_dir() {
        Ok(dir) => dir,
        Err(err) => {
            log::error!("Diretório de dados do app indisponível: {err}");
            state.set_failed(None);
            return;
        }
    };
    let resource_dir = match app.path().resource_dir() {
        Ok(dir) => dir,
        Err(err) => {
            log::error!("Diretório de recursos do app indisponível: {err}");
            state.set_failed(None);
            return;
        }
    };
    // Runtime Rust nativo opt-in: não resolve Node nem server.mjs. Os segredos
    // estáveis são compartilhados com o modo anterior para preservar a leitura
    // de credenciais já cifradas no SQLite. O modo padrão permanece inalterado
    // até a paridade funcional e a validação final serem aprovadas.
    if std::env::var(NATIVE_RUST_RUNTIME_ENV).ok().as_deref() == Some("1") {
        initialize_native_production(app.clone(), app_data, resource_dir).await;
        return;
    }

    let port = match find_free_port() {
        Ok(port) => port,
        Err(err) => {
            log::error!("Não foi possível reservar uma porta loopback livre: {err}");
            state.set_failed(None);
            return;
        }
    };
    let secrets = match load_runtime_secrets(app_data.clone()).await {
        Ok(secrets) => secrets,
        Err(err) => {
            log::error!("{err}");
            state.set_failed(None);
            return;
        }
    };
    let (node_binary, server_script) = match resolve_production_paths(&resource_dir) {
        Ok(paths) => paths,
        Err(err) => {
            log::error!("{err}");
            state.set_failed(None);
            return;
        }
    };

    let env = SidecarEnv::new(
        port,
        app_data.join("calmon-brain"),
        secrets.jwt_secret,
        secrets.keyvault_master_key,
    );
    let endpoint = env.endpoint();
    state.set_starting(&endpoint);

    let options = SidecarOptions {
        node_binary,
        server_script,
        env,
        log_path: app_data.join("logs").join("sidecar.log"),
    };

    match start_sidecar(options).await {
        Ok(runtime) => {
            let endpoint = runtime.endpoint.clone();
            state.attach_child(runtime);
            state.set_ready(&endpoint);
            log::info!("Backend de produção pronto em {endpoint}.");
        }
        Err(err) => {
            log::error!("{err}");
            state.set_failed(Some(&endpoint));
        }
    }
}

async fn initialize_native_production(
    app: AppHandle,
    app_data: std::path::PathBuf,
    resource_dir: std::path::PathBuf,
) {
    let state = app.state::<AppState>();
    let port = match find_free_port() {
        Ok(port) => port,
        Err(err) => {
            log::error!("Não foi possível reservar uma porta loopback livre: {err}");
            state.set_failed(None);
            return;
        }
    };
    let binary = match resolve_native_axum_binary(&resource_dir) {
        Ok(binary) => binary,
        Err(err) => {
            log::error!("{err}");
            state.set_failed(None);
            return;
        }
    };
    let secrets = match load_runtime_secrets(app_data.clone()).await {
        Ok(secrets) => secrets,
        Err(err) => {
            log::error!("{err}");
            state.set_failed(None);
            return;
        }
    };

    let endpoint = format!("http://127.0.0.1:{port}");
    state.set_starting(&endpoint);

    let options = NativeBackendOptions {
        axum_binary: binary,
        port,
        data_dir: app_data.join("calmon-brain"),
        resource_dir,
        jwt_secret: secrets.jwt_secret,
        keyvault_master_key: secrets.keyvault_master_key,
        log_path: app_data.join("logs").join("rust-backend.log"),
    };

    match start_native_backend(options).await {
        Ok(runtime) => {
            state.attach_child(runtime);
            state.set_ready(&endpoint);
            log::info!("Backend Rust nativo pronto em {endpoint}.");
        }
        Err(err) => {
            log::error!("{err}");
            state.set_failed(Some(&endpoint));
        }
    }
}

/// O acesso ao cofre do sistema pode bloquear enquanto o usuário desbloqueia
/// o Secret Service; mantenha esse trabalho fora dos workers assíncronos.
async fn load_runtime_secrets(app_data: std::path::PathBuf) -> Result<RuntimeSecrets, String> {
    tokio::task::spawn_blocking(move || load_or_create_secrets(&app_data))
        .await
        .map_err(|err| format!("worker de segredos terminou inesperadamente: {err}"))?
        .map_err(|err| err.to_string())
}
