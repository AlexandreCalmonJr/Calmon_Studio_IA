//! Ciclo de vida do backend local: modo de compatibilidade e runtime Rust nativo opt-in.
//!
//! ## Topologia
//!
//! - **Padrão** (flag ausente) ou flag `1`: o Axum (`calmon-api`, externalBin) escuta a porta
//!   pública (`CALMON_AXUM_PORT`) e o Node escuta `127.0.0.1` na porta interna
//!   (`CALMON_EXPRESS_INTERNAL_PORT`). O Axum é a porta de entrada e proxia o
//!   que ainda não migrou para o Express.
//! - Flag diferente de `1` (`CALMON_AXUM_FRONTDOOR=0`): só o Node escuta a
//!   porta pública (modo de compatibilidade).
//!
//! O Node também recebe `CALMON_AXUM_FRONTDOOR=1` junto da porta interna: é o
//! `server.ts` que troca o `listen` para a porta interna. Nesse modo o próprio
//! `server.ts` força `CALMON_USE_AXUM` e `CALMON_RUST_WRITES` vazios no processo
//! Express (evita proxiar de volta ao Axum); o shell já envia esses dois valores
//! vazios e as escritas sob flag pertencem somente ao processo Axum.
//!
//! A flag é lida do ambiente do processo Tauri. O modo frontdoor é padrão; use
//! `CALMON_AXUM_FRONTDOOR=0` apenas para voltar ao modo Node de compatibilidade.
//!
//! ## Python (ADR-007)
//!
//! No spawn do Node, `CALMON_PYTHON_HOME` aponta para o runtime empacotado em
//! `resource_dir()/python` **quando** o usuário não definiu
//! `CALMON_PYTHON_HOME`/`PYTHON_BIN` (ver `runtime::python`). Dependências não
//! são instaladas aqui: o perfil core vem de `npm run sidecar:install`.

use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

use crate::runtime::health::{READY_TIMEOUT_TOTAL, wait_for_readiness};
use crate::runtime::ports::{find_free_port, pick_distinct_port};
use crate::runtime::python::{PYTHON_BIN_ENV, PYTHON_HOME_ENV, bundled_python_home, resolve};

pub const DEV_DEFAULT_URL: &str = "http://127.0.0.1:3000";
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// Flag da Fase 4b lida do ambiente do shell Tauri.
pub const FRONTDOOR_ENV: &str = "CALMON_AXUM_FRONTDOOR";
/// Porta pública do Axum (e `PORT` do Node, que referencia a pública).
pub const AXUM_PORT_ENV: &str = "CALMON_AXUM_PORT";
/// Porta interna loopback do Express no modo frontdoor.
pub const EXPRESS_INTERNAL_PORT_ENV: &str = "CALMON_EXPRESS_INTERNAL_PORT";
/// Endpoint interno do Express (o Axum lê esta antes da porta).
pub const EXPRESS_INTERNAL_URL_ENV: &str = "CALMON_EXPRESS_INTERNAL_URL";
/// Nome do externalBin do Axum (ao lado do `calmon-node`).
pub const AXUM_BINARY_NAME: &str = "calmon-api";

/// Opt-in para iniciar o Axum diretamente, sem procurar ou iniciar Node.
pub const NATIVE_RUST_RUNTIME_ENV: &str = "CALMON_NATIVE_RUST_RUNTIME";

/// Resolve o Python que o backend Axum deve usar. Mantém a precedência das
/// configurações do usuário e aceita o runtime Tauri empacotado em Windows/Linux.
fn python_runtime_env_pairs(resource_dir: &Path) -> Vec<(String, String)> {
    let bundled_python = bundled_python_home(resource_dir);
    let runtime = resolve(
        std::env::var(PYTHON_HOME_ENV).ok().as_deref(),
        std::env::var(PYTHON_BIN_ENV).ok().as_deref(),
        bundled_python.as_deref(),
    );
    let mut pairs = Vec::new();
    if let Some(binary) = runtime.binary.as_ref() {
        pairs.push((
            "CALMON_PYTHON_BIN".to_owned(),
            binary.to_string_lossy().into_owned(),
        ));
    }
    pairs.extend(runtime.env_pairs());
    pairs
}


const LEGACY_SECRETS_FILE_NAME: &str = "runtime-secrets.json";
const SECRET_STORE_TARGET: &str = "com.calmonstudio.hub.runtime-secrets.v1";
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const AXUM_LOG_FILE_NAME: &str = "axum.log";

/// Em dev o Express já é iniciado pelo `beforeDevCommand` (`npm run dev`).
/// `cfg!(debug_assertions)` cobre `tauri dev`; `CALMON_TAURI_DEV_URL` permite
/// apontar para um backend já em execução mesmo em build release.
pub fn is_dev_mode() -> bool {
    cfg!(debug_assertions) || std::env::var_os("CALMON_TAURI_DEV_URL").is_some()
}

pub fn resolve_dev_endpoint() -> String {
    let raw = std::env::var("CALMON_TAURI_DEV_URL").ok();
    normalize_endpoint(raw.as_deref())
}

pub fn normalize_endpoint(raw: Option<&str>) -> String {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEV_DEFAULT_URL)
        .trim_end_matches('/')
        .to_string()
}

/// `CALMON_AXUM_FRONTDOOR=1` (comparação exata, com trim) liga a topologia 4b.
pub fn flag_enabled(raw: Option<&str>) -> bool {
    raw.map(str::trim) == Some("1")
}

/// Axum é o backend público padrão; `0` (ou outro valor diferente de `1`)
/// mantém o modo Node de compatibilidade.
pub fn frontdoor_requested() -> bool {
    std::env::var(FRONTDOOR_ENV)
        .map(|raw| flag_enabled(Some(&raw)))
        .unwrap_or(true)
}

/// Segredos de runtime carregados do armazenamento seguro do sistema operacional.
#[derive(Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct RuntimeSecrets {
    #[serde(rename = "jwtSecret")]
    pub jwt_secret: String,
    #[serde(rename = "keyvaultMasterKey")]
    pub keyvault_master_key: String,
}

trait RuntimeSecretStore {
    fn read(&self) -> Result<Option<String>, SidecarError>;
    fn write(&self, value: &str) -> Result<(), SidecarError>;
}

struct OsRuntimeSecretStore;

impl RuntimeSecretStore for OsRuntimeSecretStore {
    fn read(&self) -> Result<Option<String>, SidecarError> {
        os_secret_store_read()
    }

    fn write(&self, value: &str) -> Result<(), SidecarError> {
        os_secret_store_write(value)
    }
}

/// Carrega os segredos do cofre nativo do SO. O JSON legado só é usado como
/// origem de migração: ele é removido depois de gravar e verificar a credencial.
pub fn load_or_create_secrets(app_data_dir: &Path) -> Result<RuntimeSecrets, SidecarError> {
    load_or_create_secrets_with(app_data_dir, &OsRuntimeSecretStore)
}

