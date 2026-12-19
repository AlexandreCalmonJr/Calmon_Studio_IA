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
//! - Métricas em memória do cliente Node não são portadas.

use std::path::Path;
use std::time::Duration;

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
        Self {
            base_url: normalize_worker_url(&raw),
            token: read_worker_token(Path::new(".")),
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
    std::fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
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
    let client = reqwest::Client::builder().build().ok()?;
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
    let response = request.send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Value>().await.ok()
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
