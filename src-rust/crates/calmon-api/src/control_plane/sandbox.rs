//! Sandbox plugável do chat: validação da allowlist e execução local confinada.
//!
//! Porte de `server/infra/sandboxRunner.ts` para o driver `local_confined`
//! (default zero-setup) e `docker_ephemeral` via CLI do Docker com as mesmas
//! flags de isolamento do Node. A validação do comando é determinística e
//! cobre: allowlist de binários, limite de 24 argumentos, caminho absoluto,
//! path traversal, byte nulo, caminhos protegidos, subcomandos git só de
//! leitura e interpretadores restritos a `-v/--version`.
//!
//! # Diferenças declaradas
//!
//! - A gravação em `sandbox_sessions` fica com a rota (o Node grava dentro do
//!   runner porque ele tem o store): aqui a execução devolve o rascunho da
//!   sessão e quem chama persiste sob o lease do domínio.
//! - `arg.length` do JS é UTF-16: usa-se `js_len` do `calmon-storage`.
//! - `path.basename`/`path.isAbsolute` seguem a plataforma do Node: no
//!   Windows aceitam `\` e `/`, no POSIX só `/`.
//! - A leitura de stdout/stderr corta em 8192/4096 bytes como os tetos do
//!   Node, mas o corte é por caractere depois da decodificação UTF-8 lossy
//!   (o Node corta a string JS acumulada).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use calmon_storage::js_len;
use regex::Regex;

/// Binários permitidos na ordem do `Set` do Node (usada na mensagem de erro).
pub const ALLOWED_BINARIES: &[&str] = &["node", "python3", "git", "ls", "cat", "wc", "pwd"];

/// Máximo de argumentos repassados (`slice(0, 24)`).
pub const MAX_ARGS: usize = 24;
/// Máximo de caracteres por argumento (UTF-16 no Node).
pub const MAX_ARG_UNITS: usize = 240;
/// Teto de stdout capturado.
pub const MAX_STDOUT_CHARS: usize = 8_192;
/// Teto de stderr capturado.
pub const MAX_STDERR_CHARS: usize = 4_096;
/// Timeout default.
pub const DEFAULT_TIMEOUT_MS: u64 = 6_000;
/// Timeout mínimo aceito.
pub const MIN_TIMEOUT_MS: u64 = 500;
/// Timeout máximo aceito.
pub const MAX_TIMEOUT_MS: u64 = 12_000;
/// Imagem default do container.
pub const DEFAULT_DOCKER_IMAGE: &str = "node:22-alpine";

/// Flags de isolamento do container (`HARDENED_DOCKER_ISOLATION_FLAGS`).
pub const HARDENED_DOCKER_ISOLATION_FLAGS: &[&str] = &[
    "--rm",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--pids-limit=64",
    "--memory=256m",
    "--cpus=0.5",
    "--user=65534:65534",
];

const SAFE_GIT_SUBCOMMANDS: &[&str] = &[
    "status",
    "log",
    "diff",
    "show",
    "rev-parse",
    "ls-files",
    "ls-tree",
    "grep",
    "blame",
    "describe",
    "cat-file",
    "show-ref",
    "for-each-ref",
];

/// Driver do sandbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SandboxDriver {
    /// Processo local com allowlist, cwd confinado e timeout.
    LocalConfined,
    /// Container Linux efêmero via CLI do Docker.
    DockerEphemeral,
}

impl SandboxDriver {
    /// Rótulo persistido em `sandbox_sessions.driver`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LocalConfined => "local_confined",
            Self::DockerEphemeral => "docker_ephemeral",
        }
    }
}

/// Configuração do runner (espelha o construtor de `PluggableSandboxRunner`).
#[derive(Debug, Clone)]
pub struct SandboxConfig {
    /// Raiz dos workspaces por usuário (`{dataDir}/sandbox_workspaces`).
    pub workspace_root: PathBuf,
    /// Driver escolhido.
    pub driver: SandboxDriver,
    /// Imagem do container (já validada).
    pub docker_image: String,
    /// `SANDBOX_DOCKER_FALLBACK_LOCAL === 'true'`.
    pub allow_local_fallback: bool,
}