fn load_or_create_secrets_with(
    app_data_dir: &Path,
    store: &dyn RuntimeSecretStore,
) -> Result<RuntimeSecrets, SidecarError> {
    let legacy_path = app_data_dir.join(LEGACY_SECRETS_FILE_NAME);

    if let Some(serialized) = store.read()? {
        let secrets = parse_runtime_secrets(&serialized, "cofre do sistema")?;
        if let Some(legacy) = read_runtime_secrets(&legacy_path)? {
            if legacy != secrets {
                return Err(SidecarError::Secrets(
                    "o segredo legado diverge do segredo no cofre do sistema; ambos foram preservados"
                        .to_owned(),
                ));
            }
            remove_legacy_secrets(&legacy_path)?;
        }
        return Ok(secrets);
    }

    let secrets = match read_runtime_secrets(&legacy_path)? {
        Some(legacy) => legacy,
        None => RuntimeSecrets {
            jwt_secret: generate_secret()?,
            keyvault_master_key: generate_secret()?,
        },
    };
    let serialized = serde_json::to_string(&secrets)
        .map_err(|err| SidecarError::Secrets(format!("serialização falhou: {err}")))?;

    store.write(&serialized)?;
    let persisted = store.read()?.ok_or_else(|| {
        SidecarError::Secrets(
            "o cofre do sistema não confirmou a persistência dos segredos".to_owned(),
        )
    })?;
    if persisted != serialized {
        return Err(SidecarError::Secrets(
            "a verificação do cofre do sistema retornou conteúdo divergente; arquivo legado preservado"
                .to_owned(),
        ));
    }

    if legacy_path.exists() {
        remove_legacy_secrets(&legacy_path)?;
    }
    Ok(secrets)
}

fn parse_runtime_secrets(raw: &str, source: &str) -> Result<RuntimeSecrets, SidecarError> {
    let parsed = serde_json::from_str::<RuntimeSecrets>(raw).map_err(|err| {
        SidecarError::Secrets(format!("{source} contém dados inválidos: {err}"))
    })?;
    if parsed.jwt_secret.trim().encode_utf16().count() < 16
        || parsed.keyvault_master_key.trim().encode_utf16().count() < 16
    {
        return Err(SidecarError::Secrets(format!(
            "{source} contém segredos ausentes ou curtos"
        )));
    }
    Ok(parsed)
}

fn read_runtime_secrets(path: &Path) -> Result<Option<RuntimeSecrets>, SidecarError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(SidecarError::Secrets(format!(
                "não foi possível inspecionar {}: {err}",
                path.display()
            )));
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(SidecarError::Secrets(format!(
            "{} não é um arquivo regular de segredos",
            path.display()
        )));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|err| {
            SidecarError::Secrets(format!(
                "não foi possível restringir as permissões de {}: {err}",
                path.display()
            ))
        })?;
    }

    let raw = fs::read_to_string(path).map_err(|err| {
        SidecarError::Secrets(format!("não foi possível ler {}: {err}", path.display()))
    })?;
    parse_runtime_secrets(&raw, &format!("{} (arquivo legado)", path.display())).map(Some)
}

fn remove_legacy_secrets(path: &Path) -> Result<(), SidecarError> {
    fs::remove_file(path).map_err(|err| {
        SidecarError::Secrets(format!(
            "segredos já migrados, mas não foi possível remover o arquivo legado {}: {err}",
            path.display()
        ))
    })
}

#[cfg(windows)]
fn os_secret_store_read() -> Result<Option<String>, SidecarError> {
    use windows_sys::Win32::Foundation::{ERROR_NOT_FOUND, GetLastError};
    use windows_sys::Win32::Security::Credentials::{
        CRED_TYPE_GENERIC, CREDENTIALW, CredFree, CredReadW,
    };

    let target: Vec<u16> = SECRET_STORE_TARGET.encode_utf16().chain(std::iter::once(0)).collect();
    let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
    let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
    if ok == 0 {
        let error = unsafe { GetLastError() };
        if error == ERROR_NOT_FOUND {
            return Ok(None);
        }
        return Err(SidecarError::Secrets(format!(
            "Windows Credential Manager não pôde ler a credencial (código {error})"
        )));
    }

    let result = unsafe {
        let entry = &*credential;
        if entry.CredentialBlob.is_null() || entry.CredentialBlobSize == 0 {
            Err(SidecarError::Secrets(
                "Windows Credential Manager retornou uma credencial vazia".to_owned(),
            ))
        } else {
            let bytes = std::slice::from_raw_parts(
                entry.CredentialBlob,
                entry.CredentialBlobSize as usize,
            );
            String::from_utf8(bytes.to_vec()).map(Some).map_err(|err| {
                SidecarError::Secrets(format!(
                    "credencial do Windows não contém UTF-8 válido: {err}"
                ))
            })
        }
    };
    unsafe { CredFree(credential as *const std::ffi::c_void) };
    result
}

