//! Supervisão do processo do worker Python (`server/python_sidecar/`).
//!
//! Porte de `pythonSidecarSupervisor.ts`, `workerEndpoint.ts` e
//! `workerToken.ts`: sobe o servidor FastAPI/uvicorn (ou reutiliza um já
//! saudável na URL), guarda o estado observável do Node
//! (`state`/`url`/`pid`/`restarts`/`lastError` + `startedAt` interno), reinicia
//! com backoff quando o processo cai, e encerra no `stop`.
//!
//! Diferente do Node, **não há estado global**: o registro de módulo
//! (`registerSidecarStatusSource`/`registerSidecarSupervisor`) vira o campo
//! `AppState::python_supervisor`; o processo dono injeta uma instância com
//! [`AppState::with_python_supervisor`](crate::state::AppState::with_python_supervisor).
//!
//! # Configuração por ambiente (como o Node)
//!
//! | Variável | Efeito |
//! |---|---|
//! | `PYTHON_SIDECAR_URL` / `PYTHON_WORKER_URL` | URL do worker (a primeira vence; default `http://127.0.0.1:8001`). A porta alimenta o `--port` do uvicorn. |
//! | `INTERNAL_WORKER_TOKEN` | Token interno; vence o arquivo compartilhado. |
//! | `.calmon-brain/python-worker/.worker-token` | Token lido/gerado quando o ambiente não define um (mesmo arquivo do Node). |
//! | `CALMON_ENABLE_PYTHON_WORKER=0` | Desliga só o autostart (`autostart()`); `start()` manual continua. |
//! | `CALMON_PYTHON_BIN` / `PYTHON_BIN` | Executável do Python (default `python` no Windows, `python3` fora). |
//! | `CALMON_PYTHON_SIDECAR_MODULE` | Módulo ASGI do uvicorn (default resolvido do projeto). |
//! | `CALMON_PYTHON_SIDECAR_COMMAND` | Comando completo (programa + argumentos, separados por espaço) que vence tudo acima. |
//! | `CALMON_APP_ROOT` | Raiz do projeto (token/entrada do sidecar); default o diretório atual. |
//! | `CALMON_PYTHON_SIDECAR_MAX_RESTARTS` | Teto de reinícios antes de `degraded` (default 5). |
//! | `CALMON_PYTHON_SIDECAR_PROBE_TIMEOUT_MS` | Timeout do probe de saúde (default 700, piso 200). |
//!
//! O comando e o executor de processos são injetáveis
//! ([`PythonSupervisor::with_processes`]): os testes usam dublês e nenhum
//! processo real é iniciado neles.
//!
//! # Diferenças declaradas
//!
//! - A resolução completa do runtime Python do Node (`CALMON_PYTHON_HOME` →
//!   `PYTHON_BIN` → `.venv` → `PATH`) não é portada: aqui valem
//!   `CALMON_PYTHON_BIN`/`PYTHON_BIN` e o `PATH` do `Command`.
//! - A saúde é checada no readiness e periodicamente (5 s) durante a execução;
//!   a observação de saída do processo permanece mais frequente (25 ms).
//! - `Child::kill` do std não tem `SIGTERM`: o `stop` força o término e espera
//!   até 3 s pelo fim (o Node manda `SIGTERM` e escala para `SIGKILL`).
//! - O token não é publicado em `process.env` (só no ambiente do filho); o
//!   cliente HTTP o lê do ambiente/arquivo quando precisar.
//! - `startedAt` é estado interno exposto por [`PythonSupervisor::started_at`];
//!   o status do Node não tem esse campo.
//! - O caminho empacotado do Electron (`app.asar.unpacked`) não é tratado.
//! - stdout do filho é herdado; stderr é acumulado para as heurísticas de saída
//!   e registrado via `tracing`.

use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use calmon_services::python_worker::{
    call_worker_route, normalize_worker_url, read_worker_token, secure_worker_token_directory,
    secure_worker_token_file, validate_worker_token_directories, PythonWorkerConfig,
    DEFAULT_PYTHON_WORKER_URL,
};
use serde::{Deserialize, Serialize};

/// Escada de backoff entre reinícios (mesma do Node).
pub const RESTART_LADDER_MS: [u64; 4] = [1_000, 5_000, 15_000, 60_000];
/// URL default do worker.
pub const DEFAULT_SIDECAR_URL: &str = DEFAULT_PYTHON_WORKER_URL;
/// Teto default de reinícios antes de `degraded`.
pub const DEFAULT_MAX_RESTARTS: u32 = 5;
/// Timeout default do probe de saúde.
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_millis(700);
/// Piso do probe de saúde (mesmo do Node).
pub const MIN_PROBE_TIMEOUT: Duration = Duration::from_millis(200);
/// Espera pelo término no `stop` antes de desistir (o Node usa 3 s).
pub const STOP_TIMEOUT: Duration = Duration::from_secs(3);
/// Intervalo de observação do processo filho.
const MONITOR_INTERVAL: Duration = Duration::from_millis(25);
const HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(5);
const READINESS_TIMEOUT: Duration = Duration::from_secs(20);
const READINESS_POLL_INTERVAL: Duration = Duration::from_millis(250);
/// Teto do stderr guardado para as heurísticas de saída (mesmo 4000 do Node).
const STDERR_TAIL_BYTES: usize = 4_000;

// ------------------------------------------------------------------- estado

/// Estados do sidecar (união do `SidecarState` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SidecarState {
    /// Autostart desligado (`CALMON_ENABLE_PYTHON_WORKER=0`).
    Disabled,
    /// Já havia um sidecar saudável na URL; nada foi iniciado.
    External,
    /// Processo em subida (ou supervisor reiniciando).
    Starting,
    /// Processo iniciado pelo supervisor.
    Running,
    /// Reinícios esgotados; o Express mantém o probe contínuo.
    Degraded,
    /// Sem runtime/entrada ou dependências Python ausentes.
    Unavailable,
    /// Parado (inicial ou após `stop`).
    Stopped,
}

impl SidecarState {
    /// String observável no JSON do Node.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::External => "external",
            Self::Starting => "starting",
            Self::Running => "running",
            Self::Degraded => "degraded",
            Self::Unavailable => "unavailable",
            Self::Stopped => "stopped",
        }
    }
}

/// Status do sidecar no formato do Node (`SidecarStatus`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SidecarStatus {
    /// Um dos valores de [`SidecarState`].
    pub state: String,
    /// URL base do worker.
    pub url: String,
    /// PID do processo filho, quando existe.
    pub pid: Option<u32>,
    /// Reinícios desde a última subida saudável.
    pub restarts: u64,
    /// Último erro observado.
    #[serde(rename = "lastError")]
    pub last_error: Option<String>,
}

/// Resultado não bloqueante da observação de um processo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessExit {
    /// Ainda executando.
    Running,
    /// Terminou com o código informado (nulo quando morto sem código).
    Exited(Option<i32>),
}

/// Processo filho do servidor Python (abstração para os testes).
pub trait SidecarProcess: Send + Sync {
    /// PID do processo, quando conhecido.
    fn pid(&self) -> Option<u32>;
    /// Observa o término sem bloquear.
    fn try_wait(&self) -> ProcessExit;
    /// Encerra o processo (forçado no std; ver diferenças declaradas).
    fn kill(&self) -> Result<(), String>;
    /// Últimas linhas de stderr (heurística de porta ocupada/módulo ausente).
    fn stderr_tail(&self) -> String {
        String::new()
    }
}

/// Invocação entregue ao executor de processos.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnInvocation {
    /// Programa a executar.
    pub program: String,
    /// Argumentos (sem o programa).
    pub args: Vec<String>,
    /// Diretório de trabalho.
    pub cwd: PathBuf,
    /// Ambiente mínimo allowlisted; não transportar segredos do backend ao Worker.
    pub env: Vec<(String, String)>,
}

