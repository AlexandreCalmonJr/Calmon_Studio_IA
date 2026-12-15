//! Ciclo de vida do sidecar Node: ambiente, segredos, logs e encerramento.

use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

use crate::runtime::health::{wait_for_readiness, READY_TIMEOUT_TOTAL};

pub const DEV_DEFAULT_URL: &str = "http://127.0.0.1:3000";
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

const SECRETS_FILE_NAME: &str = "runtime-secrets.json";
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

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

/// Segredos de runtime gerados/persistidos no Rust. Nunca são logados.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct RuntimeSecrets {
    #[serde(rename = "jwtSecret")]
    pub jwt_secret: String,
    #[serde(rename = "keyvaultMasterKey")]
    pub keyvault_master_key: String,
}

/// Lê segredos existentes ou gera novos com CSPRNG do SO e grava com
/// permissão padrão do usuário em `app_data_dir/runtime-secrets.json`.
pub fn load_or_create_secrets(app_data_dir: &Path) -> Result<RuntimeSecrets, SidecarError> {
    let path = app_data_dir.join(SECRETS_FILE_NAME);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<RuntimeSecrets>(&raw) {
            if !parsed.jwt_secret.is_empty() && !parsed.keyvault_master_key.is_empty() {
                return Ok(parsed);
            }
        }
    }

    let secrets = RuntimeSecrets {
        jwt_secret: generate_secret()?,
        keyvault_master_key: generate_secret()?,
    };
    fs::create_dir_all(app_data_dir).map_err(|err| {
        SidecarError::Secrets(format!(
            "não foi possível criar {}: {err}",
            app_data_dir.display()
        ))
    })?;
    let serialized = serde_json::to_vec(&secrets)
        .map_err(|err| SidecarError::Secrets(format!("serialização falhou: {err}")))?;
    fs::write(&path, serialized).map_err(|err| {
        SidecarError::Secrets(format!("não foi possível gravar {}: {err}", path.display()))
    })?;
    Ok(secrets)
}

/// 32 bytes do CSPRNG do sistema em hexadecimal (64 caracteres).
pub fn generate_secret() -> Result<String, SidecarError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| SidecarError::Secrets(format!("CSPRNG do sistema indisponível: {err}")))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Ambiente passado ao processo Node.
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

    pub fn to_pairs(&self) -> Vec<(String, String)> {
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

/// Erros do sidecar com mensagens acionáveis e sem segredos.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarError {
    NodeNotFound {
        resource_dir: PathBuf,
        tried: Vec<String>,
    },
    ScriptNotFound {
        resource_dir: PathBuf,
        tried: Vec<String>,
    },
    Secrets(String),
    Log(String),
    Spawn(String),
    Readiness(String),
}

impl fmt::Display for SidecarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NodeNotFound { resource_dir, tried } => write!(
                f,
                "runtime Node não encontrado (procurei ao lado do executável e em {}: {}). Gere com `npm run desktop:tauri:prepare-sidecar` (`calmon-node` como externalBin).",
                resource_dir.display(),
                tried.join(", ")
            ),
            Self::ScriptNotFound { resource_dir, tried } => write!(
                f,
                "bundle do servidor Node não encontrado em {} (procurei: {}). Gere com `npm run build:server:standalone` e empacote como recurso.",
                resource_dir.display(),
                tried.join(", ")
            ),
            Self::Secrets(msg) => write!(f, "falha ao preparar segredos de runtime: {msg}"),
            Self::Log(msg) => write!(f, "falha ao preparar log do sidecar: {msg}"),
            Self::Spawn(msg) => write!(f, "falha ao iniciar o sidecar Node: {msg}"),
            Self::Readiness(msg) => write!(f, "sidecar Node não ficou pronto: {msg}"),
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
pub fn resolve_production_paths(
    resource_dir: &Path,
) -> Result<(PathBuf, PathBuf), SidecarError> {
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
            return Ok((simplify_windows_path(node), simplify_windows_path(candidate)));
        }
    }
    Err(SidecarError::ScriptNotFound {
        resource_dir: resource_dir.to_path_buf(),
        tried: tried_scripts,
    })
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

/// Processo Node em execução, com endpoint e caminho do log.
pub struct SidecarRuntime {
    child: Option<Child>,
    pub endpoint: String,
    pub log_path: PathBuf,
}