#[cfg(windows)]
fn os_secret_store_write(value: &str) -> Result<(), SidecarError> {
    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredWriteW,
    };

    let target: Vec<u16> = SECRET_STORE_TARGET.encode_utf16().chain(std::iter::once(0)).collect();
    let comment: Vec<u16> = "Calmon Studio runtime secrets".encode_utf16().chain(std::iter::once(0)).collect();
    let mut bytes = value.as_bytes().to_vec();
    if bytes.len() > 5 * 512 {
        return Err(SidecarError::Secrets(
            "segredos excedem o limite do Windows Credential Manager".to_owned(),
        ));
    }
    let credential = CREDENTIALW {
        Flags: 0,
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_ptr() as *mut u16,
        Comment: comment.as_ptr() as *mut u16,
        LastWritten: unsafe { std::mem::zeroed() },
        CredentialBlobSize: bytes.len() as u32,
        CredentialBlob: bytes.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        AttributeCount: 0,
        Attributes: std::ptr::null_mut(),
        TargetAlias: std::ptr::null_mut(),
        UserName: std::ptr::null_mut(),
    };
    let ok = unsafe { CredWriteW(&credential, 0) };
    bytes.fill(0);
    if ok == 0 {
        let error = unsafe { windows_sys::Win32::Foundation::GetLastError() };
        return Err(SidecarError::Secrets(format!(
            "Windows Credential Manager não pôde gravar a credencial (código {error})"
        )));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn secret_tool_command(args: &[&str], input: Option<&str>) -> Result<std::process::Output, SidecarError> {
    use std::process::{Command as ProcessCommand, Stdio};

    let mut command = ProcessCommand::new("secret-tool");
    command.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if input.is_some() {
        command.stdin(Stdio::piped());
    } else {
        command.stdin(Stdio::null());
    }
    let mut child = command.spawn().map_err(|err| {
        SidecarError::Secrets(format!(
            "Secret Service indisponível: não foi possível iniciar secret-tool ({err}); instale libsecret-tools e configure um cofre de sessão"
        ))
    })?;
    if let Some(value) = input {
        let mut stdin = child.stdin.take().ok_or_else(|| {
            SidecarError::Secrets("não foi possível abrir stdin de secret-tool".to_owned())
        })?;
        stdin.write_all(value.as_bytes()).map_err(|err| {
            SidecarError::Secrets(format!("não foi possível enviar segredo ao Secret Service: {err}"))
        })?;
    }
    child.wait_with_output().map_err(|err| {
        SidecarError::Secrets(format!("falha ao aguardar secret-tool: {err}"))
    })
}

#[cfg(target_os = "linux")]
fn os_secret_store_read() -> Result<Option<String>, SidecarError> {
    let args = [
        "lookup",
        "service",
        "com.calmonstudio.hub",
        "account",
        "runtime-secrets-v1",
    ];
    let lookup = secret_tool_command(&args, None)?;
    if !lookup.status.success() {
        let stderr = String::from_utf8_lossy(&lookup.stderr);
        if stderr.trim().is_empty() {
            // secret-tool retorna status 1 e stderr vazio quando não há item.
            return Ok(None);
        }
        return Err(SidecarError::Secrets(format!(
            "Secret Service não conseguiu ler/desbloquear a credencial: {}",
            stderr.trim()
        )));
    }
    let value = String::from_utf8(lookup.stdout).map_err(|err| {
        SidecarError::Secrets(format!("Secret Service retornou dados não UTF-8: {err}"))
    })?;
    Ok(Some(value.trim_end_matches(['\\r', '\\n']).to_owned()))
}

#[cfg(target_os = "linux")]
fn os_secret_store_write(value: &str) -> Result<(), SidecarError> {
    let args = [
        "store",
        "--label=Calmon Studio runtime secrets",
        "service",
        "com.calmonstudio.hub",
        "account",
        "runtime-secrets-v1",
    ];
    let output = secret_tool_command(&args, Some(value))?;
    if !output.status.success() {
        return Err(SidecarError::Secrets(format!(
            "Secret Service não pôde armazenar a credencial: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn os_secret_store_read() -> Result<Option<String>, SidecarError> {
    Err(SidecarError::Secrets(
        "armazenamento seguro nativo ainda não foi implementado para este sistema operacional"
            .to_owned(),
    ))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn os_secret_store_write(_value: &str) -> Result<(), SidecarError> {
    Err(SidecarError::Secrets(
        "armazenamento seguro nativo ainda não foi implementado para este sistema operacional"
            .to_owned(),
    ))
}

/// 32 bytes do CSPRNG do sistema em hexadecimal (64 caracteres).
pub fn generate_secret() -> Result<String, SidecarError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| SidecarError::Secrets(format!("CSPRNG do sistema indisponível: {err}")))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Ambiente passado aos processos do backend conforme o modo de runtime (Node ou Axum).
#[derive(Clone)]
pub struct SidecarEnv {
    pub host: String,
    pub port: u16,
    pub sqlite_data_dir: PathBuf,
    pub jwt_secret: String,
    pub keyvault_master_key: String,
}

impl SidecarEnv {
    pub fn new(
        port: u16,
        sqlite_data_dir: PathBuf,
        jwt_secret: String,
        keyvault_master_key: String,
    ) -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port,
            sqlite_data_dir,
            jwt_secret,
            keyvault_master_key,
        }
    }

    pub fn endpoint(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    fn base_pairs(&self) -> Vec<(String, String)> {
        vec![
            ("HOST".to_string(), self.host.clone()),
            ("PORT".to_string(), self.port.to_string()),
            (
                "SQLITE_DATA_DIR".to_string(),
                self.sqlite_data_dir.to_string_lossy().into_owned(),
            ),
            ("NODE_ENV".to_string(), "production".to_string()),
            ("JWT_SECRET".to_string(), self.jwt_secret.clone()),
            (
                "KEYVAULT_MASTER_KEY".to_string(),
                self.keyvault_master_key.clone(),
            ),
        ]
    }

    /// Ambiente do Node na topologia antiga (só Express na porta pública).
    pub fn to_pairs(&self) -> Vec<(String, String)> {
        self.base_pairs()
    }

    /// Ambiente do Node no modo frontdoor: escuta a porta interna, mantém
    /// `PORT` na pública (origem/beacon do `server.ts`) e não proxiar de volta
    /// ao Axum (`CALMON_USE_AXUM=0`, sem escritas no Express).
    pub fn to_pairs_frontdoor(&self, express_internal_port: u16) -> Vec<(String, String)> {
        let mut pairs = self.base_pairs();
        pairs.push((FRONTDOOR_ENV.to_string(), "1".to_string()));
        pairs.push((
            EXPRESS_INTERNAL_PORT_ENV.to_string(),
            express_internal_port.to_string(),
        ));
        pairs.push((AXUM_PORT_ENV.to_string(), self.port.to_string()));
        pairs.push(("CALMON_USE_AXUM".to_string(), "0".to_string()));
        pairs.push(("CALMON_RUST_WRITES".to_string(), String::new()));
        // No frontdoor mode, o worker Python é dono do Axum. O Node continua
        // lendo o token compartilhado, mas não tenta subir uma segunda cópia.
        pairs.push((
            "CALMON_APP_ROOT".to_string(),
            self.sqlite_data_dir.to_string_lossy().into_owned(),
        ));
        pairs.push(("CALMON_ENABLE_PYTHON_WORKER".to_string(), "0".to_string()));
        pairs
    }

    /// Ambiente do Axum no modo frontdoor. Sem segredos: o Axum autentica pela
    /// sessão no SQLite e não usa `JWT_SECRET`/`KEYVAULT_MASTER_KEY`.
    pub fn axum_pairs(
        &self,
        express_internal_port: u16,
        rust_writes: Option<&str>,
    ) -> Vec<(String, String)> {
        vec![
            (FRONTDOOR_ENV.to_string(), "1".to_string()),
            (AXUM_PORT_ENV.to_string(), self.port.to_string()),
            (
                EXPRESS_INTERNAL_PORT_ENV.to_string(),
                express_internal_port.to_string(),
            ),
            (
                EXPRESS_INTERNAL_URL_ENV.to_string(),
                format!("http://127.0.0.1:{express_internal_port}"),
            ),
            (
                "SQLITE_DATA_DIR".to_string(),
                self.sqlite_data_dir.to_string_lossy().into_owned(),
            ),
            (
                "CALMON_APP_ROOT".to_string(),
                self.sqlite_data_dir.to_string_lossy().into_owned(),
            ),
            (
                "PYTHON_WORKER_DATA_DIR".to_string(),
                self.sqlite_data_dir
                    .join(".calmon-brain")
                    .join("python-worker")
                    .to_string_lossy()
                    .into_owned(),
            ),
            ("NODE_ENV".to_string(), "production".to_string()),
            (
                "CALMON_RUST_WRITES".to_string(),
                rust_writes.unwrap_or_default().to_string(),
            ),
        ]
    }
}

impl fmt::Debug for SidecarEnv {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SidecarEnv")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("sqlite_data_dir", &self.sqlite_data_dir)
            .field("jwt_secret", &"<redacted>")
            .field("keyvault_master_key", &"<redacted>")
            .finish()
    }
}

/// Erros do backend local com mensagens acionáveis e sem segredos.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarError {
    NodeNotFound {
        resource_dir: PathBuf,
        tried: Vec<String>,
    },
    AxumNotFound {
        tried: Vec<String>,
    },
    ScriptNotFound {
        resource_dir: PathBuf,
        tried: Vec<String>,
    },
    Secrets(String),
    Log(String),
    Ports(String),
    Spawn(String),
    Readiness(String),
}

impl fmt::Display for SidecarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NodeNotFound {
                resource_dir,
                tried,
            } => write!(
                f,
                "runtime Node não encontrado (procurei ao lado do executável e em {}: {}). Gere com `npm run desktop:tauri:prepare-sidecar` (`calmon-node` como externalBin).",
                resource_dir.display(),
                tried.join(", ")
            ),
            Self::AxumNotFound { tried } => write!(
                f,
                "binário Rust/Axum (`{AXUM_BINARY_NAME}`) não encontrado (procurei: {}). Gere com `cargo build --release -p calmon-api --manifest-path src-rust/Cargo.toml` e prepare o externalBin desktop.",
                tried.join(", ")
            ),
            Self::ScriptNotFound {
                resource_dir,
                tried,
            } => write!(
                f,
                "bundle do servidor Node não encontrado em {} (procurei: {}). Gere com `npm run build:server:standalone` e empacote como recurso.",
                resource_dir.display(),
                tried.join(", ")
            ),
            Self::Secrets(msg) => write!(f, "falha ao preparar segredos de runtime: {msg}"),
            Self::Log(msg) => write!(f, "falha ao preparar log do backend: {msg}"),
            Self::Ports(msg) => write!(f, "falha ao reservar portas loopback: {msg}"),
            Self::Spawn(msg) => write!(f, "falha ao iniciar o backend local: {msg}"),
            Self::Readiness(msg) => write!(f, "backend local não ficou pronto: {msg}"),
        }
    }
}