/// Fábrica de processos do sidecar (injetável).
pub trait ProcessSpawner: Send + Sync {
    /// Inicia o processo descrito por `invocation`.
    fn spawn(&self, invocation: &SpawnInvocation) -> Result<Box<dyn SidecarProcess>, String>;
}

/// Sonda de saúde do sidecar (injetável).
pub trait HealthProbe: Send + Sync {
    /// `GET {url}/health`; `true` quando responde 2xx.
    fn probe<'a>(
        &'a self,
        url: &'a str,
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>>;
}

// O Worker recebe somente variáveis de plataforma/recursos explicitamente
// permitidas. Segredos de sessão, Vault, OAuth e providers nunca são herdados.
const WORKER_ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "WINDIR",
    "PROGRAMDATA",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "LD_LIBRARY_PATH",
    "DYLD_LIBRARY_PATH",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE",
    "CURL_CA_BUNDLE",
    "XDG_RUNTIME_DIR",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
    "PYTHON_WORKER_DATA_DIR",
    "PYTHON_WORKER_PORT",
    "HF_HOME",
    "HUGGINGFACE_HUB_CACHE",
    "TRANSFORMERS_CACHE",
    "TORCH_HOME",
    "CUDA_VISIBLE_DEVICES",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "FFMPEG_BINARY",
    "ESPEAK_DATA_PATH",
];

fn worker_environment(
    source: impl IntoIterator<Item = (String, String)>,
    token: &str,
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = source
        .into_iter()
        .filter(|(key, _)| WORKER_ENV_ALLOWLIST.contains(&key.to_ascii_uppercase().as_str()))
        .collect();
    env.push(("PYTHONUNBUFFERED".to_owned(), "1".to_owned()));
    env.push(("INTERNAL_WORKER_TOKEN".to_owned(), token.to_owned()));
    env
}

// ---------------------------------------------------------- implementações

/// Executor real com `std::process::Command` (sem shell).
#[derive(Debug, Default, Clone, Copy)]
pub struct StdProcessSpawner;

/// Filho real: `Child` protegido por mutex + tail de stderr lido em thread.
struct StdSidecarProcess {
    child: Mutex<Child>,
    stderr_tail: Arc<Mutex<String>>,
}

impl SidecarProcess for StdSidecarProcess {
    fn pid(&self) -> Option<u32> {
        Some(lock(&self.child).id())
    }

    fn try_wait(&self) -> ProcessExit {
        match lock(&self.child).try_wait() {
            Ok(Some(status)) => ProcessExit::Exited(status.code()),
            Ok(None) => ProcessExit::Running,
            Err(_) => ProcessExit::Exited(None),
        }
    }

    fn kill(&self) -> Result<(), String> {
        lock(&self.child).kill().map_err(|error| error.to_string())
    }

    fn stderr_tail(&self) -> String {
        lock(&self.stderr_tail).clone()
    }
}

impl ProcessSpawner for StdProcessSpawner {
    fn spawn(&self, invocation: &SpawnInvocation) -> Result<Box<dyn SidecarProcess>, String> {
        let mut command = Command::new(&invocation.program);
        command
            .env_clear()
            .args(&invocation.args)
            .current_dir(&invocation.cwd)
            .stdin(Stdio::null())
            .stderr(Stdio::piped());
        for (key, value) in &invocation.env {
            command.env(key, value);
        }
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
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Sem janela de console para o filho (equivalente ao windowsHide).
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                format!("executable_not_found: Falha ao iniciar o servidor Python: {error}")
            } else {
                format!("Falha ao iniciar o servidor Python: {error}")
            }
        })?;

        let stderr_tail = Arc::new(Mutex::new(String::new()));
        if let Some(stderr) = child.stderr.take() {
            let tail = stderr_tail.clone();
            std::thread::spawn(move || {
                use std::io::BufRead;
                for line in std::io::BufReader::new(stderr).lines() {
                    let Ok(line) = line else { break };
                    if line.trim().is_empty() {
                        continue;
                    }
                    tracing::info!(target: "calmon::python_sidecar", "{line}");
                    let mut tail = lock(&tail);
                    tail.push_str(&line);
                    tail.push('\n');
                    trim_front_to_char_boundary(&mut tail, STDERR_TAIL_BYTES);
                }
            });
        }

        Ok(Box::new(StdSidecarProcess {
            child: Mutex::new(child),
            stderr_tail,
        }))
    }
}

/// Sonda real: HTTP `GET {url}/health` pelo cliente do worker.
#[derive(Debug, Default, Clone, Copy)]
pub struct HttpHealthProbe;

impl HealthProbe for HttpHealthProbe {
    fn probe<'a>(
        &'a self,
        url: &'a str,
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
        Box::pin(async move {
            let config = PythonWorkerConfig::new(url);
            let timeout_ms = u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX);
            call_worker_route(&config, "/health", "GET", None, Some(timeout_ms))
                .await
                .is_some()
        })
    }
}

// --------------------------------------------------------------- configuração

/// Configuração do supervisor (comando, URL, token e limites).
#[derive(Debug, Clone)]
pub struct PythonSupervisorConfig {
    /// Raiz do projeto (token compartilhado e entrada do sidecar).
    pub app_root: PathBuf,
    /// URL base normalizada do worker.
    pub url: String,
    /// Programa + argumentos do servidor Python (vazio = sidecar ausente).
    pub command: Vec<String>,
    /// Diretório de trabalho do processo.
    pub cwd: PathBuf,
    /// Token interno, quando já resolvido.
    pub token: Option<String>,
    /// Teto de reinícios antes de `degraded`.
    pub max_restarts: u32,
    /// Timeout do probe de saúde.
    pub probe_timeout: Duration,
    /// Escada de backoff entre reinícios.
    pub restart_ladder: Vec<Duration>,
    /// Autostart em [`PythonSupervisor::autostart`].
    pub autostart: bool,
}

impl PythonSupervisorConfig {
    /// Configuração mínima (URL default, sem comando) para injeção/testes.
    pub fn new(app_root: impl Into<PathBuf>) -> Self {
        let app_root = app_root.into();
        Self {
            url: DEFAULT_SIDECAR_URL.to_owned(),
            command: Vec::new(),
            cwd: app_root.clone(),
            token: None,
            max_restarts: DEFAULT_MAX_RESTARTS,
            probe_timeout: DEFAULT_PROBE_TIMEOUT,
            restart_ladder: default_restart_ladder(),
            autostart: true,
            app_root,
        }
    }

    /// Lê o ambiente como o Node (`CALMON_APP_ROOT` ou o diretório atual).
    pub fn from_env() -> Self {
        let app_root = env_non_empty("CALMON_APP_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
        Self::from_root(app_root)
    }

    /// Resolve URL, comando, token e autostart a partir de `app_root`.
    pub fn from_root(app_root: impl Into<PathBuf>) -> Self {
        let app_root = app_root.into();
        let url = resolve_sidecar_url();
        let (command, cwd) = resolve_sidecar_command(&app_root, &url);
        Self {
            token: read_worker_token(&app_root),
            url,
            command,
            cwd,
            max_restarts: env_non_empty("CALMON_PYTHON_SIDECAR_MAX_RESTARTS")
                .and_then(|value| value.parse().ok())
                .unwrap_or(DEFAULT_MAX_RESTARTS),
            probe_timeout: Duration::from_millis(
                env_non_empty("CALMON_PYTHON_SIDECAR_PROBE_TIMEOUT_MS")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(DEFAULT_PROBE_TIMEOUT.as_millis() as u64)
                    .max(MIN_PROBE_TIMEOUT.as_millis() as u64),
            ),
            restart_ladder: default_restart_ladder(),
            autostart: is_sidecar_autostart_enabled(),
            app_root,
        }
    }

    /// Define a URL do worker (normalizada).
    pub fn with_url(mut self, url: impl Into<String>) -> Self {
        self.url = normalize_worker_url(&url.into());
        self
    }

    /// Define o comando do servidor Python.
    pub fn with_command(mut self, command: Vec<String>) -> Self {
        self.command = command;
        self
    }

    /// Define o diretório de trabalho do processo.
    pub fn with_cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = cwd.into();
        self
    }