impl SandboxConfig {
    /// Lê `SANDBOX_DRIVER`/`SANDBOX_DOCKER_IMAGE` como o Node.
    pub fn new(data_dir: &Path) -> Self {
        let configured = std::env::var("SANDBOX_DRIVER")
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let driver = if configured == "docker" || configured == "docker_ephemeral" {
            SandboxDriver::DockerEphemeral
        } else {
            SandboxDriver::LocalConfined
        };
        let image =
            resolve_safe_docker_image(&std::env::var("SANDBOX_DOCKER_IMAGE").unwrap_or_default());
        let allow_local_fallback =
            std::env::var("SANDBOX_DOCKER_FALLBACK_LOCAL").as_deref() == Ok("true");
        Self {
            workspace_root: data_dir.join("sandbox_workspaces"),
            driver,
            docker_image: image,
            allow_local_fallback,
        }
    }
}

/// Resultado da validação do comando.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SandboxValidation {
    /// Comando aceito com o binário e os argumentos normalizados.
    Valid {
        /// Nome do binário (basename).
        binary: String,
        /// Argumentos cortados em 24.
        args: Vec<String>,
    },
    /// Comando bloqueado pela política.
    Blocked {
        /// Motivo em pt-BR entregue ao cliente.
        reason: String,
    },
}

/// `resolveSafeDockerImage` do Node (`^[a-z0-9][a-z0-9._/-]{1,96}:[a-z0-9._-]{1,48}$/i`).
pub fn resolve_safe_docker_image(raw: &str) -> String {
    static SAFE_IMAGE: OnceLock<Regex> = OnceLock::new();
    let pattern = SAFE_IMAGE.get_or_init(|| {
        Regex::new(r"(?i)^[a-z0-9][a-z0-9._/-]{1,96}:[a-z0-9._-]{1,48}$")
            .expect("regex de imagem válida")
    });
    let candidate = raw.trim();
    if !candidate.is_empty() && pattern.is_match(candidate) && !candidate.contains("..") {
        candidate.to_owned()
    } else {
        DEFAULT_DOCKER_IMAGE.to_owned()
    }
}

/// `buildDockerRunArgs` do Node.
pub fn build_docker_run_args(
    image: &str,
    host_workspace_dir: &Path,
    binary: &str,
    args: &[String],
) -> Vec<String> {
    let safe_image = resolve_safe_docker_image(image);
    let mut out: Vec<String> = vec!["run".to_owned()];
    out.extend(
        HARDENED_DOCKER_ISOLATION_FLAGS
            .iter()
            .map(|s| s.to_string()),
    );
    out.extend([
        "--tmpfs".to_owned(),
        "/tmp:rw,noexec,nosuid,size=64m".to_owned(),
        "-v".to_owned(),
        format!("{}:/workspace:ro", host_workspace_dir.display()),
        "-w".to_owned(),
        "/workspace".to_owned(),
        safe_image,
        binary.to_owned(),
    ]);
    out.extend(args.iter().cloned());
    out
}