impl std::error::Error for SidecarError {}

/// Localiza o binário Node e o bundle do servidor no app empacotado.
///
/// `externalBin` (o runtime Node) é instalado ao lado do executável principal;
/// `resources` (o `server.mjs`) vai para `resource_dir()`. A assinatura é
/// mantida para `commands::backend`; `resolve_production_paths_from` é a
/// variante testável.
pub fn resolve_production_paths(resource_dir: &Path) -> Result<(PathBuf, PathBuf), SidecarError> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    resolve_production_paths_from(resource_dir, exe_dir.as_deref())
}

/// Procura `calmon-node`/`node` primeiro em `exe_dir` (externalBin) e depois
/// em `resource_dir`; o `server.mjs` é procurado apenas em `resource_dir`.
pub fn resolve_production_paths_from(
    resource_dir: &Path,
    exe_dir: Option<&Path>,
) -> Result<(PathBuf, PathBuf), SidecarError> {
    let mut tried_node = Vec::new();
    let mut node = None;
    for dir in exe_dir.into_iter().chain(std::iter::once(resource_dir)) {
        if let Some(found) = first_existing(dir, "calmon-node", &mut tried_node)
            .or_else(|| first_existing(dir, "node", &mut tried_node))
        {
            node = Some(found);
            break;
        }
    }
    let node = node.ok_or_else(|| SidecarError::NodeNotFound {
        resource_dir: resource_dir.to_path_buf(),
        tried: tried_node.clone(),
    })?;

    let script_candidates = [
        PathBuf::from("server.mjs"),
        PathBuf::from("dist-server").join("server.mjs"),
    ];
    let mut tried_scripts = Vec::new();
    for relative in script_candidates {
        tried_scripts.push(relative.display().to_string());
        let candidate = resource_dir.join(&relative);
        if candidate.is_file() {
            return Ok((
                simplify_windows_path(node),
                simplify_windows_path(candidate),
            ));
        }
    }
    Err(SidecarError::ScriptNotFound {
        resource_dir: resource_dir.to_path_buf(),
        tried: tried_scripts,
    })
}

/// Localiza o externalBin do Axum ao lado do Node (primeiro) ou do bundle do
/// servidor. Só é chamado no modo frontdoor: sem o binário, a topologia 4b não
/// pode ser montada e o erro é explícito (nunca cai silenciosamente para Node).
pub fn resolve_axum_binary_from(
    node_binary: &Path,
    server_script: &Path,
) -> Result<PathBuf, SidecarError> {
    let mut tried = Vec::new();
    for dir in node_binary
        .parent()
        .into_iter()
        .chain(server_script.parent())
    {
        if let Some(found) = first_existing(dir, AXUM_BINARY_NAME, &mut tried) {
            return Ok(simplify_windows_path(found));
        }
    }
    Err(SidecarError::AxumNotFound { tried })
}

/// Resolve o binário Axum para o modo nativo, sem exigir Node ou server.mjs.
pub fn resolve_native_axum_binary_from(
    resource_dir: &Path,
    exe_dir: Option<&Path>,
) -> Result<PathBuf, SidecarError> {
    let mut tried = Vec::new();
    for dir in exe_dir.into_iter().chain(std::iter::once(resource_dir)) {
        if let Some(found) = first_existing(dir, AXUM_BINARY_NAME, &mut tried) {
            return Ok(simplify_windows_path(found));
        }
    }
    Err(SidecarError::AxumNotFound { tried })
}

pub fn resolve_native_axum_binary(resource_dir: &Path) -> Result<PathBuf, SidecarError> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    resolve_native_axum_binary_from(resource_dir, exe_dir.as_deref())
}

/// Log do Axum ao lado do log do Node (`sidecar.log` → `axum.log`).
pub fn axum_log_path(node_log: &Path) -> PathBuf {
    node_log.with_file_name(AXUM_LOG_FILE_NAME)
}

/// Remove o prefixo verbatim do Win32 (`\\?\C:\...`) quando o restante é um
/// caminho de drive comum: o Node compara caminhos e não reconhece o prefixo.
fn simplify_windows_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            let bytes = rest.as_bytes();
            if bytes.len() >= 2 && bytes[1] == b':' {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

#[cfg(all(test, windows))]
mod path_tests {
    use super::*;

    #[test]
    fn strips_verbatim_drive_prefix_only() {
        assert_eq!(
            simplify_windows_path(PathBuf::from(r"\\?\C:\a\b")),
            PathBuf::from(r"C:\a\b")
        );
        assert_eq!(
            simplify_windows_path(PathBuf::from(r"\\?\UNC\srv\share")),
            PathBuf::from(r"\\?\UNC\srv\share")
        );
        assert_eq!(
            simplify_windows_path(PathBuf::from(r"C:\plain")),
            PathBuf::from(r"C:\plain")
        );
    }
}

fn candidate_names(base: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{base}.exe"), base.to_string()]
    } else {
        vec![base.to_string()]
    }
}