    /// Define o token interno (evita a criação do arquivo nos testes).
    pub fn with_token(mut self, token: Option<String>) -> Self {
        self.token = token;
        self
    }

    /// Define o teto de reinícios.
    pub fn with_max_restarts(mut self, max_restarts: u32) -> Self {
        self.max_restarts = max_restarts;
        self
    }

    /// Define o timeout do probe de saúde.
    pub fn with_probe_timeout(mut self, timeout: Duration) -> Self {
        self.probe_timeout = timeout;
        self
    }

    /// Define a escada de backoff (testes usam degraus curtos).
    pub fn with_restart_ladder(mut self, ladder: Vec<Duration>) -> Self {
        self.restart_ladder = ladder;
        self
    }

    /// Liga/desliga o autostart.
    pub fn with_autostart(mut self, autostart: bool) -> Self {
        self.autostart = autostart;
        self
    }

    /// Backoff do reinício `attempt` (satura no último degrau).
    pub fn restart_delay(&self, attempt: u32) -> Duration {
        if self.restart_ladder.is_empty() {
            return Duration::ZERO;
        }
        let index = (attempt as usize).min(self.restart_ladder.len() - 1);
        self.restart_ladder[index]
    }
}

/// Escada default em `Duration`.
pub fn default_restart_ladder() -> Vec<Duration> {
    RESTART_LADDER_MS
        .iter()
        .map(|millis| Duration::from_millis(*millis))
        .collect()
}

/// Backoff determinístico entre tentativas (função pura do Node).
pub fn next_restart_delay(attempt: u32) -> Duration {
    let index = (attempt as usize).min(RESTART_LADDER_MS.len() - 1);
    Duration::from_millis(RESTART_LADDER_MS[index])
}

/// `CALMON_ENABLE_PYTHON_WORKER=0` desliga só o autostart.
pub fn is_sidecar_autostart_enabled() -> bool {
    std::env::var("CALMON_ENABLE_PYTHON_WORKER")
        .map(|value| value != "0")
        .unwrap_or(true)
}

/// URL do worker: `PYTHON_SIDECAR_URL` vence `PYTHON_WORKER_URL`.
pub fn resolve_sidecar_url() -> String {
    let raw = env_non_empty("PYTHON_SIDECAR_URL")
        .or_else(|| env_non_empty("PYTHON_WORKER_URL"))
        .unwrap_or_else(|| DEFAULT_SIDECAR_URL.to_owned());
    normalize_worker_url(&raw)
}

/// Porta efetiva da URL (fallback do Node quando não há porta explícita).
pub fn parse_sidecar_port(url: &str, fallback: u16) -> u16 {
    let trimmed = url.trim();
    let authority = match trimmed.find("://") {
        Some(index) => &trimmed[index + 3..],
        None => trimmed,
    };
    let authority = authority.split(['/', '?', '#']).next().unwrap_or_default();
    let port_part = if let Some(rest) = authority.strip_prefix('[') {
        rest.split_once(']').map(|(_, after)| after).unwrap_or("")
    } else {
        authority
            .rsplit_once(':')
            .map(|(_, port)| port)
            .unwrap_or("")
    };
    match port_part.trim_start_matches(':').parse::<u16>() {
        Ok(port) if port > 0 => port,
        _ => fallback,
    }
}

/// Entrada ASGI do sidecar (módulo + cwd), quando o projeto tem uma.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidecarEntry {
    /// Módulo entregue ao uvicorn (`app.main:app` etc.).
    pub module: String,
    /// Diretório de trabalho do processo.
    pub cwd: PathBuf,
}

/// Prefere o worker completo (`services/python-worker`) ao sidecar leve.
pub fn resolve_sidecar_entry(app_root: &Path) -> Option<SidecarEntry> {
    let worker_dir = app_root.join("services").join("python-worker");
    if worker_dir.join("app").join("main.py").is_file() {
        return Some(SidecarEntry {
            module: "app.main:app".to_owned(),
            cwd: worker_dir,
        });
    }
    if app_root
        .join("server")
        .join("python_sidecar")
        .join("main.py")
        .is_file()
    {
        return Some(SidecarEntry {
            module: "server.python_sidecar.main:app".to_owned(),
            cwd: app_root.to_path_buf(),
        });
    }
    None
}

