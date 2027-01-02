//! Cliente HTTP do worker Python (`server/brain/pythonWorkerHttpClient.ts`).
//!
//! Fala com o FastAPI de ML em `PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL`
//! (default `http://127.0.0.1:8001`) enviando `X-Worker-Token` quando o token
//! interno existe (`INTERNAL_WORKER_TOKEN` ou o arquivo
//! `.calmon-brain/python-worker/.worker-token`). Falha de rede, status não-2xx
//! ou corpo não-JSON viram `None`, como o `callPythonWorkerJson` do Node.
//!
//! # Diferenças declaradas
//!
//! - O token é lido do ambiente/arquivo no momento da chamada; o supervisor do
//!   sidecar (que cria o arquivo) continua no Node.
//! - Métricas do cliente HTTP são agregadas em memória pelo cliente Rust.

use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

/// URL default do worker.
pub const DEFAULT_PYTHON_WORKER_URL: &str = "http://127.0.0.1:8001";
/// Header do token interno.
pub const WORKER_TOKEN_HEADER: &str = "X-Worker-Token";
/// Timeout default das chamadas.
pub const DEFAULT_TIMEOUT_MS: u64 = 2_500;
/// Piso de timeout.
pub const MIN_TIMEOUT_MS: u64 = 400;
/// Limite defensivo para respostas do Worker, incluindo artefatos base64.
pub const MAX_WORKER_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

static WORKER_HTTP_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

fn shared_worker_http_client() -> Option<reqwest::Client> {
    WORKER_HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                // O token interno nunca deve acompanhar um redirect para outro host.
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .ok()
        })
        .clone()
}

/// Configuração do cliente (URL já normalizada + token opcional).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PythonWorkerConfig {
    /// Base HTTP sem barra final.
    pub base_url: String,
    /// Token interno, quando existir.
    pub token: Option<String>,
}

impl PythonWorkerConfig {
    /// Configuração com a URL informada (normalizada) e sem token.
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: normalize_worker_url(&base_url.into()),
            token: None,
        }
    }

    /// Define o token interno.
    pub fn with_token(mut self, token: Option<String>) -> Self {
        self.token = token;
        self
    }

    /// Lê as variáveis de ambiente e o arquivo de token do diretório atual.
    pub fn from_env() -> Self {
        let raw = std::env::var("PYTHON_SIDECAR_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                std::env::var("PYTHON_WORKER_URL")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| DEFAULT_PYTHON_WORKER_URL.to_owned());
        let app_root = std::env::var("CALMON_APP_ROOT")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| Path::new(".").to_path_buf());
        Self {
            base_url: normalize_worker_url(&raw),
            token: read_worker_token(&app_root),
        }
    }
}

/// `normalizeWorkerUrl`: trim, adiciona `http://` se faltar e remove `/` finais.
pub fn normalize_worker_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return DEFAULT_PYTHON_WORKER_URL.to_owned();
    }
    let lower = trimmed.to_ascii_lowercase();
    let with_scheme = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    };
    with_scheme.trim_end_matches('/').to_owned()
}

fn metadata_is_link_or_reparse(metadata: &std::fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        return metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    }
    #[cfg(not(windows))]
    false
}