fn first_existing(dir: &Path, base: &str, tried: &mut Vec<String>) -> Option<PathBuf> {
    for name in candidate_names(base) {
        tried.push(name.clone());
        let candidate = dir.join(&name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub struct SidecarOptions {
    pub node_binary: PathBuf,
    pub server_script: PathBuf,
    pub env: SidecarEnv,
    pub log_path: PathBuf,
}

/// Opções para iniciar somente o backend Rust no desktop.
pub struct NativeBackendOptions {
    pub axum_binary: PathBuf,
    pub port: u16,
    pub data_dir: PathBuf,
    pub resource_dir: PathBuf,
    pub jwt_secret: String,
    pub keyvault_master_key: String,
    pub log_path: PathBuf,
}

/// Alvo de encerramento: permite testar a ordem Node → Axum com fakes.
trait ShutdownTarget {
    fn shutdown_blocking(&mut self, grace: Duration);
}

/// Encerra os alvos na ordem recebida (cada um com espera e hard-stop).
fn shutdown_in_order(targets: &mut [&mut dyn ShutdownTarget], grace: Duration) {
    for target in targets.iter_mut() {
        target.shutdown_blocking(grace);
    }
}

/// Escopo de processos descendentes iniciado pelo backend.
struct ProcessTreeGuard {
    #[cfg(unix)] process_group: i32,
    #[cfg(windows)] job: usize,
    #[cfg(not(any(unix, windows)))] _direct_child_only: (),
}
impl ProcessTreeGuard {
    fn attach(child: &Child) -> Result<Self, String> {
        #[cfg(unix)] {
            let pid = child.id().ok_or_else(|| "PID do backend indisponível para process group".to_owned())?;
            let process_group = i32::try_from(pid).map_err(|_| "PID inválido para process group".to_owned())?;
            Ok(Self { process_group })
        }
        #[cfg(windows)] {
            use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
            use windows_sys::Win32::System::JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                SetInformationJobObject, TerminateJobObject,
            };
            use windows_sys::Win32::System::Threading::{
                DuplicateHandle, GetCurrentProcess, OpenProcess, WaitForSingleObject,
                DUPLICATE_SAME_ACCESS, INFINITE, PROCESS_SET_QUOTA, PROCESS_TERMINATE, SYNCHRONIZE,
            };

            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if job.is_null() {
                return Err(format!("CreateJobObjectW falhou ({})", unsafe { GetLastError() }));
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const _).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                let error = unsafe { GetLastError() };
                unsafe { CloseHandle(job) };
                return Err(format!("SetInformationJobObject falhou ({error})"));
            }
            let pid = match child.id() {
                Some(pid) => pid,
                None => {
                    unsafe { TerminateJobObject(job, 1); CloseHandle(job); }
                    return Err("PID do backend indisponível para Job Object".to_owned());
                }
            };
            let process = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE | SYNCHRONIZE, 0, pid) };
            if process.is_null() {
                let error = unsafe { GetLastError() };
                unsafe { CloseHandle(job) };
                return Err(format!("OpenProcess falhou ({error})"));
            }
            if unsafe { AssignProcessToJobObject(job, process) } == 0 {
                let error = unsafe { GetLastError() };
                unsafe { CloseHandle(process); CloseHandle(job); }
                return Err(format!("AssignProcessToJobObject falhou ({error})"));
            }

            // Se o líder morrer por crash, encerra também Worker/descendentes.
            // Handles duplicados permitem ao monitor observar o líder sem
            // disputar o handle Child usado pelo shutdown síncrono.
            let current = unsafe { GetCurrentProcess() };
            let mut monitor_process: HANDLE = std::ptr::null_mut();
            let mut monitor_job: HANDLE = std::ptr::null_mut();
            let duplicate_process = unsafe {
                DuplicateHandle(current, process, current, &mut monitor_process, 0, 0, DUPLICATE_SAME_ACCESS)
            };
            unsafe { CloseHandle(process); }
            let duplicate_job = duplicate_process != 0 && unsafe {
                DuplicateHandle(current, job, current, &mut monitor_job, 0, 0, DUPLICATE_SAME_ACCESS)
            } != 0;
            if !duplicate_job {
                let error = unsafe { GetLastError() };
                if !monitor_process.is_null() { unsafe { CloseHandle(monitor_process) }; }
                if !monitor_job.is_null() { unsafe { CloseHandle(monitor_job) }; }
                unsafe { TerminateJobObject(job, 1); CloseHandle(job); }
                return Err(format!("não foi possível criar monitor do Job Object ({error})"));
            }
            let monitor_process_thread = monitor_process as usize;
            let monitor_job_thread = monitor_job as usize;
            if let Err(error) = std::thread::Builder::new()
                .name("calmon-process-tree-monitor".to_owned())
                .spawn(move || unsafe {
                    let monitor_process = monitor_process_thread as HANDLE;
                    let monitor_job = monitor_job_thread as HANDLE;
                    let _ = WaitForSingleObject(monitor_process, INFINITE);
                    let _ = TerminateJobObject(monitor_job, 1);
                    let _ = CloseHandle(monitor_process);
                    let _ = CloseHandle(monitor_job);
                })
            {
                unsafe { CloseHandle(monitor_process); CloseHandle(monitor_job); TerminateJobObject(job, 1); CloseHandle(job); }
                return Err(format!("não foi possível iniciar monitor do Job Object: {error}"));
            }
            Ok(Self { job: job as usize })
        }
        #[cfg(not(any(unix, windows)))] { let _ = child; Ok(Self { _direct_child_only: () }) }
    }
    fn terminate(&self) {
        #[cfg(unix)] unsafe { let _ = libc::kill(-self.process_group, libc::SIGTERM); }
        #[cfg(windows)] unsafe { let _ = windows_sys::Win32::System::JobObjects::TerminateJobObject(self.job as windows_sys::Win32::Foundation::HANDLE, 1); }
    }
    fn force_kill(&self) {
        #[cfg(unix)] unsafe { let _ = libc::kill(-self.process_group, libc::SIGKILL); }
        #[cfg(windows)] unsafe { let _ = windows_sys::Win32::System::JobObjects::TerminateJobObject(self.job as windows_sys::Win32::Foundation::HANDLE, 1); }
    }
}
#[cfg(windows)] impl Drop for ProcessTreeGuard {
    fn drop(&mut self) { unsafe { let _ = windows_sys::Win32::System::JobObjects::TerminateJobObject(self.job, 1); let _ = windows_sys::Win32::Foundation::CloseHandle(self.job); } }
}

struct ManagedChild {
    name: &'static str,
    child: Child,
    process_tree: ProcessTreeGuard,
    log_path: PathBuf,
}
impl ShutdownTarget for ManagedChild {
    fn shutdown_blocking(&mut self, grace: Duration) {
        let pid = self.child.id();
        log::info!("Encerrando {} e seus descendentes (pid {pid:?}); log em {}.", self.name, self.log_path.display());
        self.process_tree.terminate();
        let started = std::time::Instant::now();
        loop {
            match self.child.try_wait() {
                Ok(Some(status)) => { self.process_tree.force_kill(); log::info!("{} e seus descendentes encerrados ({status}).", self.name); return; }
                Ok(None) if started.elapsed() < grace => std::thread::sleep(Duration::from_millis(100)),
                _ => break,
            }
        }
        log::warn!("{} não encerrou em {grace:?}; forçando término do grupo.", self.name);
        self.process_tree.force_kill();
        let _ = self.child.start_kill();
        for _ in 0..20 { match self.child.try_wait() { Ok(Some(_)) => return, _ => std::thread::sleep(Duration::from_millis(100)) } }
        log::error!("{} pode continuar em execução após o encerramento forçado.", self.name);
    }
}
/// Backend local em execução: Node/Express e, no modo frontdoor, Axum.
///
/// O encerramento é sempre Node → Axum: o Axum é a porta pública e não deve
/// sobreviver sem o upstream. Cada líder tem contenção dos processos descendentes.
pub struct SidecarRuntime {
    node: Option<ManagedChild>,
    axum: Option<ManagedChild>,
    pub endpoint: String,
    pub log_path: PathBuf,
}

impl SidecarRuntime {
    /// Encerra os filhos de forma síncrona (usado no `RunEvent` de saída).
    pub fn shutdown_blocking(&mut self, grace: Duration) {
        let mut targets: Vec<&mut dyn ShutdownTarget> = Vec::new();
        if let Some(node) = self.node.as_mut() {
            targets.push(node);
        }
        if let Some(axum) = self.axum.as_mut() {
            targets.push(axum);
        }
        shutdown_in_order(&mut targets, grace);
        self.node = None;
        self.axum = None;
    }
}

/// Prepara o log: cria diretório, rotaciona se passar de 5 MB e faz append.
pub fn prepare_log_file(path: &Path) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::metadata(path)
        .map(|meta| meta.len() >= MAX_LOG_BYTES)
        .unwrap_or(false)
    {
        let rotated = path.with_extension("log.old");
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(path, &rotated);
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    writeln!(
        file,
        "\n=== backend iniciado em unix {} ===",
        unix_timestamp()
    )?;
    Ok(())
}

fn unix_timestamp() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn spawn_log_pump<R>(reader: R, log_path: PathBuf, stream: &'static str)
where
    R: AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        let mut file = match tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .await
        {
            Ok(file) => Some(file),
            Err(err) => {
                log::warn!("Falha ao abrir o log do backend: {err}");
                None
            }
        };
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(file) = file.as_mut() {
                let sanitized = line.replace('\r', "");
                let _ = file
                    .write_all(format!("[{stream}] {sanitized}\n").as_bytes())
                    .await;
            }
        }
    });
}