/// `validateSandboxCommand(command, args)` do Node.
pub fn validate_sandbox_command(command: &str, args: &[String]) -> SandboxValidation {
    let binary = basename(command.trim()).to_owned();
    if binary.is_empty() || !ALLOWED_BINARIES.contains(&binary.as_str()) {
        return SandboxValidation::Blocked {
            reason: format!(
                "Comando \"{}\" não está na allowlist do Sandbox ({}).",
                if binary.is_empty() {
                    "(vazio)"
                } else {
                    &binary
                },
                ALLOWED_BINARIES.join(", ")
            ),
        };
    }

    let safe_args: Vec<String> = args.iter().take(MAX_ARGS).cloned().collect();
    for arg in &safe_args {
        if js_len(arg) > MAX_ARG_UNITS {
            return SandboxValidation::Blocked {
                reason: "Argumento excede o limite de 240 caracteres.".to_owned(),
            };
        }
        if arg.contains('\0') {
            return SandboxValidation::Blocked {
                reason: "Byte nulo bloqueado pela política do Sandbox.".to_owned(),
            };
        }
        if js_is_absolute(arg) || is_windows_drive_relative(arg) {
            return SandboxValidation::Blocked {
                reason: "Caminhos absolutos são bloqueados no Sandbox confinado.".to_owned(),
            };
        }
        if has_path_traversal(arg) {
            return SandboxValidation::Blocked {
                reason: format!(
                    "Path traversal bloqueado pela política de segurança do Sandbox: \"{arg}\"."
                ),
            };
        }
        if protected_paths()
            .iter()
            .any(|pattern| pattern.is_match(arg))
        {
            return SandboxValidation::Blocked {
                reason: format!("Acesso a caminho protegido bloqueado no Sandbox ({arg})."),
            };
        }
    }

    if binary == "git" {
        let sub = safe_args
            .first()
            .map(|value| value.to_lowercase())
            .unwrap_or_default();
        if sub.is_empty() || !SAFE_GIT_SUBCOMMANDS.contains(&sub.as_str()) {
            return SandboxValidation::Blocked {
                reason: format!(
                    "Subcomando git \"{}\" não permitido no Sandbox somente-leitura.",
                    if sub.is_empty() { "(vazio)" } else { &sub }
                ),
            };
        }
        for arg in safe_args.iter().skip(1) {
            if is_blocked_git_flag(arg) {
                return SandboxValidation::Blocked {
                    reason: format!("Flag git bloqueada no Sandbox: \"{arg}\"."),
                };
            }
        }
    }

    if binary == "node" || binary == "python3" {
        for arg in &safe_args {
            if is_blocked_interpreter_flag(&binary, arg) {
                return SandboxValidation::Blocked {
                    reason: format!("Flag de interpretador bloqueada no Sandbox: \"{arg}\"."),
                };
            }
        }
        let version_only = !safe_args.is_empty()
            && safe_args
                .iter()
                .all(|arg| arg == "-v" || arg == "--version");
        if !version_only {
            return SandboxValidation::Blocked {
                reason: format!(
                    "Uso de {binary} no Sandbox limitado à verificação de versão (-v / --version)."
                ),
            };
        }
    }

    SandboxValidation::Valid {
        binary,
        args: safe_args,
    }
}

fn basename(raw: &str) -> &str {
    #[cfg(windows)]
    {
        raw.rsplit(['/', '\\']).next().unwrap_or(raw)
    }
    #[cfg(not(windows))]
    {
        raw.rsplit('/').next().unwrap_or(raw)
    }
}

fn js_is_absolute(arg: &str) -> bool {
    #[cfg(windows)]
    {
        let bytes = arg.as_bytes();
        if bytes.first().is_some_and(|b| *b == b'/' || *b == b'\\') {
            return true;
        }
        bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'/' || bytes[2] == b'\\')
    }
    #[cfg(not(windows))]
    {
        arg.starts_with('/')
    }
}

/// `^[a-zA-Z]:[^\\/]` (caminho relativo a drive no Windows).
fn is_windows_drive_relative(arg: &str) -> bool {
    let bytes = arg.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] != b'/'
        && bytes[2] != b'\\'
}

/// `/(^|[\\/])\.\.([\\/]|$)/`.
fn has_path_traversal(arg: &str) -> bool {
    let chars: Vec<char> = arg.chars().collect();
    for index in 0..chars.len().saturating_sub(1) {
        if chars[index] == '.' && chars[index + 1] == '.' {
            let before_ok = index == 0 || matches!(chars[index - 1], '/' | '\\');
            let after_index = index + 2;
            let after_ok = after_index == chars.len() || matches!(chars[after_index], '/' | '\\');
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

fn protected_paths() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            r"(?i)(^|[\\/])\.git([\\/]|$)",
            r"(?i)(^|[\\/])\.env(\.[^\\/]*)?$",
            r"(?i)(^|[\\/])(id_rsa|id_ed25519|credentials|secrets?)([\\/]|$)",
            r"(?i)(^|[\\/])\.ssh([\\/]|$)",
        ]
        .iter()
        .map(|pattern| Regex::new(pattern).expect("regex protegida válida"))
        .collect()
    })
}

fn is_blocked_git_flag(arg: &str) -> bool {
    arg == "-c"
        || arg == "--exec-path"
        || arg.starts_with("--exec-path=")
        || arg == "--git-dir"
        || arg.starts_with("--git-dir=")
        || arg == "--work-tree"
        || arg.starts_with("--work-tree=")
        || arg == "--ext-diff"
        || arg == "--textconv"
        || arg == "--upload-pack"
        || arg.starts_with("--upload-pack=")
        || arg == "--receive-pack"
        || arg.starts_with("--receive-pack=")
        || arg == "--open-files-in-pager"
        || arg.starts_with("--open-files-in-pager=")
}