/// Valida os diretórios do token que já existirem, sem criá-los nem seguir
/// symlinks/junctions. Usado antes de create_dir_all para evitar escrita fora
/// da raiz de dados por meio de um componente redirecionado.
pub fn validate_worker_token_directories(app_root: &Path) -> std::io::Result<()> {
    let brain_dir = app_root.join(".calmon-brain");
    let worker_dir = brain_dir.join("python-worker");
    for directory in [&brain_dir, &worker_dir] {
        match std::fs::symlink_metadata(directory) {
            Ok(metadata) if metadata_is_link_or_reparse(&metadata) || !metadata.is_dir() => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Caminho do token contém symlink, junction, reparse point ou componente não-diretório.",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Aplica permissões privadas ao diretório que contém o token.
/// No Windows, a DACL permite acesso completo somente ao proprietário,
/// SYSTEM e Administradores locais; em Unix, restringe para 0700.
pub fn secure_worker_token_directory(path: &Path) -> std::io::Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    if metadata_is_link_or_reparse(&metadata) || !metadata.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Diretório do token não pode ser symlink, junction ou reparse point.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(windows)]
    windows_token_acl::apply(path, true)?;
    Ok(())
}

/// Aplica permissões privadas ao arquivo persistente do token.
pub fn secure_worker_token_file(path: &Path) -> std::io::Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    if metadata_is_link_or_reparse(&metadata) || !metadata.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Arquivo do token não pode ser symlink, junction ou reparse point.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(windows)]
    windows_token_acl::apply(path, false)?;
    Ok(())
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows_token_acl {
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW,
        SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    };

    pub(super) fn apply(path: &Path, directory: bool) -> io::Result<()> {
        let path_w: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let sddl = if directory {
            // OI+CI propagam a política privada para novos filhos.
            "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
        } else {
            "D:P(A;;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;BA)"
        };
        let sddl_w: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: strings UTF-16 terminadas em NUL e ponteiro de saída válido.
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_w.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        };
        if converted == 0 || descriptor.is_null() {
            return Err(io::Error::last_os_error());
        }

        let mut present = 0;
        let mut dacl: *mut ACL = null_mut();
        let mut defaulted = 0;
        // SAFETY: descriptor foi alocado pela API de conversão e permanece vivo.
        let dacl_ok = unsafe {
            GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted)
        };
        if dacl_ok == 0 || present == 0 || dacl.is_null() {
            // SAFETY: descriptor pertence à LocalAlloc usada pela API Win32.
            unsafe { LocalFree(descriptor as _) };
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "A DACL privada do token não pôde ser construída.",
            ));
        }

        // SAFETY: path_w é NUL-terminated; dacl pertence ao descriptor vivo.
        // PROTECTED impede que ACLs permissivas do diretório pai sejam herdadas.
        let result = unsafe {
            SetNamedSecurityInfoW(
                path_w.as_ptr() as *mut u16,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                dacl as *const ACL,
                null(),
            )
        };
        // SAFETY: libera exatamente o descriptor retornado pela conversão.
        unsafe { LocalFree(descriptor as _) };
        if result != 0 {
            return Err(io::Error::from_raw_os_error(result as i32));
        }
        Ok(())
    }
}

/// `readWorkerToken`: `INTERNAL_WORKER_TOKEN` vence o arquivo compartilhado.
pub fn read_worker_token(app_root: &Path) -> Option<String> {
    if let Ok(value) = std::env::var("INTERNAL_WORKER_TOKEN") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    let path = app_root
        .join(".calmon-brain")
        .join("python-worker")
        .join(".worker-token");
    let parent = path.parent()?;
    let brain_dir = parent.parent()?;
    for directory in [brain_dir, parent] {
        let metadata = std::fs::symlink_metadata(directory).ok()?;
        if metadata_is_link_or_reparse(&metadata) || !metadata.is_dir() {
            return None;
        }
    }
    let metadata = std::fs::symlink_metadata(&path).ok()?;
    if metadata_is_link_or_reparse(&metadata) || !metadata.is_file() {
        return None;
    }
    secure_worker_token_directory(brain_dir).ok()?;
    secure_worker_token_directory(parent).ok()?;
    secure_worker_token_file(&path).ok()?;
    std::fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// Métricas agregadas das chamadas HTTP feitas por este cliente Rust.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PythonWorkerMetrics {
    pub calls: u64,
    pub failures: u64,
    pub avg_latency_ms: f64,
    pub max_latency_ms: f64,
    pub last_error: Option<String>,
}

#[derive(Debug, Default)]
struct PythonWorkerMetricsState {
    calls: u64,
    failures: u64,
    total_latency_ms: f64,
    max_latency_ms: f64,
    last_error: Option<String>,
}