impl SidecarRuntime {
    /// Encerra o filho de forma síncrona (usado no `RunEvent` de saída):
    /// sinaliza término, espera até `grace` e força se necessário.
    pub fn shutdown_blocking(&mut self, grace: Duration) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        let pid = child.id();
        log::info!(
            "Encerrando sidecar Node (pid {pid:?}); log em {}.",
            self.log_path.display()
        );
        if let Err(err) = child.start_kill() {
            log::warn!("Falha ao sinalizar o sidecar Node: {err}");
        }
        let started = std::time::Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    log::info!("Sidecar Node encerrado ({status}).");
                    return;
                }
                Ok(None) if started.elapsed() < grace => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                _ => break,
            }
        }
        log::warn!("Sidecar Node não encerrou em {grace:?}; forçando término.");
        let _ = child.start_kill();
        for _ in 0..20 {
            match child.try_wait() {
                Ok(Some(_)) => return,
                _ => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        log::error!("Sidecar Node pode continuar em execução após o encerramento forçado.");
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
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "\n=== sidecar iniciado em unix {} ===", unix_timestamp())?;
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
                log::warn!("Falha ao abrir o log do sidecar: {err}");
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

/// Inicia o Node, captura stdout/stderr para o log e aguarda readiness.
pub async fn start_sidecar(options: SidecarOptions) -> Result<SidecarRuntime, SidecarError> {
    prepare_log_file(&options.log_path).map_err(|err| SidecarError::Log(err.to_string()))?;

    let mut command = std::process::Command::new(&options.node_binary);
    command.arg(&options.server_script);
    for (key, value) in options.env.to_pairs() {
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
            options.node_binary.display()
        ))
    })?;

    if let Some(stdout) = child.stdout.take() {
        spawn_log_pump(stdout, options.log_path.clone(), "stdout");
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_log_pump(stderr, options.log_path.clone(), "stderr");
    }

    let endpoint = options.env.endpoint();
    log::info!("Sidecar Node iniciado em {endpoint} (pid {:?}).", child.id());
    let mut runtime = SidecarRuntime {
        child: Some(child),
        endpoint: endpoint.clone(),
        log_path: options.log_path,
    };

    match wait_for_readiness(&endpoint, READY_TIMEOUT_TOTAL).await {
        Ok(()) => {
            log::info!("Backend pronto em {endpoint}.");
            Ok(runtime)
        }
        Err(err) => {
            log::error!("Sidecar Node não ficou pronto em {endpoint}: {err}");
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

    #[test]
    fn env_pairs_are_loopback_and_debug_redacts_secrets() {
        let env = SidecarEnv::new(
            43210,
            PathBuf::from("C:/data/brain"),
            "a".repeat(64),
            "b".repeat(64),
        );
        let pairs = env.to_pairs();
        let get = |key: &str| {
            pairs
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.as_str())
        };
        assert_eq!(get("HOST"), Some("127.0.0.1"));
        assert_eq!(get("PORT"), Some("43210"));
        assert_eq!(get("SQLITE_DATA_DIR"), Some("C:/data/brain"));
        assert_eq!(get("JWT_SECRET").map(str::len), Some(64));
        assert_eq!(get("KEYVAULT_MASTER_KEY").map(str::len), Some(64));
        assert_eq!(env.endpoint(), "http://127.0.0.1:43210");

        let debug = format!("{env:?}");
        assert!(!debug.contains(&env.jwt_secret));
        assert!(!debug.contains(&env.keyvault_master_key));
        assert!(debug.contains("<redacted>"));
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
    fn creates_and_reuses_runtime_secrets() {
        let dir = temp_dir("secrets");
        let first = load_or_create_secrets(&dir).unwrap();
        let second = load_or_create_secrets(&dir).unwrap();

        assert_eq!(first.jwt_secret, second.jwt_secret);
        assert_eq!(first.keyvault_master_key, second.keyvault_master_key);
        assert_eq!(first.jwt_secret.len(), 64);
        assert_ne!(first.jwt_secret, first.keyvault_master_key);

        let raw = fs::read_to_string(dir.join(SECRETS_FILE_NAME)).unwrap();
        assert!(raw.contains("jwtSecret"));
        fs::remove_dir_all(dir).unwrap();
    }
}