/// Spawna um processo já resolvido (sem shell), com stdio capturado para o log
/// próprio e `kill_on_drop` para não deixar órfãos.
fn spawn_managed(
    binary: &Path,
    args: &[OsString],
    env_pairs: Vec<(String, String)>,
    log_path: PathBuf,
    name: &'static str,
) -> Result<ManagedChild, SidecarError> {
    prepare_log_file(&log_path).map_err(|err| SidecarError::Log(err.to_string()))?;

    let mut command = std::process::Command::new(binary);
    command.args(args);
    #[cfg(unix)] { use std::os::unix::process::CommandExt; command.process_group(0); }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        let expected_parent = std::process::id() as libc::pid_t;
        unsafe {
            command.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::getppid() != expected_parent {
                    libc::raise(libc::SIGTERM);
                }
                Ok(())
            });
        }
    }
    for (key, value) in env_pairs {
        command.env(key, value);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut command = Command::from(command);
    command.kill_on_drop(true);
    let mut child = command.spawn().map_err(|err| {
        SidecarError::Spawn(format!(
            "não foi possível executar {}: {err}",
            binary.display()
        ))
    })?;

    let process_tree = match ProcessTreeGuard::attach(&child) {
        Ok(guard) => guard,
        Err(error) => { let _ = child.kill(); return Err(SidecarError::Spawn(format!("não foi possível proteger os descendentes de {name}: {error}"))); }
    };
    if let Some(stdout) = child.stdout.take() {
        spawn_log_pump(stdout, log_path.clone(), "stdout");
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_log_pump(stderr, log_path.clone(), "stderr");
    }
    log::info!("{name} iniciado (pid {:?}).", child.id());
    Ok(ManagedChild {
        name,
        child,
        process_tree,
        log_path,
    })
}

/// Inicia somente o backend Axum. Este caminho é opt-in e ativa
/// os 21 escritores Rust reconhecidos. O modo legado/frontdoor permanece sem escritores Rust.
pub async fn start_native_backend(
    options: NativeBackendOptions,
) -> Result<SidecarRuntime, SidecarError> {
    let endpoint = format!("http://127.0.0.1:{}", options.port);
    let data_dir = options.data_dir.to_string_lossy().into_owned();
    let worker_data_dir = options
        .data_dir
        .join(".calmon-brain")
        .join("python-worker")
        .to_string_lossy()
        .into_owned();
    let worker_root = options
        .resource_dir
        .join("services")
        .join("python-worker")
        .to_string_lossy()
        .into_owned();

    let mut env_pairs = vec![
        (AXUM_PORT_ENV.to_owned(), options.port.to_string()),
        ("CALMON_AXUM_FRONTDOOR".to_owned(), "0".to_owned()),
        ("CALMON_AXUM_STANDALONE".to_owned(), "1".to_owned()),
        ("CALMON_RUST_WS".to_owned(), "1".to_owned()),
        ("CALMON_RUST_WRITES".to_owned(), "skills,notebooks,workflows,workspace,knowledge,packs,maestro,remote-control,studios,studio-extensions,agents,chat,security,auth,voice,assistant,brain,integrations,models,brand-kits,presentations".to_owned()),
        ("CALMON_SQLITE_AUTO_MIGRATE".to_owned(), "1".to_owned()),
        ("SQLITE_DATA_DIR".to_owned(), data_dir.clone()),
        ("CALMON_APP_ROOT".to_owned(), data_dir),
        ("CALMON_AGENT_BLUEPRINTS_DIR".to_owned(), options.resource_dir.join("agent-blueprints").to_string_lossy().into_owned()),
        ("PYTHON_WORKER_DATA_DIR".to_owned(), worker_data_dir),
        ("CALMON_PYTHON_WORKER_ROOT".to_owned(), worker_root),
        ("JWT_SECRET".to_owned(), options.jwt_secret),
        ("KEYVAULT_MASTER_KEY".to_owned(), options.keyvault_master_key),
    ];

    env_pairs.extend(python_runtime_env_pairs(&options.resource_dir));

    let child = spawn_managed(
        &options.axum_binary,
        &[],
        env_pairs,
        options.log_path.clone(),
        "Rust/Axum",
    )?;
    let mut runtime = SidecarRuntime {
        node: None,
        axum: Some(child),
        endpoint: endpoint.clone(),
        log_path: options.log_path.clone(),
    };

    match wait_for_readiness(&endpoint, READY_TIMEOUT_TOTAL).await {
        Ok(()) => {
            log::info!("Backend Rust nativo pronto em {endpoint}.");
            Ok(runtime)
        }
        Err(err) => {
            runtime.shutdown_blocking(SHUTDOWN_GRACE);
            Err(SidecarError::Readiness(format!(
                "backend Rust nativo não respondeu em {endpoint}: {err}"
            )))
        }
    }
}