fn is_blocked_interpreter_flag(binary: &str, arg: &str) -> bool {
    let exact_or_value = |flag: &str| arg == flag || arg.starts_with(&format!("{flag}="));
    match binary {
        "node" => {
            arg == "-e"
                || exact_or_value("--eval")
                || arg == "-p"
                || exact_or_value("--print")
                || arg == "-i"
                || arg == "--interactive"
                || arg == "-r"
                || exact_or_value("--require")
                || exact_or_value("--import")
                || exact_or_value("--loader")
                || exact_or_value("--experimental-loader")
                || exact_or_value("--input-type")
                || arg == "--inspect"
                || arg == "--inspect-brk"
                || arg.starts_with("--inspect=")
                || arg.starts_with("--inspect-brk=")
                || exact_or_value("--run")
        }
        "python3" => {
            arg == "-c"
                || arg == "-m"
                || arg == "--command"
                || arg == "-i"
                || arg == "--inspect"
                || arg.starts_with("--inspect=")
        }
        _ => false,
    }
}

// ------------------------------------------------------------------ execução

/// Resultado bruto de um processo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessOutcome {
    /// `completed`, `failed` ou `timeout`.
    pub status: &'static str,
    /// Código de saída (nulo quando morto por sinal/timeout sem código).
    pub exit_code: Option<i64>,
    /// stdout capturado (até 8192 caracteres).
    pub stdout: String,
    /// stderr capturado (até 4096 caracteres).
    pub stderr: String,
    /// `true` quando o binário não existe neste host (`ENOENT`).
    pub spawn_not_found: bool,
}

/// Executor de processos injetável (os testes usam um dublê).
pub trait ProcessRunner: Send + Sync {
    /// Executa `binary` com `args` em `cwd`, matando após `timeout`.
    fn run(&self, binary: &str, args: &[String], cwd: &Path, timeout: Duration) -> ProcessOutcome;
}

/// Executor real (`std::process::Command`, sem shell).
#[derive(Debug, Default, Clone, Copy)]
pub struct StdProcessRunner;

impl ProcessRunner for StdProcessRunner {
    fn run(&self, binary: &str, args: &[String], cwd: &Path, timeout: Duration) -> ProcessOutcome {
        let mut command = Command::new(binary);
        command
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap_or_default())
            .env("HOME", cwd)
            .env("LANG", "C.UTF-8")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(err) => {
                return ProcessOutcome {
                    status: "failed",
                    exit_code: None,
                    stdout: String::new(),
                    stderr: err.to_string(),
                    spawn_not_found: err.kind() == std::io::ErrorKind::NotFound,
                }
            }
        };

        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdout_handle = stdout_pipe.map(|pipe| spawn_reader(pipe, MAX_STDOUT_CHARS));
        let stderr_handle = stderr_pipe.map(|pipe| spawn_reader(pipe, MAX_STDERR_CHARS));

        let started = Instant::now();
        let mut timed_out = false;
        let exit_status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) => {
                    if started.elapsed() >= timeout {
                        timed_out = true;
                        let _ = child.kill();
                        break child.wait().ok();
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => {
                    let _ = child.kill();
                    break child.wait().ok();
                }
            }
        };

        let stdout = stdout_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let mut stderr = stderr_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let exit_code = exit_status.and_then(|status| status.code()).map(i64::from);

        if timed_out {
            if stderr.is_empty() {
                stderr = format!(
                    "Execução interrompida por timeout ({} ms).",
                    timeout.as_millis()
                );
            }
            return ProcessOutcome {
                status: "timeout",
                exit_code,
                stdout,
                stderr,
                spawn_not_found: false,
            };
        }

        ProcessOutcome {
            status: if exit_code == Some(0) {
                "completed"
            } else {
                "failed"
            },
            exit_code,
            stdout,
            stderr,
            spawn_not_found: false,
        }
    }
}

fn spawn_reader(
    mut pipe: impl Read + Send + 'static,
    max_chars: usize,
) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = pipe.read_to_end(&mut buffer);
        let text = String::from_utf8_lossy(&buffer).into_owned();
        text.chars().take(max_chars).collect()
    })
}