static PYTHON_WORKER_METRICS: OnceLock<Mutex<PythonWorkerMetricsState>> = OnceLock::new();

/// Snapshot sem dados sensíveis; nunca inclui URL, token, payload ou resposta.
pub fn python_worker_metrics_snapshot() -> PythonWorkerMetrics {
    let state = PYTHON_WORKER_METRICS
        .get_or_init(|| Mutex::new(PythonWorkerMetricsState::default()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    PythonWorkerMetrics {
        calls: state.calls,
        failures: state.failures,
        avg_latency_ms: if state.calls > 0 {
            state.total_latency_ms / state.calls as f64
        } else {
            0.0
        },
        max_latency_ms: state.max_latency_ms,
        last_error: state.last_error.clone(),
    }
}

fn record_python_worker_call(elapsed: Duration, succeeded: bool) {
    let mut state = PYTHON_WORKER_METRICS
        .get_or_init(|| Mutex::new(PythonWorkerMetricsState::default()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    state.calls = state.calls.saturating_add(1);
    if !succeeded {
        state.failures = state.failures.saturating_add(1);
        state.last_error = Some("Falha de transporte, HTTP ou JSON no Worker Python.".to_owned());
    }
    let elapsed_ms = elapsed.as_secs_f64() * 1_000.0;
    state.total_latency_ms += elapsed_ms;
    state.max_latency_ms = state.max_latency_ms.max(elapsed_ms);
}

/// Chama uma rota do worker e devolve o JSON, ou `None` em qualquer falha.
pub async fn call_worker_route(
    config: &PythonWorkerConfig,
    path: &str,
    method: &str,
    body: Option<&Value>,
    timeout_ms: Option<u64>,
) -> Option<Value> {
    call_worker_json(config, path, method, body, timeout_ms).await
}

/// Variante tipada de [`call_worker_route`].
pub async fn call_worker_json<T: DeserializeOwned>(
    config: &PythonWorkerConfig,
    path: &str,
    method: &str,
    body: Option<&Value>,
    timeout_ms: Option<u64>,
) -> Option<T> {
    let value = call_worker_raw(config, path, method, body, timeout_ms).await?;
    serde_json::from_value(value).ok()
}

async fn call_worker_raw(
    config: &PythonWorkerConfig,
    path: &str,
    method: &str,
    body: Option<&Value>,
    timeout_ms: Option<u64>,
) -> Option<Value> {
    let started = Instant::now();
    let result = call_worker_raw_inner(config, path, method, body, timeout_ms).await;
    record_python_worker_call(started.elapsed(), result.is_some());
    result
}

async fn call_worker_raw_inner(
    config: &PythonWorkerConfig,
    path: &str,
    method: &str,
    body: Option<&Value>,
    timeout_ms: Option<u64>,
) -> Option<Value> {
    let timeout =
        Duration::from_millis(timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).max(MIN_TIMEOUT_MS));
    let url = format!("{}{}", config.base_url, path);
    // rustls sem provedor embutido: instala o `ring` uma única vez (mesma
    // decisão do `OpenAiClientBuilder::build`).
    static INSTALL_CRYPTO_PROVIDER: std::sync::Once = std::sync::Once::new();
    INSTALL_CRYPTO_PROVIDER.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    let client = shared_worker_http_client()?;
    let mut request = if method.eq_ignore_ascii_case("POST") {
        client.post(&url)
    } else {
        client.get(&url)
    }
    .timeout(timeout);
    if let Some(token) = &config.token {
        request = request.header(WORKER_TOKEN_HEADER, token);
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let mut response = request.send().await.ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|size| size > MAX_WORKER_RESPONSE_BYTES as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len().saturating_add(chunk.len()) > MAX_WORKER_RESPONSE_BYTES {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<Value>(&bytes).ok()
}

/// Timeout das operações pesadas (ingestão, TTS, transcrição, hardware).
pub const LONG_TIMEOUT_MS: u64 = 30_000;

/// Cliente tipado do worker Python: um método por endpoint do FastAPI.
#[derive(Debug, Clone)]
pub struct PythonWorker {
    config: PythonWorkerConfig,
}

impl PythonWorker {
    /// Cliente com a configuração informada.
    pub fn new(config: PythonWorkerConfig) -> Self {
        Self { config }
    }

    /// Cliente lendo URL/token do ambiente.
    pub fn from_env() -> Self {
        Self::new(PythonWorkerConfig::from_env())
    }

    /// Configuração em uso.
    pub fn config(&self) -> &PythonWorkerConfig {
        &self.config
    }

    /// `GET /health`.
    pub async fn ping(&self) -> Option<Value> {
        self.get("/health", DEFAULT_TIMEOUT_MS).await
    }

    /// `POST /rag/ingest`.
    pub async fn rag_ingest(&self, body: &Value) -> Option<Value> {
        self.post("/rag/ingest", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /rag/query`.
    ///
    /// Usa timeout longo: a primeira consulta carrega o grafo RAG e o modelo de
    /// embeddings, o que pode passar dos 2,5 s do timeout padrão.
    pub async fn rag_query(&self, body: &Value) -> Option<Value> {
        self.post("/rag/query", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /rag/extract-facts` (o corpo é `{transcript}`, como o
    /// `ExtractFactsRequest` do FastAPI).
    pub async fn extract_facts(&self, text: &str) -> Option<Value> {
        self.post(
            "/rag/extract-facts",
            &serde_json::json!({ "transcript": text }),
            LONG_TIMEOUT_MS,
        )
        .await
    }

    /// `POST /openclaw/sync`.
    pub async fn openclaw_sync(&self, body: &Value) -> Option<Value> {
        self.post("/openclaw/sync", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /embeddings`.
    pub async fn embeddings(&self, body: &Value) -> Option<Value> {
        self.post("/embeddings", body, DEFAULT_TIMEOUT_MS).await
    }

    /// `POST /tts`.
    pub async fn tts(&self, body: &Value) -> Option<Value> {
        self.post("/tts", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /hardware/scan`.
    pub async fn hardware_scan(&self, body: &Value) -> Option<Value> {
        self.post("/hardware/scan", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /voice/transcribe`.
    pub async fn transcribe(&self, body: &Value) -> Option<Value> {
        self.post("/voice/transcribe", body, LONG_TIMEOUT_MS).await
    }

    /// `POST /code/symbols`.
    pub async fn code_symbols(&self, project_path: &str, max_files: i64) -> Option<Value> {
        self.post(
            "/code/symbols",
            &serde_json::json!({ "project_path": project_path, "max_files": max_files }),
            DEFAULT_TIMEOUT_MS,
        )
        .await
    }

    /// `GET /jobs/stats`.
    pub async fn jobs_stats(&self) -> Option<Value> {
        self.get("/jobs/stats", DEFAULT_TIMEOUT_MS).await
    }

    /// `POST /jobs`.
    pub async fn submit_job(&self, body: &Value) -> Option<Value> {
        self.post("/jobs", body, DEFAULT_TIMEOUT_MS).await
    }

    /// `GET /jobs/{job_id}`.
    pub async fn job_status(&self, job_id: &str) -> Option<Value> {
        self.get(&format!("/jobs/{job_id}"), DEFAULT_TIMEOUT_MS)
            .await
    }

    async fn get(&self, path: &str, timeout_ms: u64) -> Option<Value> {
        call_worker_route(&self.config, path, "GET", None, Some(timeout_ms)).await
    }

    async fn post(&self, path: &str, body: &Value, timeout_ms: u64) -> Option<Value> {
        call_worker_route(&self.config, path, "POST", Some(body), Some(timeout_ms)).await
    }
}

/// Serializa o corpo como JSON (helper para as rotas).
pub fn worker_body<T: Serialize>(body: &T) -> Option<Value> {
    serde_json::to_value(body).ok()
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::extract::State;
    use axum::http::HeaderMap;
    use axum::response::{IntoResponse, Response};
    use axum::routing::post;
    use axum::{Json, Router};
    use serde_json::json;

    use super::*;

    #[derive(Clone, Default)]
    struct Captured {
        token: Arc<Mutex<Option<String>>>,
        body: Arc<Mutex<Option<Value>>>,
    }

    async fn worker_handler(
        State(captured): State<Captured>,
        headers: HeaderMap,
        Json(body): Json<Value>,
    ) -> Response {
        *captured.token.lock().unwrap() = headers
            .get(WORKER_TOKEN_HEADER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        *captured.body.lock().unwrap() = Some(body);
        Json(json!({ "ok": true, "count": 2, "symbols": ["a", "b"] })).into_response()
    }

    async fn spawn_worker() -> (String, Captured, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let captured = Captured::default();
        let app = Router::new()
            .route("/code/symbols", post(worker_handler))
            .with_state(captured.clone());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), captured, task)
    }

    async fn echo_handler(
        method: axum::http::Method,
        uri: axum::http::Uri,
        body: axum::body::Bytes,
    ) -> axum::Json<serde_json::Value> {
        axum::Json(json!({
            "method": method.as_str(),
            "path": uri.path(),
            "body": serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null),
        }))
    }

    async fn spawn_echo() -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().fallback(echo_handler);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }

    #[tokio::test]
    async fn cliente_tipado_chama_os_endpoints() {
        let (base_url, task) = spawn_echo().await;
        let worker = PythonWorker::new(PythonWorkerConfig::new(base_url));
        assert_eq!(worker.ping().await.unwrap()["path"], "/health");
        assert_eq!(worker.ping().await.unwrap()["method"], "GET");
        let embeddings = worker.embeddings(&json!({ "text": "oi" })).await.unwrap();
        assert_eq!(embeddings["method"], "POST");
        assert_eq!(embeddings["path"], "/embeddings");
        assert_eq!(embeddings["body"]["text"], "oi");
        // O FastAPI espera `transcript` no /rag/extract-facts.
        let facts = worker.extract_facts("um trecho de conversa").await.unwrap();
        assert_eq!(facts["path"], "/rag/extract-facts");
        assert_eq!(facts["body"]["transcript"], "um trecho de conversa");
        assert_eq!(worker.job_status("abc").await.unwrap()["path"], "/jobs/abc");
        assert_eq!(
            worker.code_symbols("workspace", 7).await.unwrap()["body"]["max_files"],
            7
        );
        task.abort();
    }

    #[test]
    fn normaliza_url_como_o_node() {
        assert_eq!(normalize_worker_url(""), DEFAULT_PYTHON_WORKER_URL);
        assert_eq!(normalize_worker_url("  "), DEFAULT_PYTHON_WORKER_URL);
        assert_eq!(
            normalize_worker_url("127.0.0.1:8001/"),
            "http://127.0.0.1:8001"
        );
        assert_eq!(
            normalize_worker_url("https://worker.local//"),
            "https://worker.local"
        );
    }

    #[tokio::test]
    async fn chama_rota_com_token_e_devolve_json() {
        let (base_url, captured, task) = spawn_worker().await;
        let config = PythonWorkerConfig::new(&base_url).with_token(Some("segredo".to_owned()));
        let response = call_worker_route(
            &config,
            "/code/symbols",
            "POST",
            Some(&json!({ "project_path": "workspace", "max_files": 10 })),
            Some(4_000),
        )
        .await
        .expect("resposta do worker");
        task.abort();
        assert_eq!(response["count"], 2);
        assert_eq!(captured.token.lock().unwrap().as_deref(), Some("segredo"));
        assert_eq!(
            captured.body.lock().unwrap().as_ref().unwrap()["max_files"],
            10
        );
    }

    #[tokio::test]
    async fn worker_offline_devolve_none() {
        let config = PythonWorkerConfig::new("http://127.0.0.1:1");
        assert!(
            call_worker_route(&config, "/code/symbols", "POST", None, Some(400))
                .await
                .is_none()
        );
    }
}