/// Inicia o backend e aguarda readiness na porta pública.
///
/// Flag desligada: um processo Node na porta pública. Flag ligada: Node na
/// porta interna e Axum na pública; o probe `GET /readyz` na pública atravessa
/// o Axum até o Express, provando a topologia inteira.
pub async fn start_sidecar(options: SidecarOptions) -> Result<SidecarRuntime, SidecarError> {
    let frontdoor = frontdoor_requested();
    let express_internal_port = if frontdoor {
        Some(
            pick_distinct_port(options.env.port, find_free_port)
                .map_err(|err| SidecarError::Ports(err.to_string()))?,
        )
    } else {
        None
    };

    let endpoint = options.env.endpoint();
    let mut runtime = SidecarRuntime {
        node: None,
        axum: None,
        endpoint: endpoint.clone(),
        log_path: options.log_path.clone(),
    };

    let mut node_pairs = match express_internal_port {
        Some(internal) => options.env.to_pairs_frontdoor(internal),
        None => options.env.to_pairs(),
    };
    // ADR-007: em produção o runtime Python empacotado fica em
    // `resource_dir()/python` (o `server.mjs` mora na raiz de resources).
    // Só injetamos `CALMON_PYTHON_HOME` quando o usuário não definiu
    // `CALMON_PYTHON_HOME`/`PYTHON_BIN`: o env do usuário continua na frente.
    let bundled_python = options.server_script.parent().and_then(bundled_python_home);
    let python_runtime = resolve(
        std::env::var(PYTHON_HOME_ENV).ok().as_deref(),
        std::env::var(PYTHON_BIN_ENV).ok().as_deref(),
        bundled_python.as_deref(),
    );
    if python_runtime.is_bundled() {
        log::info!(
            "Runtime Python empacotado: {PYTHON_HOME_ENV}={}",
            bundled_python.as_deref().unwrap_or(Path::new("")).display()
        );
    }
    node_pairs.extend(python_runtime.env_pairs());
    let node_args = vec![options.server_script.clone().into_os_string()];
    let node = spawn_managed(
        &options.node_binary,
        &node_args,
        node_pairs,
        options.log_path.clone(),
        "Node/Express",
    )?;
    runtime.node = Some(node);

    if let Some(internal) = express_internal_port {
        // O Axum abre o SQLite read-only UMA vez no boot: esperar o Express
        // interno ficar pronto garante que o Node já criou/migrou o banco antes
        // (senão o Axum ficaria sem storage até reiniciar).
        let internal_endpoint = format!("http://127.0.0.1:{internal}");
        if let Err(err) = wait_for_readiness(&internal_endpoint, READY_TIMEOUT_TOTAL).await {
            log::error!("Express interno não ficou pronto em {internal_endpoint}: {err}");
            runtime.shutdown_blocking(SHUTDOWN_GRACE);
            return Err(SidecarError::Readiness(format!(
                "Express interno não respondeu em {internal_endpoint}: {err}"
            )));
        }

        let axum_binary =
            match resolve_axum_binary_from(&options.node_binary, &options.server_script) {
                Ok(binary) => binary,
                Err(err) => {
                    runtime.shutdown_blocking(SHUTDOWN_GRACE);
                    return Err(err);
                }
            };
        let rust_writes = std::env::var("CALMON_RUST_WRITES").ok();
        let resource_dir = options.server_script.parent().ok_or_else(|| {
            SidecarError::Spawn("diretório de recursos do backend indisponível".to_owned())
        })?;
        let mut axum_env = options.env.axum_pairs(internal, rust_writes.as_deref());
        axum_env.push((
            "CALMON_PYTHON_WORKER_ROOT".to_owned(),
            resource_dir
                .join("services")
                .join("python-worker")
                .to_string_lossy()
                .into_owned(),
        ));
        // O frontdoor Rust também é dono do Python Worker.
        axum_env.extend(python_runtime_env_pairs(resource_dir));
        let axum = match spawn_managed(
            &axum_binary,
            &[],
            axum_env,
            axum_log_path(&options.log_path),
            "Axum/calmon-api",
        ) {
            Ok(axum) => axum,
            Err(err) => {
                runtime.shutdown_blocking(SHUTDOWN_GRACE);
                return Err(err);
            }
        };
        runtime.axum = Some(axum);
        log::info!(
            "Frontdoor ligado: Axum na porta pública {endpoint} e Express interno em 127.0.0.1:{internal}."
        );
    }

    match wait_for_readiness(&runtime.endpoint, READY_TIMEOUT_TOTAL).await {
        Ok(()) => {
            log::info!("Backend pronto em {endpoint}.");
            if runtime.axum.is_some() {
                log::info!(
                    "Logs do backend: Node em {}; Axum em {}.",
                    runtime.log_path.display(),
                    axum_log_path(&runtime.log_path).display()
                );
            }
            Ok(runtime)
        }
        Err(err) => {
            log::error!("Backend não ficou pronto em {endpoint}: {err}");
            runtime.shutdown_blocking(SHUTDOWN_GRACE);
            Err(SidecarError::Readiness(format!(
                "backend não respondeu em {endpoint}: {err}"
            )))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let unique = format!(
            "calmon-sidecar-{label}-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn find<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        pairs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    fn test_env() -> SidecarEnv {
        SidecarEnv::new(
            43210,
            PathBuf::from("C:/data/brain"),
            "a".repeat(64),
            "b".repeat(64),
        )
    }

    #[derive(Default)]
    struct MemorySecretStore {
        value: Mutex<Option<String>>,
    }

    impl RuntimeSecretStore for MemorySecretStore {
        fn read(&self) -> Result<Option<String>, SidecarError> {
            Ok(self.value.lock().unwrap().clone())
        }

        fn write(&self, value: &str) -> Result<(), SidecarError> {
            *self.value.lock().unwrap() = Some(value.to_owned());
            Ok(())
        }
    }

    #[test]
    fn runtime_secrets_are_created_once_and_reused_from_store() {
        let dir = temp_dir("secrets-reuse");
        let store = MemorySecretStore::default();
        let first = load_or_create_secrets_with(&dir, &store).unwrap();
        let second = load_or_create_secrets_with(&dir, &store).unwrap();
        assert_eq!(first, second);
        assert!(!dir.join(LEGACY_SECRETS_FILE_NAME).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_runtime_secrets_are_migrated_and_removed_after_verification() {
        let dir = temp_dir("secrets-migration");
        let path = dir.join(LEGACY_SECRETS_FILE_NAME);
        let legacy = RuntimeSecrets {
            jwt_secret: "j".repeat(64),
            keyvault_master_key: "k".repeat(64),
        };
        fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        let store = MemorySecretStore::default();

        let migrated = load_or_create_secrets_with(&dir, &store).unwrap();
        assert_eq!(migrated, legacy);
        assert!(!path.exists());
        let stored = store.read().unwrap().unwrap();
        assert_eq!(parse_runtime_secrets(&stored, "teste").unwrap(), legacy);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn malformed_legacy_runtime_secrets_are_preserved_and_rejected() {
        let dir = temp_dir("secrets-corrupt");
        let path = dir.join(LEGACY_SECRETS_FILE_NAME);
        let original = b"{not-json";
        fs::write(&path, original).unwrap();
        let store = MemorySecretStore::default();

        assert!(load_or_create_secrets_with(&dir, &store).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(store.read().unwrap().is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn mismatched_legacy_and_os_secrets_fail_without_deleting_either() {
        let dir = temp_dir("secrets-mismatch");
        let path = dir.join(LEGACY_SECRETS_FILE_NAME);
        let legacy = RuntimeSecrets {
            jwt_secret: "j".repeat(64),
            keyvault_master_key: "k".repeat(64),
        };
        fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        let store = MemorySecretStore::default();
        let conflicting = RuntimeSecrets {
            jwt_secret: "x".repeat(64),
            keyvault_master_key: "y".repeat(64),
        };
        *store.value.lock().unwrap() = Some(serde_json::to_string(&conflicting).unwrap());

        assert!(load_or_create_secrets_with(&dir, &store).is_err());
        assert!(path.exists());
        assert_eq!(
            parse_runtime_secrets(&store.read().unwrap().unwrap(), "teste").unwrap(),
            conflicting
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn env_pairs_are_loopback_and_debug_redacts_secrets() {
        let env = test_env();
        let pairs = env.to_pairs();
        assert_eq!(find(&pairs, "HOST"), Some("127.0.0.1"));
        assert_eq!(find(&pairs, "PORT"), Some("43210"));
        assert_eq!(find(&pairs, "SQLITE_DATA_DIR"), Some("C:/data/brain"));
        assert_eq!(find(&pairs, "JWT_SECRET").map(str::len), Some(64));
        assert_eq!(find(&pairs, "KEYVAULT_MASTER_KEY").map(str::len), Some(64));
        assert_eq!(find(&pairs, FRONTDOOR_ENV), None);
        assert_eq!(find(&pairs, EXPRESS_INTERNAL_PORT_ENV), None);
        assert_eq!(env.endpoint(), "http://127.0.0.1:43210");

        let debug = format!("{env:?}");
        assert!(!debug.contains(&env.jwt_secret));
        assert!(!debug.contains(&env.keyvault_master_key));
        assert!(debug.contains("<redacted>"));
    }

    #[test]
    fn frontdoor_flag_is_exactly_one() {
        assert!(flag_enabled(Some("1")));
        assert!(flag_enabled(Some(" 1 ")));
        for raw in [None, Some(""), Some("0"), Some("true"), Some("2")] {
            assert!(!flag_enabled(raw), "flag inesperada: {raw:?}");
        }
    }

    #[test]
    fn frontdoor_node_env_pins_both_ports_and_disables_axum_proxy() {
        let env = test_env();
        let pairs = env.to_pairs_frontdoor(43211);
        assert_eq!(find(&pairs, "HOST"), Some("127.0.0.1"));
        // PORT continua a porta pública (origem, beacon); o listen é a interna.
        assert_eq!(find(&pairs, "PORT"), Some("43210"));
        assert_eq!(find(&pairs, FRONTDOOR_ENV), Some("1"));
        assert_eq!(find(&pairs, EXPRESS_INTERNAL_PORT_ENV), Some("43211"));
        assert_eq!(find(&pairs, AXUM_PORT_ENV), Some("43210"));
        assert_eq!(find(&pairs, "CALMON_USE_AXUM"), Some("0"));
        assert_eq!(find(&pairs, "CALMON_RUST_WRITES"), Some(""));
        // O fallback de IA/WS/escritas fica com o Express; o launcher não força
        // o runtime nativo do Axum no modo padrão.
        assert_eq!(find(&pairs, "CALMON_RUST_WS"), None);
        assert_eq!(find(&pairs, "CALMON_RUST_ASSISTANT_LOOP"), None);
        assert_eq!(find(&pairs, "JWT_SECRET").map(str::len), Some(64));

        // Nenhuma chave duplicada (env do processo é um mapa).
        let mut keys: Vec<&str> = pairs.iter().map(|(key, _)| key.as_str()).collect();
        keys.sort_unstable();
        let before = keys.len();
        keys.dedup();
        assert_eq!(keys.len(), before);
    }

    #[test]
    fn axum_env_has_frontdoor_ports_and_no_secrets() {
        let env = test_env();
        let pairs = env.axum_pairs(43211, Some("skills, notebooks"));
        assert_eq!(find(&pairs, FRONTDOOR_ENV), Some("1"));
        assert_eq!(find(&pairs, AXUM_PORT_ENV), Some("43210"));
        assert_eq!(find(&pairs, EXPRESS_INTERNAL_PORT_ENV), Some("43211"));
        assert_eq!(
            find(&pairs, EXPRESS_INTERNAL_URL_ENV),
            Some("http://127.0.0.1:43211")
        );
        assert_eq!(find(&pairs, "SQLITE_DATA_DIR"), Some("C:/data/brain"));
        assert_eq!(find(&pairs, "NODE_ENV"), Some("production"));
        assert_eq!(
            find(&pairs, "CALMON_RUST_WRITES"),
            Some("skills, notebooks")
        );
        // Segredos do Node nunca chegam ao Axum.
        assert_eq!(find(&pairs, "JWT_SECRET"), None);
        assert_eq!(find(&pairs, "KEYVAULT_MASTER_KEY"), None);
        assert_eq!(find(&pairs, "PORT"), None);
        assert_eq!(find(&pairs, "CALMON_RUST_WS"), None);
        assert_eq!(find(&pairs, "CALMON_RUST_ASSISTANT_LOOP"), None);

        let without_writes = env.axum_pairs(43211, None);
        assert_eq!(find(&without_writes, "CALMON_RUST_WRITES"), Some(""));
    }

    #[test]
    fn axum_log_is_a_sibling_of_the_node_log() {
        let log = PathBuf::from("C:/data/logs/sidecar.log");
        assert_eq!(axum_log_path(&log), PathBuf::from("C:/data/logs/axum.log"));
    }

    #[test]
    fn normalizes_dev_endpoint() {
        assert_eq!(normalize_endpoint(None), DEV_DEFAULT_URL);
        assert_eq!(
            normalize_endpoint(Some(" http://127.0.0.1:4123/ ")),
            "http://127.0.0.1:4123"
        );
        assert_eq!(normalize_endpoint(Some("")), DEV_DEFAULT_URL);
    }

    #[test]
    fn resolves_node_from_external_bin_and_server_from_resources() {
        let exe_dir = temp_dir("exe");
        let resources = temp_dir("resources");
        let node_name = if cfg!(windows) {
            "calmon-node.exe"
        } else {
            "calmon-node"
        };
        fs::write(exe_dir.join(node_name), b"fake").unwrap();
        fs::write(resources.join("server.mjs"), b"// fake").unwrap();

        let (node, script) = resolve_production_paths_from(&resources, Some(&exe_dir)).unwrap();
        assert!(node.ends_with(node_name));
        assert_eq!(script, resources.join("server.mjs"));

        fs::remove_dir_all(exe_dir).unwrap();
        fs::remove_dir_all(resources).unwrap();
    }

    #[test]
    fn falls_back_to_node_and_dist_server_in_resource_dir() {
        let dir = temp_dir("fallback");
        let node_name = if cfg!(windows) {
            "calmon-node.exe"
        } else {
            "calmon-node"
        };
        fs::write(dir.join(node_name), b"fake").unwrap();
        fs::create_dir_all(dir.join("dist-server")).unwrap();
        fs::write(dir.join("dist-server").join("server.mjs"), b"// fake").unwrap();

        let (node, script) = resolve_production_paths_from(&dir, None).unwrap();
        assert!(node.ends_with(node_name));
        assert!(script.ends_with(Path::new("dist-server").join("server.mjs")));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reports_missing_node_without_panicking() {
        let dir = temp_dir("missing");
        let error = resolve_production_paths_from(&dir, Some(&dir)).unwrap_err();
        assert!(matches!(error, SidecarError::NodeNotFound { .. }));
        assert!(error.to_string().contains("calmon-node"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn resolves_axum_beside_node_and_reports_when_missing() {
        let exe_dir = temp_dir("axum-exe");
        let resources = temp_dir("axum-resources");
        let node_name = if cfg!(windows) {
            "calmon-node.exe"
        } else {
            "calmon-node"
        };
        let axum_name = if cfg!(windows) {
            "calmon-api.exe"
        } else {
            "calmon-api"
        };
        let node = exe_dir.join(node_name);
        let script = resources.join("server.mjs");
        fs::write(&node, b"fake").unwrap();
        fs::write(&script, b"// fake").unwrap();

        let error = resolve_axum_binary_from(&node, &script).unwrap_err();
        assert!(matches!(error, SidecarError::AxumNotFound { .. }));
        assert!(error.to_string().contains("calmon-api"));

        fs::write(exe_dir.join(axum_name), b"fake axum").unwrap();
        let found = resolve_axum_binary_from(&node, &script).unwrap();
        assert!(found.ends_with(axum_name));

        fs::remove_dir_all(exe_dir).unwrap();
        fs::remove_dir_all(resources).unwrap();
    }

    #[test]
    fn creates_and_reuses_runtime_secrets() {
        let dir = temp_dir("secrets");
        let first = load_or_create_secrets(&dir).unwrap();
        let second = load_or_create_secrets(&dir).unwrap();

        assert_eq!(first.jwt_secret, second.jwt_secret);
        assert_eq!(first.keyvault_master_key, second.keyvault_master_key);
        assert_eq!(first.jwt_secret.len(), 64);
        assert_ne!(first.jwt_secret, first.keyvault_master_key);

        let raw = fs::read_to_string(dir.join(LEGACY_SECRETS_FILE_NAME)).unwrap();
        assert!(raw.contains("jwtSecret"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[derive(Default)]
    struct FakeTarget {
        name: &'static str,
        log: Arc<Mutex<Vec<&'static str>>>,
    }

    impl ShutdownTarget for FakeTarget {
        fn shutdown_blocking(&mut self, _grace: Duration) {
            self.log.lock().unwrap().push(self.name);
        }
    }

    #[test]
    fn shutdown_runs_node_before_axum() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let mut node = FakeTarget {
            name: "node",
            log: log.clone(),
        };
        let mut axum = FakeTarget {
            name: "axum",
            log: log.clone(),
        };
        shutdown_in_order(&mut [&mut node, &mut axum], Duration::from_millis(1));
        assert_eq!(*log.lock().unwrap(), vec!["node", "axum"]);
    }

    #[test]
    fn shutdown_keeps_going_when_node_is_absent() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let mut axum = FakeTarget {
            name: "axum",
            log: log.clone(),
        };
        shutdown_in_order(&mut [&mut axum], Duration::from_millis(1));
        assert_eq!(*log.lock().unwrap(), vec!["axum"]);
    }
}