/// Rascunho da sessão a persistir em `sandbox_sessions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxSessionDraft {
    /// Driver efetivo.
    pub driver: String,
    /// Comando exibido (`[command, ...args].join(' ').trim()`).
    pub command: String,
    /// Diretório de execução.
    pub cwd: String,
    /// `completed`, `failed`, `timeout` ou `blocked`.
    pub status: String,
    /// Código de saída.
    pub exit_code: Option<i64>,
    /// stdout (até 8192).
    pub stdout_excerpt: String,
    /// stderr (até 4096) ou o motivo do bloqueio.
    pub stderr_excerpt: String,
    /// Duração medida.
    pub duration_ms: i64,
}

/// Resultado de `execute`: sessão + se foi permitido + motivo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxExecution {
    /// Sessão a gravar.
    pub session: SandboxSessionDraft,
    /// `false` só quando a allowlist bloqueou.
    pub allowed: bool,
    /// Motivo do bloqueio.
    pub reason: Option<String>,
}

fn sanitize_user_dir(user_id: &str) -> String {
    let cleaned: String = user_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "admin".to_owned()
    } else {
        cleaned
    }
}

/// `execute` do `PluggableSandboxRunner`, sem persistência.
pub fn execute_command(
    runner: &dyn ProcessRunner,
    config: &SandboxConfig,
    user_id: &str,
    command: &str,
    args: &[String],
    timeout_ms: Option<f64>,
) -> Result<SandboxExecution, String> {
    let user_folder = sanitize_user_dir(user_id);
    let cwd = config.workspace_root.join(&user_folder);
    if !cwd.starts_with(&config.workspace_root) {
        return Err("Workspace de sandbox inválido.".to_owned());
    }
    std::fs::create_dir_all(&cwd).map_err(|err| err.to_string())?;

    let display_cmd = std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_owned();

    let validation = validate_sandbox_command(command, args);
    let (binary, safe_args) = match validation {
        SandboxValidation::Blocked { reason } => {
            return Ok(SandboxExecution {
                session: SandboxSessionDraft {
                    driver: config.driver.as_str().to_owned(),
                    command: display_cmd,
                    cwd: cwd.display().to_string(),
                    status: "blocked".to_owned(),
                    exit_code: None,
                    stdout_excerpt: String::new(),
                    stderr_excerpt: reason.clone(),
                    duration_ms: 0,
                },
                allowed: false,
                reason: Some(reason),
            })
        }
        SandboxValidation::Valid { binary, args } => (binary, args),
    };

    let raw_timeout = timeout_ms
        .filter(|value| value.is_finite() && *value != 0.0)
        .unwrap_or(DEFAULT_TIMEOUT_MS as f64);
    let timeout = raw_timeout.clamp(MIN_TIMEOUT_MS as f64, MAX_TIMEOUT_MS as f64);
    let timeout = Duration::from_secs_f64(timeout / 1000.0);

    let started = Instant::now();
    let mut effective_driver = config.driver;
    let mut outcome = match config.driver {
        SandboxDriver::LocalConfined => runner.run(&binary, &safe_args, &cwd, timeout),
        SandboxDriver::DockerEphemeral => {
            let docker_args =
                build_docker_run_args(&config.docker_image, &cwd, &binary, &safe_args);
            let outcome = runner.run("docker", &docker_args, &cwd, timeout);
            if outcome.spawn_not_found && config.allow_local_fallback {
                effective_driver = SandboxDriver::LocalConfined;
                runner.run(&binary, &safe_args, &cwd, timeout)
            } else if outcome.spawn_not_found {
                ProcessOutcome {
                    status: "failed",
                    exit_code: None,
                    stdout: String::new(),
                    stderr: "Docker CLI não encontrado neste host para SANDBOX_DRIVER=docker_ephemeral. Instale/inicie o Docker ou use SANDBOX_DRIVER=local_confined.".to_owned(),
                    spawn_not_found: false,
                }
            } else {
                outcome
            }
        }
    };
    let duration_ms = started.elapsed().as_millis() as i64;
    if outcome.stdout.chars().count() > MAX_STDOUT_CHARS {
        outcome.stdout = outcome.stdout.chars().take(MAX_STDOUT_CHARS).collect();
    }
    if outcome.stderr.chars().count() > MAX_STDERR_CHARS {
        outcome.stderr = outcome.stderr.chars().take(MAX_STDERR_CHARS).collect();
    }

    Ok(SandboxExecution {
        session: SandboxSessionDraft {
            driver: effective_driver.as_str().to_owned(),
            command: display_cmd,
            cwd: cwd.display().to_string(),
            status: outcome.status.to_owned(),
            exit_code: outcome.exit_code,
            stdout_excerpt: outcome.stdout,
            stderr_excerpt: outcome.stderr,
            duration_ms: duration_ms.max(0),
        },
        allowed: true,
        reason: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn allowlist_e_binarios() {
        assert!(matches!(
            validate_sandbox_command("pwd", &[]),
            SandboxValidation::Valid { .. }
        ));
        assert!(matches!(
            validate_sandbox_command("bin/ls", &args(&["-la"])),
            SandboxValidation::Valid { .. }
        ));
        #[cfg(windows)]
        assert!(matches!(
            validate_sandbox_command("C:\\bin\\ls", &args(&["-la"])),
            SandboxValidation::Valid { .. }
        ));
        let blocked = validate_sandbox_command("rm", &args(&["-rf", "x"]));
        assert_eq!(
            blocked,
            SandboxValidation::Blocked {
                reason: format!(
                    "Comando \"rm\" não está na allowlist do Sandbox ({}).",
                    ALLOWED_BINARIES.join(", ")
                )
            }
        );
    }

    #[test]
    fn bloqueia_caminhos_e_traversal() {
        // Bloqueados em qualquer plataforma: traversal (com `/` e `\`),
        // absoluto POSIX e caminho relativo a drive do Windows.
        for bad in [
            "../etc",
            "a/../b",
            "a\\..\\b",
            "..",
            "/etc/passwd",
            "//etc/passwd",
            "C:foo",
        ] {
            assert!(
                matches!(
                    validate_sandbox_command("cat", &args(&[bad])),
                    SandboxValidation::Blocked { .. }
                ),
                "{bad} deveria ser bloqueado"
            );
        }
        // `path.isAbsolute` do Node depende da plataforma: `C:\Windows` só é
        // absoluto no Windows; no Linux é um nome relativo comum (o
        // confinamento real continua coberto pelos casos acima).
        let windows_absolute = r"C:\Windows";
        if cfg!(windows) {
            assert!(matches!(
                validate_sandbox_command("cat", &args(&[windows_absolute])),
                SandboxValidation::Blocked { .. }
            ));
        } else {
            assert!(matches!(
                validate_sandbox_command("cat", &args(&[windows_absolute])),
                SandboxValidation::Valid { .. }
            ));
        }
        assert!(matches!(
            validate_sandbox_command("cat", &args(&["relatorio.txt"])),
            SandboxValidation::Valid { .. }
        ));
    }

    #[test]
    fn bloqueia_caminhos_protegidos() {
        for bad in [
            ".env",
            "config/.env.local",
            ".git/config",
            ".ssh/id_rsa",
            "secrets/x",
        ] {
            assert!(
                matches!(
                    validate_sandbox_command("cat", &args(&[bad])),
                    SandboxValidation::Blocked { .. }
                ),
                "{bad} deveria ser bloqueado"
            );
        }
    }

    #[test]
    fn git_so_leitura_e_flags_perigosas() {
        assert!(matches!(
            validate_sandbox_command("git", &args(&["status", "--short"])),
            SandboxValidation::Valid { .. }
        ));
        for bad in [
            vec!["commit", "-m", "x"],
            vec!["status", "-c", "core.pager=sh"],
            vec!["log", "--exec-path=/tmp"],
            vec!["diff", "--ext-diff"],
        ] {
            assert!(
                matches!(
                    validate_sandbox_command("git", &args(&bad)),
                    SandboxValidation::Blocked { .. }
                ),
                "{bad:?} deveria ser bloqueado"
            );
        }
    }

    #[test]
    fn interpretadores_so_versao() {
        assert!(matches!(
            validate_sandbox_command("node", &args(&["--version"])),
            SandboxValidation::Valid { .. }
        ));
        for bad in [
            vec!["-e", "1"],
            vec!["--eval=1"],
            vec!["-v", "-e"],
            vec!["script.js"],
        ] {
            assert!(
                matches!(
                    validate_sandbox_command("node", &args(&bad)),
                    SandboxValidation::Blocked { .. }
                ),
                "{bad:?} deveria ser bloqueado"
            );
        }
        assert!(matches!(
            validate_sandbox_command("python3", &args(&["-c", "print(1)"])),
            SandboxValidation::Blocked { .. }
        ));
    }

    #[test]
    fn argumentos_sao_limitados_a_24_e_240_caracteres() {
        let many: Vec<String> = (0..30).map(|index| index.to_string()).collect();
        match validate_sandbox_command("ls", &many) {
            SandboxValidation::Valid { args, .. } => assert_eq!(args.len(), 24),
            other => panic!("esperava válido: {other:?}"),
        }
        let long = "a".repeat(241);
        assert!(matches!(
            validate_sandbox_command("ls", &args(&[&long])),
            SandboxValidation::Blocked { .. }
        ));
    }

    struct FakeRunner {
        outcome: ProcessOutcome,
        calls: std::sync::Mutex<Vec<(String, Vec<String>, PathBuf, Duration)>>,
    }

    impl FakeRunner {
        fn new(outcome: ProcessOutcome) -> Self {
            Self {
                outcome,
                calls: std::sync::Mutex::new(Vec::new()),
            }
        }
    }

    impl ProcessRunner for FakeRunner {
        fn run(
            &self,
            binary: &str,
            args: &[String],
            cwd: &Path,
            timeout: Duration,
        ) -> ProcessOutcome {
            self.calls.lock().unwrap().push((
                binary.to_owned(),
                args.to_vec(),
                cwd.to_path_buf(),
                timeout,
            ));
            self.outcome.clone()
        }
    }

    fn config(dir: &Path) -> SandboxConfig {
        SandboxConfig {
            workspace_root: dir.join("sandbox_workspaces"),
            driver: SandboxDriver::LocalConfined,
            docker_image: DEFAULT_DOCKER_IMAGE.to_owned(),
            allow_local_fallback: false,
        }
    }

    #[test]
    fn executa_comando_permitido_e_grava_rascunho() {
        let dir = tempfile::tempdir().unwrap();
        let config = config(dir.path());
        let runner = FakeRunner::new(ProcessOutcome {
            status: "completed",
            exit_code: Some(0),
            stdout: "ok".to_owned(),
            stderr: String::new(),
            spawn_not_found: false,
        });
        let execution =
            execute_command(&runner, &config, "ana", "pwd", &[], Some(99_000.0)).unwrap();
        assert!(execution.allowed);
        assert_eq!(execution.session.status, "completed");
        assert_eq!(execution.session.driver, "local_confined");
        assert_eq!(execution.session.stdout_excerpt, "ok");
        let calls = runner.calls.lock().unwrap();
        assert_eq!(calls[0].0, "pwd");
        // Clamp do timeout em 12000 ms.
        assert_eq!(calls[0].3, Duration::from_millis(MAX_TIMEOUT_MS));
    }

    #[test]
    fn comando_bloqueado_nao_executa() {
        let dir = tempfile::tempdir().unwrap();
        let config = config(dir.path());
        let runner = FakeRunner::new(ProcessOutcome {
            status: "completed",
            exit_code: Some(0),
            stdout: String::new(),
            stderr: String::new(),
            spawn_not_found: false,
        });
        let execution =
            execute_command(&runner, &config, "ana", "cat", &args(&["../segredo"]), None).unwrap();
        assert!(!execution.allowed);
        assert_eq!(execution.session.status, "blocked");
        assert_eq!(execution.session.duration_ms, 0);
        assert!(execution
            .session
            .stderr_excerpt
            .contains("Path traversal bloqueado"));
        assert!(runner.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn imagem_docker_segura() {
        assert_eq!(
            resolve_safe_docker_image("node:22-alpine"),
            "node:22-alpine"
        );
        assert_eq!(
            resolve_safe_docker_image("../../evil"),
            DEFAULT_DOCKER_IMAGE
        );
        assert_eq!(
            resolve_safe_docker_image("imagem-sem-tag"),
            DEFAULT_DOCKER_IMAGE
        );
        let docker_args =
            build_docker_run_args("node:22-alpine", Path::new("C:\\ws"), "ls", &args(&["-la"]));
        assert_eq!(docker_args[0], "run");
        assert!(docker_args.contains(&"--network=none".to_owned()));
        assert_eq!(docker_args.last().map(String::as_str), Some("-la"));
    }
}