/// Comando do servidor Python e cwd, resolvidos do ambiente/projeto.
pub fn resolve_sidecar_command(app_root: &Path, url: &str) -> (Vec<String>, PathBuf) {
    if let Some(raw) = env_non_empty("CALMON_PYTHON_SIDECAR_COMMAND") {
        let parts: Vec<String> = raw.split_whitespace().map(str::to_owned).collect();
        if !parts.is_empty() {
            return (parts, app_root.to_path_buf());
        }
    }
    let worker_root = env_non_empty("CALMON_PYTHON_WORKER_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| app_root.to_path_buf());
    let Some(entry) = resolve_sidecar_entry(&worker_root) else {
        // Sem entrada nem comando explícito: `start` responde `unavailable`,
        // como o Node quando o sidecar não existe no projeto.
        return (Vec::new(), app_root.to_path_buf());
    };
    let venv_candidates: Vec<std::path::PathBuf> = if cfg!(windows) {
        vec![
            app_root.join(".venv").join("Scripts").join("python.exe"),
            app_root.join(".venv").join("python.exe"),
        ]
    } else {
        vec![
            app_root.join(".venv").join("bin").join("python3"),
            app_root.join(".venv").join("bin").join("python"),
        ]
    };
    let program = env_non_empty("CALMON_PYTHON_BIN")
        .or_else(|| env_non_empty("PYTHON_BIN"))
        .or_else(|| {
            // Mesmo fallback de desenvolvimento do supervisor Node e do
            // instalador (`npm run sidecar:install`): usa o `.venv` do app
            // quando existir, antes do Python do PATH.
            venv_candidates
                .into_iter()
                .find(|candidate| candidate.is_file())
                .map(|candidate| candidate.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| {
            if cfg!(windows) {
                "python".to_owned()
            } else {
                "python3".to_owned()
            }
        });
    let module = env_non_empty("CALMON_PYTHON_SIDECAR_MODULE").unwrap_or(entry.module);
    let port = parse_sidecar_port(url, 8001);
    let command = vec![
        program,
        "-m".to_owned(),
        "uvicorn".to_owned(),
        module,
        "--host".to_owned(),
        "127.0.0.1".to_owned(),
        "--port".to_owned(),
        port.to_string(),
    ];
    (command, entry.cwd)
}

/// Caminho do token compartilhado (mesmo do Node).
pub fn worker_token_path(app_root: &Path) -> PathBuf {
    app_root
        .join(".calmon-brain")
        .join("python-worker")
        .join(".worker-token")
}

/// Garante um token como o `ensureWorkerToken` do Node: ambiente, arquivo ou
/// um token aleatório novo gravado no arquivo compartilhado.
pub fn ensure_worker_token(app_root: &Path) -> Result<String, String> {
    if let Some(existing) = read_worker_token(app_root) {
        return Ok(existing);
    }
    let path = worker_token_path(app_root);
    if std::fs::symlink_metadata(&path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err("O arquivo de token do Python Worker não pode ser um symlink.".to_owned());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Diretório do token do Python Worker inválido.".to_owned())?;
    validate_worker_token_directories(app_root)
        .map_err(|error| format!("Caminho do token do Python Worker inválido: {error}"))?;
    std::fs::create_dir_all(parent).map_err(|error| {
        format!("Não foi possível criar o diretório do token do Worker: {error}")
    })?;
    let brain_dir = parent
        .parent()
        .ok_or_else(|| "Diretório base do token do Python Worker inválido.".to_owned())?;
    for directory in [brain_dir, parent] {
        let metadata = std::fs::symlink_metadata(directory)
            .map_err(|error| format!("Não foi possível inspecionar diretório do token: {error}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(
                "O caminho do token do Python Worker contém diretório inválido ou symlink."
                    .to_owned(),
            );
        }
        secure_worker_token_directory(directory).map_err(|error| {
            format!("Não foi possível restringir o acesso ao diretório do token: {error}")
        })?;
    }
    let token = random_token()?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&path) {
        Ok(mut file) => {
            let persisted = (|| -> std::io::Result<()> {
                file.write_all(format!("{token}\n").as_bytes())?;
                file.sync_all()
            })();
            if let Err(error) = persisted {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(format!(
                    "Não foi possível persistir o token do Worker: {error}"
                ));
            }
            if let Err(error) = secure_worker_token_file(&path) {
                let _ = std::fs::remove_file(&path);
                return Err(format!(
                    "Não foi possível restringir o acesso ao token do Worker: {error}"
                ));
            }
            Ok(token)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if std::fs::symlink_metadata(&path)
                .map(|metadata| metadata.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err(
                    "O arquivo de token do Python Worker não pode ser um symlink.".to_owned(),
                );
            }
            read_worker_token(app_root)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "O token concorrente do Python Worker não pôde ser lido.".to_owned())
        }
        Err(error) => Err(format!(
            "Não foi possível criar o token persistente do Worker: {error}"
        )),
    }
}

/// 32 bytes aleatórios em hex; falha fechado sem entropia criptográfica do SO.
fn random_token() -> Result<String, String> {
    let mut buffer = [0_u8; 32];
    getrandom::getrandom(&mut buffer)
        .map_err(|error| format!("Fonte criptográfica de aleatoriedade indisponível: {error}"))?;
    Ok(buffer.iter().map(|byte| format!("{byte:02x}")).collect())
}

// ------------------------------------------------------------------ supervisor// ------------------------------------------------------------------ supervisor

struct Shared {
    state: SidecarState,
    pid: Option<u32>,
    restarts: u64,
    last_error: Option<String>,
    started_at: Option<u64>,
    child: Option<Box<dyn SidecarProcess>>,
    stopping: bool,
    unavailable: bool,
    /// Geração do processo atual: um monitor antigo não mexe no novo.
    generation: u64,
    restart_task: Option<tokio::task::JoinHandle<()>>,
}

struct SupervisorInner {
    config: PythonSupervisorConfig,
    spawner: Arc<dyn ProcessSpawner>,
    probe: Arc<dyn HealthProbe>,
    /// Serializa `start`/`stop`/`respawn` (equivalente ao `stopping` do Node).
    gate: tokio::sync::Mutex<()>,
    shared: Mutex<Shared>,
}

/// Supervisor do sidecar Python, compartilhável e sem estado global.
#[derive(Clone)]
pub struct PythonSupervisor {
    inner: Arc<SupervisorInner>,
}

impl std::fmt::Debug for PythonSupervisor {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PythonSupervisor")
            .field("url", &self.inner.config.url)
            .field("status", &self.status())
            .finish()
    }
}

impl PythonSupervisor {
    /// Supervisor real (`std::process` + HTTP) com a configuração informada.
    pub fn new(config: PythonSupervisorConfig) -> Self {
        Self::with_processes(
            config,
            Arc::new(StdProcessSpawner),
            Arc::new(HttpHealthProbe),
        )
    }

    /// Supervisor real lendo o ambiente.
    pub fn from_env() -> Self {
        Self::new(PythonSupervisorConfig::from_env())
    }

    /// Supervisor com executor de processos e sonda injetados (testes).
    pub fn with_processes(
        config: PythonSupervisorConfig,
        spawner: Arc<dyn ProcessSpawner>,
        probe: Arc<dyn HealthProbe>,
    ) -> Self {
        Self {
            inner: Arc::new(SupervisorInner {
                config,
                spawner,
                probe,
                gate: tokio::sync::Mutex::new(()),
                shared: Mutex::new(Shared {
                    state: SidecarState::Stopped,
                    pid: None,
                    restarts: 0,
                    last_error: None,
                    started_at: None,
                    child: None,
                    stopping: false,
                    unavailable: false,
                    generation: 0,
                    restart_task: None,
                }),
            }),
        }
    }

    /// Configuração em uso.
    pub fn config(&self) -> &PythonSupervisorConfig {
        &self.inner.config
    }

    /// URL do worker.
    pub fn url(&self) -> &str {
        &self.inner.config.url
    }

    /// Status no formato do Node.
    pub fn status(&self) -> SidecarStatus {
        let shared = self.shared();
        SidecarStatus {
            state: shared.state.as_str().to_owned(),
            url: self.inner.config.url.clone(),
            pid: shared.pid,
            restarts: shared.restarts,
            last_error: shared.last_error.clone(),
        }
    }

    /// Início do processo atual em epoch ms (estado interno; não vai no status).
    pub fn started_at(&self) -> Option<u64> {
        self.shared().started_at
    }

    /// Autostart do Node: respeita `CALMON_ENABLE_PYTHON_WORKER=0`; o `start`
    /// manual continua disponível.
    pub async fn autostart(&self) -> bool {
        if !self.inner.config.autostart {
            self.shared().state = SidecarState::Disabled;
            return false;
        }
        self.start().await
    }

    /// Sobe o sidecar sob demanda (mesmo com autostart desligado).
    ///
    /// Reutiliza o processo vivo, um sidecar externo saudável na URL, ou
    /// inicia o comando configurado. Devolve `false` só em `unavailable`.
    pub async fn start(&self) -> bool {
        let _gate = self.inner.gate.lock().await;
        self.start_locked().await
    }

    async fn start_locked(&self) -> bool {
        {
            let mut shared = self.shared();
            let alive = shared
                .child
                .as_ref()
                .is_some_and(|child| matches!(child.try_wait(), ProcessExit::Running));
            if alive {
                return true;
            }
            shared.child = None;
            shared.stopping = false;
            shared.unavailable = false;
            shared.restarts = 0;
            shared.last_error = None;
            shared.pid = None;
            shared.started_at = None;
            shared.state = SidecarState::Starting;
            shared.generation += 1;
            if let Some(task) = shared.restart_task.take() {
                task.abort();
            }
        }
        // Evita duplicar processo quando alguém já subiu o sidecar manualmente.
        if self.probe_health().await {
            self.shared().state = SidecarState::External;
            return true;
        }
        self.spawn_once().await;
        self.shared().state != SidecarState::Unavailable
    }

    /// Encerra o processo e reinícios pendentes (idempotente).
    pub async fn stop(&self) {
        let _gate = self.inner.gate.lock().await;
        let child = {
            let mut shared = self.shared();
            shared.stopping = true;
            shared.generation += 1;
            if let Some(task) = shared.restart_task.take() {
                task.abort();
            }
            shared.child.take()
        };
        if let Some(child) = child {
            let _ = child.kill();
            let deadline = Instant::now() + STOP_TIMEOUT;
            while Instant::now() < deadline {
                if !matches!(child.try_wait(), ProcessExit::Running) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            if matches!(child.try_wait(), ProcessExit::Running) {
                tracing::warn!("processo do sidecar Python não encerrou no timeout do stop");
            }
        }
        let mut shared = self.shared();
        shared.state = SidecarState::Stopped;
        shared.pid = None;
        shared.started_at = None;
    }

    fn shared(&self) -> MutexGuard<'_, Shared> {
        lock(&self.inner.shared)
    }

    /// `GET {url}/health` com o timeout configurado.
    async fn probe_health(&self) -> bool {
        self.inner
            .probe
            .probe(&self.inner.config.url, self.inner.config.probe_timeout)
            .await
    }

    /// Sobe o processo uma vez e passa a observá-lo.
    /// Sobe o Worker e só publica Running após o endpoint de saúde responder.
    async fn spawn_once(&self) {
        let (program, args, cwd) = {
            let shared = self.shared();
            if shared.stopping || shared.unavailable {
                return;
            }
            let config = &self.inner.config;
            match config.command.split_first() {
                Some((program, args)) => (program.clone(), args.to_vec(), config.cwd.clone()),
                None => (String::new(), Vec::new(), config.cwd.clone()),
            }
        };
        if program.is_empty() {
            let mut shared = self.shared();
            shared.state = SidecarState::Unavailable;
            shared.last_error = Some("sidecar Python não encontrado no projeto".to_owned());
            shared.unavailable = true;
            return;
        }
        let token = match self.inner.config.token.clone() {
            Some(token) => token,
            None => match ensure_worker_token(&self.inner.config.app_root) {
                Ok(token) => token,
                Err(message) => {
                    let mut shared = self.shared();
                    shared.last_error = Some(message);
                    shared.state = SidecarState::Unavailable;
                    shared.unavailable = true;
                    return;
                }
            },
        };
        let mut env = worker_environment(std::env::vars(), &token);
        env.retain(|(key, _)| key != "PYTHON_WORKER_DATA_DIR");
        let data_dir = worker_token_path(&self.inner.config.app_root)
            .parent()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_else(|| self.inner.config.app_root.to_string_lossy().into_owned());
        env.push(("PYTHON_WORKER_DATA_DIR".to_owned(), data_dir));
        let invocation = SpawnInvocation {
            program,
            args,
            cwd,
            env,
        };

        let process = match self.inner.spawner.spawn(&invocation) {
            Ok(process) => process,
            Err(message) => {
                tracing::warn!(error = %message, "falha ao iniciar o sidecar Python");
                let permanent = message.starts_with("executable_not_found:");
                {
                    let mut shared = self.shared();
                    shared.last_error = Some(
                        message
                            .strip_prefix("executable_not_found: ")
                            .unwrap_or(&message)
                            .to_owned(),
                    );
                    shared.pid = None;
                    shared.started_at = None;
                    shared.state = if permanent {
                        SidecarState::Unavailable
                    } else {
                        SidecarState::Starting
                    };
                    shared.unavailable = permanent;
                }
                if !permanent {
                    self.schedule_restart(message);
                }
                return;
            }
        };

        let pid = process.pid();
        let generation = {
            let mut shared = self.shared();
            if shared.stopping {
                drop(shared);
                let _ = process.kill();
                return;
            }
            shared.child = Some(process);
            shared.pid = pid;
            shared.state = SidecarState::Starting;
            shared.started_at = None;
            shared.generation += 1;
            shared.generation
        };

        let deadline = Instant::now() + READINESS_TIMEOUT;
        loop {
            let process_exit = {
                let shared = self.shared();
                if shared.generation != generation || shared.stopping {
                    return;
                }
                shared.child.as_ref().map(|child| child.try_wait())
            };
            match process_exit {
                Some(ProcessExit::Exited(code)) => {
                    self.handle_exit(generation, code).await;
                    return;
                }
                None => return,
                Some(ProcessExit::Running) => {}
            }

            if self.probe_health().await {
                let mut shared = self.shared();
                if shared.generation != generation || shared.stopping {
                    return;
                }
                if shared
                    .child
                    .as_ref()
                    .is_some_and(|child| matches!(child.try_wait(), ProcessExit::Running))
                {
                    shared.state = SidecarState::Running;
                    shared.started_at = Some(now_ms());
                    shared.last_error = None;
                    drop(shared);
                    self.spawn_monitor(generation);
                    return;
                }
            }

            if Instant::now() >= deadline {
                {
                    let mut shared = self.shared();
                    if shared.generation != generation {
                        return;
                    }
                    shared.last_error = Some(
                        "Python Worker não respondeu ao health check dentro do prazo de readiness."
                            .to_owned(),
                    );
                    if let Some(child) = shared.child.as_ref() {
                        let _ = child.kill();
                    }
                }
                self.handle_exit(generation, None).await;
                return;
            }
            tokio::time::sleep(READINESS_POLL_INTERVAL).await;
        }
    }

    /// Observa a saída do processo `generation` sem bloquear o runtime.
    fn spawn_monitor(&self, generation: u64) {
        let supervisor = self.clone();
        tokio::spawn(async move {
            let mut next_health_probe = Instant::now() + HEALTH_CHECK_INTERVAL;
            loop {
                tokio::time::sleep(MONITOR_INTERVAL).await;
                let exit = {
                    let shared = supervisor.shared();
                    if shared.generation != generation {
                        return;
                    }
                    match shared.child.as_ref() {
                        Some(child) => child.try_wait(),
                        None => return,
                    }
                };
                match exit {
                    ProcessExit::Running => {
                        if Instant::now() < next_health_probe {
                            continue;
                        }
                        next_health_probe = Instant::now() + HEALTH_CHECK_INTERVAL;
                        if supervisor.probe_health().await {
                            continue;
                        }
                        {
                            let shared = supervisor.shared();
                            if shared.generation != generation {
                                return;
                            }
                            if let Some(child) = shared.child.as_ref() {
                                let _ = child.kill();
                            }
                        }
                        supervisor.handle_exit(generation, None).await;
                        return;
                    }
                    ProcessExit::Exited(code) => {
                        supervisor.handle_exit(generation, code).await;
                        return;
                    }
                }
            }
        });
    }

    /// Reação à saída do processo: garante que o filho terminou antes de
    /// liberar a referência e permitir outro spawn. Evita dois Workers
    /// concorrentes disputando a mesma porta após falha de health/readiness.
    async fn handle_exit(&self, generation: u64, code: Option<i32>) {
        let needs_termination = {
            let shared = self.shared();
            if shared.generation != generation {
                return;
            }
            shared
                .child
                .as_ref()
                .is_some_and(|child| matches!(child.try_wait(), ProcessExit::Running))
        };

        if needs_termination {
            {
                let shared = self.shared();
                if shared.generation != generation {
                    return;
                }
                if let Some(child) = shared.child.as_ref() {
                    let _ = child.kill();
                }
            }

            let deadline = Instant::now() + STOP_TIMEOUT;
            loop {
                let exit = {
                    let shared = self.shared();
                    if shared.generation != generation {
                        return;
                    }
                    shared.child.as_ref().map(|child| child.try_wait())
                };
                if !matches!(exit, Some(ProcessExit::Running)) {
                    break;
                }
                if Instant::now() >= deadline {
                    let mut shared = self.shared();
                    if shared.generation == generation {
                        shared.state = SidecarState::Degraded;
                        shared.last_error = Some(
                            "Python Worker não encerrou após sinal de término; reinício bloqueado para evitar processo duplicado."
                                .to_owned(),
                        );
                    }
                    return;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }

        let reason = {
            let mut shared = self.shared();
            if shared.generation != generation {
                return;
            }
            let stderr = shared
                .child
                .as_ref()
                .map(|child| child.stderr_tail())
                .unwrap_or_default();
            shared.child = None;
            shared.pid = None;
            shared.started_at = None;
            if shared.stopping {
                shared.state = SidecarState::Stopped;
                return;
            }
            if shared.state == SidecarState::External {
                return;
            }
            if port_in_use(&stderr) {
                shared.state = SidecarState::External;
                shared.last_error = None;
                return;
            }
            if missing_dependencies(&stderr) {
                shared.state = SidecarState::Unavailable;
                shared.last_error = Some("dependências Python ausentes".to_owned());
                shared.unavailable = true;
                return;
            }
            format!(
                "código {}",
                code.map(|value| value.to_string())
                    .unwrap_or_else(|| "desconhecido".to_owned())
            )
        };
        self.schedule_restart(reason);
    }

    /// Agenda o reinício com backoff ou degrada quando o teto foi atingido.
    fn schedule_restart(&self, reason: String) {
        let delay = {
            let mut shared = self.shared();
            if shared.stopping || shared.unavailable {
                return;
            }
            if shared.restarts >= u64::from(self.inner.config.max_restarts) {
                shared.state = SidecarState::Degraded;
                shared.last_error = Some(reason);
                tracing::warn!(
                    restarts = shared.restarts,
                    "sidecar Python em modo degradado após esgotar os reinícios"
                );
                return;
            }
            let delay = self.inner.config.restart_delay(shared.restarts as u32);
            shared.restarts += 1;
            delay
        };
        tracing::info!(?delay, "reiniciando o sidecar Python com backoff");
        let supervisor = self.clone();
        let handle = tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            supervisor.respawn().await;
        });
        let mut shared = self.shared();
        if shared.stopping {
            handle.abort();
        } else if let Some(previous) = shared.restart_task.replace(handle) {
            previous.abort();
        }
    }

    /// Reinício agendado: reutiliza um sidecar externo saudável ou sobe de novo.
    async fn respawn(&self) {
        let _gate = self.inner.gate.lock().await;
        {
            let shared = self.shared();
            if shared.stopping || shared.unavailable || shared.child.is_some() {
                return;
            }
        }
        if self.probe_health().await {
            let mut shared = self.shared();
            shared.state = SidecarState::External;
            shared.last_error = None;
            return;
        }
        self.spawn_once().await;
    }
}

// ------------------------------------------------------------------ heurísticas

/// `address already in use|EADDRINUSE|Errno 10048|...` do Node.
fn port_in_use(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    [
        "address already in use",
        "eaddrinuse",
        "errno 10048",
        "only one usage of each socket address",
        "apenas uma utiliza",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
}

/// `ModuleNotFoundError|No module named` do Node.
fn missing_dependencies(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("modulenotfounderror") || lower.contains("no module named")
}

// ---------------------------------------------------------------------- util

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Corta o começo de `text` até sobrar `max_bytes`, sem quebrar UTF-8.
fn trim_front_to_char_boundary(text: &mut String, max_bytes: usize) {
    if text.len() <= max_bytes {
        return;
    }
    let mut cut = text.len() - max_bytes;
    while cut < text.len() && !text.is_char_boundary(cut) {
        cut += 1;
    }
    text.drain(..cut);
}

// ------------------------------------------------------------------ test support

/// Dublês compartilhados pelos testes deste módulo e das rotas `system`.
#[cfg(test)]
pub(crate) mod testing {
    use std::future::Future;
    use std::path::PathBuf;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{
        HealthProbe, ProcessExit, ProcessSpawner, PythonSupervisorConfig, SidecarProcess,
        SpawnInvocation,
    };

    struct FakeProcessShared {
        pid: u32,
        exit: Mutex<Option<Option<i32>>>,
        killed: AtomicBool,
        stderr: Mutex<String>,
    }

    /// Processo falso com saída controlada pelo teste.
    #[derive(Clone)]
    pub(crate) struct FakeProcess {
        shared: Arc<FakeProcessShared>,
    }

    impl FakeProcess {
        fn new(pid: u32) -> Self {
            Self {
                shared: Arc::new(FakeProcessShared {
                    pid,
                    exit: Mutex::new(None),
                    killed: AtomicBool::new(false),
                    stderr: Mutex::new(String::new()),
                }),
            }
        }

        /// Marca o processo como encerrado com `code`.
        pub(crate) fn exit(&self, code: Option<i32>) {
            *self.shared.exit.lock().unwrap() = Some(code);
        }

        /// Define o stderr observado na heurística de saída.
        pub(crate) fn set_stderr(&self, text: &str) {
            *self.shared.stderr.lock().unwrap() = text.to_owned();
        }

        /// Se o supervisor chamou `kill`.
        pub(crate) fn killed(&self) -> bool {
            self.shared.killed.load(Ordering::SeqCst)
        }
    }

    impl SidecarProcess for FakeProcess {
        fn pid(&self) -> Option<u32> {
            Some(self.shared.pid)
        }

        fn try_wait(&self) -> ProcessExit {
            match *self.shared.exit.lock().unwrap() {
                Some(code) => ProcessExit::Exited(code),
                None => ProcessExit::Running,
            }
        }

        fn kill(&self) -> Result<(), String> {
            self.shared.killed.store(true, Ordering::SeqCst);
            let mut exit = self.shared.exit.lock().unwrap();
            if exit.is_none() {
                *exit = Some(None);
            }
            Ok(())
        }

        fn stderr_tail(&self) -> String {
            self.shared.stderr.lock().unwrap().clone()
        }
    }

    struct FakeSpawnerInner {
        next_pid: u32,
        invocations: Vec<SpawnInvocation>,
        processes: Vec<FakeProcess>,
        fail_with: Option<String>,
    }

    /// Fábrica falsa: registra invocações e devolve processos controláveis.
    pub(crate) struct FakeSpawner {
        inner: Mutex<FakeSpawnerInner>,
    }

    impl FakeSpawner {
        pub(crate) fn new() -> Self {
            Self {
                inner: Mutex::new(FakeSpawnerInner {
                    next_pid: 1_000,
                    invocations: Vec::new(),
                    processes: Vec::new(),
                    fail_with: None,
                }),
            }
        }

        /// Faz a próxima chamada de `spawn` falhar.
        pub(crate) fn fail_next(&self, message: &str) {
            self.inner.lock().unwrap().fail_with = Some(message.to_owned());
        }

        /// Invocações registradas (programa/args/cwd/env).
        pub(crate) fn invocations(&self) -> Vec<SpawnInvocation> {
            self.inner.lock().unwrap().invocations.clone()
        }

        /// Processos criados, na ordem.
        pub(crate) fn processes(&self) -> Vec<FakeProcess> {
            self.inner.lock().unwrap().processes.clone()
        }

        /// Há algum processo vivo? Usado pela sonda automática (readiness).
        pub(crate) fn has_running(&self) -> bool {
            self.inner
                .lock()
                .unwrap()
                .processes
                .iter()
                .any(|process| matches!(process.try_wait(), ProcessExit::Running))
        }
    }

    impl ProcessSpawner for FakeSpawner {
        fn spawn(&self, invocation: &SpawnInvocation) -> Result<Box<dyn SidecarProcess>, String> {
            let mut inner = self.inner.lock().unwrap();
            inner.invocations.push(invocation.clone());
            if let Some(message) = inner.fail_with.take() {
                return Err(message);
            }
            let process = FakeProcess::new(inner.next_pid);
            inner.next_pid += 1;
            inner.processes.push(process.clone());
            Ok(Box::new(process))
        }
    }

    /// Sonda falsa controlada pelo teste.
    ///
    /// Quando ligada a um `FakeSpawner` via [`FakeProbe::track`], responde
    /// saudável enquanto houver processo vivo (como o `/health` real), salvo
    /// override explícito com [`FakeProbe::set_healthy`].
    pub(crate) struct FakeProbe {
        healthy: AtomicBool,
        calls: AtomicUsize,
        spawner: Mutex<Option<Arc<FakeSpawner>>>,
    }

    impl FakeProbe {
        pub(crate) fn new(healthy: bool) -> Self {
            Self {
                healthy: AtomicBool::new(healthy),
                calls: AtomicUsize::new(0),
                spawner: Mutex::new(None),
            }
        }

        /// Liga a sonda à liveness do `FakeSpawner`.
        pub(crate) fn track(&self, spawner: &Arc<FakeSpawner>) {
            *self.spawner.lock().unwrap() = Some(spawner.clone());
        }

        pub(crate) fn set_healthy(&self, healthy: bool) {
            self.healthy.store(healthy, Ordering::SeqCst);
        }

        pub(crate) fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl HealthProbe for FakeProbe {
        fn probe<'a>(
            &'a self,
            _url: &'a str,
            _timeout: Duration,
        ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.healthy.load(Ordering::SeqCst) {
                return Box::pin(std::future::ready(true));
            }
            let healthy = self
                .spawner
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|spawner| spawner.has_running());
            Box::pin(std::future::ready(healthy))
        }
    }

    /// Configuração determinística: token fixo (sem tocar no FS) e backoff zero.
    pub(crate) fn test_config() -> PythonSupervisorConfig {
        PythonSupervisorConfig::new(PathBuf::from("."))
            .with_url("http://127.0.0.1:8001")
            .with_command(vec![
                "python".to_owned(),
                "-m".to_owned(),
                "uvicorn".to_owned(),
            ])
            .with_token(Some("token-de-teste".to_owned()))
            .with_restart_ladder(vec![Duration::from_millis(0)])
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use super::testing::{test_config, FakeProbe, FakeSpawner};
    use super::{
        ensure_worker_token, next_restart_delay, parse_sidecar_port, read_worker_token,
        resolve_sidecar_command, PythonSupervisor, PythonSupervisorConfig,
    };

    fn supervisor(
        config: PythonSupervisorConfig,
        spawner: &Arc<FakeSpawner>,
        probe: &Arc<FakeProbe>,
    ) -> PythonSupervisor {
        probe.track(spawner);
        PythonSupervisor::with_processes(config, spawner.clone(), probe.clone())
    }

    /// Espera (com prazo) uma condição observável do supervisor.
    async fn wait_until(condition: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(
                Instant::now() < deadline,
                "condição não satisfeita no prazo"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[test]
    fn resolve_sidecar_command_prefere_o_venv_do_app() {
        let dir = tempfile::tempdir().unwrap();
        let worker_dir = dir
            .path()
            .join("services")
            .join("python-worker")
            .join("app");
        std::fs::create_dir_all(&worker_dir).unwrap();
        std::fs::write(worker_dir.join("main.py"), "").unwrap();
        let venv_bin = if cfg!(windows) {
            dir.path().join(".venv").join("Scripts")
        } else {
            dir.path().join(".venv").join("bin")
        };
        std::fs::create_dir_all(&venv_bin).unwrap();
        let exe = venv_bin.join(if cfg!(windows) {
            "python.exe"
        } else {
            "python3"
        });
        std::fs::write(&exe, "").unwrap();

        let (command, cwd) = resolve_sidecar_command(dir.path(), "http://127.0.0.1:8001");
        assert_eq!(command[0], exe.to_string_lossy());
        assert_eq!(&command[1..4], ["-m", "uvicorn", "app.main:app"]);
        assert!(cwd.ends_with("python-worker"));
    }

    #[test]
    fn backoff_satura_no_ultimo_degrau() {
        assert_eq!(next_restart_delay(0), Duration::from_millis(1_000));
        assert_eq!(next_restart_delay(1), Duration::from_millis(5_000));
        assert_eq!(next_restart_delay(2), Duration::from_millis(15_000));
        assert_eq!(next_restart_delay(3), Duration::from_millis(60_000));
        assert_eq!(next_restart_delay(99), Duration::from_millis(60_000));
    }

    #[test]
    fn porta_sai_da_url_com_fallback() {
        assert_eq!(parse_sidecar_port("http://127.0.0.1:8001", 1), 8001);
        assert_eq!(parse_sidecar_port("http://localhost:9000/", 1), 9000);
        assert_eq!(parse_sidecar_port("http://127.0.0.1", 8001), 8001);
        assert_eq!(parse_sidecar_port("url-invalida", 8123), 8123);
        assert_eq!(parse_sidecar_port("http://[::1]:8100", 1), 8100);
        assert_eq!(parse_sidecar_port("http://[::1]", 8001), 8001);
    }

    #[test]
    fn worker_recebe_ambiente_allowlisted_sem_segredos_do_backend() {
        let env = super::worker_environment(
            vec![
                ("PATH".to_owned(), "/usr/bin".to_owned()),
                ("KEYVAULT_MASTER_KEY".to_owned(), "secret-master".to_owned()),
                ("JWT_SECRET".to_owned(), "secret-jwt".to_owned()),
                ("OPENAI_API_KEY".to_owned(), "secret-provider".to_owned()),
                ("HOME".to_owned(), "/home/test".to_owned()),
            ],
            "worker-token",
        );
        assert!(env.contains(&("PATH".to_owned(), "/usr/bin".to_owned())));
        assert!(env.contains(&("HOME".to_owned(), "/home/test".to_owned())));
        assert!(env.contains(&(
            "INTERNAL_WORKER_TOKEN".to_owned(),
            "worker-token".to_owned()
        )));
        assert!(env.iter().all(|(key, _)| !matches!(
            key.as_str(),
            "KEYVAULT_MASTER_KEY" | "JWT_SECRET" | "OPENAI_API_KEY"
        )));
    }

    #[tokio::test]
    async fn transicoes_idle_starting_online_stopped() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert_eq!(supervisor.status().state, "stopped");
        assert_eq!(supervisor.status().pid, None);
        assert_eq!(supervisor.started_at(), None);

        assert!(supervisor.start().await);
        let status = supervisor.status();
        assert_eq!(status.state, "running");
        assert_eq!(status.pid, Some(1_000));
        assert_eq!(status.restarts, 0);
        assert_eq!(status.last_error, None);
        assert_eq!(status.url, "http://127.0.0.1:8001");
        assert!(supervisor.started_at().is_some());
        assert_eq!(spawner.processes().len(), 1);

        // Comando e token chegam ao executor injetado.
        let invocation = &spawner.invocations()[0];
        assert_eq!(invocation.program, "python");
        assert_eq!(invocation.args, vec!["-m".to_owned(), "uvicorn".to_owned()]);
        assert!(invocation.env.contains(&(
            "INTERNAL_WORKER_TOKEN".to_owned(),
            "token-de-teste".to_owned()
        )));
        assert!(invocation
            .env
            .contains(&("PYTHONUNBUFFERED".to_owned(), "1".to_owned())));

        supervisor.stop().await;
        let status = supervisor.status();
        assert_eq!(status.state, "stopped");
        assert_eq!(status.pid, None);
        assert_eq!(supervisor.started_at(), None);
        assert!(spawner.processes()[0].killed());
    }

    #[tokio::test]
    async fn start_reutiliza_sidecar_externo_saudavel() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(true));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(supervisor.start().await);
        assert_eq!(supervisor.status().state, "external");
        assert_eq!(supervisor.status().pid, None);
        assert!(spawner.processes().is_empty());
        assert_eq!(probe.calls(), 1);
    }

    #[tokio::test]
    async fn start_e_idempotente_com_processo_vivo() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(supervisor.start().await);
        assert!(supervisor.start().await);
        assert_eq!(spawner.processes().len(), 1);
        assert_eq!(supervisor.status().pid, Some(1_000));
    }

    #[tokio::test]
    async fn restart_com_backoff_e_limite() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config().with_max_restarts(2), &spawner, &probe);

        assert!(supervisor.start().await);
        spawner.processes()[0].exit(Some(1));

        wait_until(|| {
            supervisor.status().restarts == 1
                && supervisor.status().state == "running"
                && spawner.processes().len() == 2
        })
        .await;
        assert_eq!(supervisor.status().pid, Some(1_001));

        spawner.processes()[1].exit(Some(2));
        wait_until(|| {
            supervisor.status().restarts == 2
                && supervisor.status().state == "running"
                && spawner.processes().len() == 3
        })
        .await;
        assert_eq!(supervisor.status().pid, Some(1_002));

        spawner.processes()[2].exit(Some(3));
        wait_until(|| supervisor.status().state == "degraded").await;
        assert_eq!(supervisor.status().restarts, 2);
        assert_eq!(supervisor.status().last_error.as_deref(), Some("código 3"));
        // Esgotado o teto, nenhum processo novo é criado.
        assert_eq!(spawner.processes().len(), 3);
    }

    #[tokio::test]
    async fn falha_de_health_encerra_o_processo_antes_de_reiniciar() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(supervisor.start().await);
        let old_process = spawner.processes()[0].clone();
        let generation = supervisor.shared().generation;

        supervisor.handle_exit(generation, None).await;

        assert!(old_process.killed());
        wait_until(|| spawner.processes().len() == 2 && supervisor.status().state == "running")
            .await;
        assert_eq!(spawner.processes().len(), 2);
        assert_eq!(supervisor.status().pid, Some(1_001));
    }

    #[tokio::test]
    async fn reinicio_com_health_ok_reutiliza_externo_sem_novo_processo() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let config = test_config().with_restart_ladder(vec![Duration::from_millis(300)]);
        let supervisor = supervisor(config, &spawner, &probe);

        assert!(supervisor.start().await);
        spawner.processes()[0].exit(Some(1));
        wait_until(|| supervisor.status().restarts == 1).await;
        // O sidecar volta a responder antes do reinício agendado.
        probe.set_healthy(true);
        wait_until(|| supervisor.status().state == "external").await;
        assert_eq!(spawner.processes().len(), 1);
    }

    #[tokio::test]
    async fn saida_com_porta_ocupada_reutiliza_externo() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(supervisor.start().await);
        let process = spawner.processes()[0].clone();
        process.set_stderr(
            "ERROR: [Errno 10048] error while attempting to bind on address \
             ('127.0.0.1', 8001): Only one usage of each socket address is normally permitted",
        );
        process.exit(Some(1));

        wait_until(|| supervisor.status().state == "external").await;
        assert_eq!(supervisor.status().restarts, 0);
        assert_eq!(supervisor.status().last_error, None);
        assert_eq!(spawner.processes().len(), 1);
    }

    #[tokio::test]
    async fn saida_com_modulo_ausente_vira_unavailable() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(supervisor.start().await);
        let process = spawner.processes()[0].clone();
        process.set_stderr("ModuleNotFoundError: No module named 'fastapi'");
        process.exit(Some(1));

        wait_until(|| supervisor.status().state == "unavailable").await;
        assert_eq!(
            supervisor.status().last_error.as_deref(),
            Some("dependências Python ausentes")
        );
        assert_eq!(supervisor.status().restarts, 0);
    }

    #[tokio::test]
    async fn falha_transitoria_de_spawn_reagenda_com_backoff() {
        let spawner = Arc::new(FakeSpawner::new());
        spawner.fail_next("erro temporário ao criar processo");
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config().with_max_restarts(1), &spawner, &probe);

        assert!(supervisor.start().await);
        wait_until(|| spawner.processes().len() == 1).await;
        // A primeira sonda representa a porta externa indisponível; após o
        // segundo spawn, o Worker simulado passa a responder ao readiness.
        probe.set_healthy(true);
        wait_until(|| {
            supervisor.status().state == "running"
                && supervisor.status().restarts == 1
                && spawner.processes().len() == 1
        })
        .await;

        assert_eq!(supervisor.status().pid, Some(1_000));
        assert_eq!(supervisor.status().last_error, None);
        assert_eq!(spawner.invocations().len(), 2);
    }

    #[tokio::test]
    async fn executavel_ausente_vira_unavailable_sem_loop_de_restart() {
        let spawner = Arc::new(FakeSpawner::new());
        spawner.fail_next("executable_not_found: python não encontrado");
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        assert!(!supervisor.start().await);
        let status = supervisor.status();
        assert_eq!(status.state, "unavailable");
        assert_eq!(status.last_error.as_deref(), Some("python não encontrado"));
        assert_eq!(status.pid, None);
        assert_eq!(status.restarts, 0);
        assert!(spawner.processes().is_empty());
    }

    #[tokio::test]
    async fn comando_vazio_vira_unavailable() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config().with_command(Vec::new()), &spawner, &probe);

        assert!(!supervisor.start().await);
        let status = supervisor.status();
        assert_eq!(status.state, "unavailable");
        assert_eq!(
            status.last_error.as_deref(),
            Some("sidecar Python não encontrado no projeto")
        );
        assert!(spawner.processes().is_empty());
    }

    #[tokio::test]
    async fn stop_e_idempotente() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config(), &spawner, &probe);

        supervisor.stop().await;
        assert_eq!(supervisor.status().state, "stopped");

        assert!(supervisor.start().await);
        supervisor.stop().await;
        supervisor.stop().await;
        assert_eq!(supervisor.status().state, "stopped");
        assert_eq!(supervisor.status().pid, None);
    }

    #[tokio::test]
    async fn autostart_desligado_marca_disabled_e_start_manual_funciona() {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        let supervisor = supervisor(test_config().with_autostart(false), &spawner, &probe);

        assert!(!supervisor.autostart().await);
        assert_eq!(supervisor.status().state, "disabled");
        assert!(spawner.processes().is_empty());

        // `start` manual continua disponível com o autostart desligado.
        assert!(supervisor.start().await);
        assert_eq!(supervisor.status().state, "running");
    }

    #[test]
    fn token_worker_e_criado_uma_vez_com_permissao_privada() {
        let dir = tempfile::tempdir().unwrap();
        let token = ensure_worker_token(dir.path()).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(
            read_worker_token(dir.path()).as_deref(),
            Some(token.as_str())
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(worker_token_path(dir.path()))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
            for directory in [
                dir.path().join(".calmon-brain"),
                dir.path().join(".calmon-brain").join("python-worker"),
            ] {
                let directory_mode =
                    std::fs::metadata(directory).unwrap().permissions().mode() & 0o777;
                assert_eq!(directory_mode, 0o700);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn token_worker_rejeita_diretorio_symlink_sem_escrever_fora_da_raiz() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let redirected = root.path().join(".calmon-brain");
        if std::os::unix::fs::symlink(outside.path(), &redirected).is_err() {
            return;
        }

        assert!(ensure_worker_token(root.path()).is_err());
        assert!(!outside.path().join("python-worker").exists());
    }

    #[cfg(unix)]
    #[test]
    fn token_worker_rejeita_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        std::fs::write(&target, "token-alheio").unwrap();
        let path = worker_token_path(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        if std::os::unix::fs::symlink(&target, &path).is_err() {
            return;
        }
        assert!(ensure_worker_token(dir.path()).is_err());
    }
}
