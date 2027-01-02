//! Sondas HTTP dos provedores externos (porte de `providerEngine.ts` +
//! `providerHttpHelpers.ts` + `fetchOllamaLocalModels` do `hybridAiEngine.ts`).
//!
//! As rotas de cofre e saúde de `models` deixaram de responder 503 "probe
//! adiado": agora elas falam HTTP de verdade pelo `reqwest` (o mesmo cliente do
//! ping do Cérebro). O que continua fora é o que não é portável sem rede real:
//! download/streaming de modelos no Ollama (`/api/pull`) e a busca no Hugging
//! Face, que pertencem às rotas de catálogo ainda adiadas.
//!
//! Nenhuma função aqui loga chave de API. As mensagens seguem as do Node,
//! inclusive a máscara `[chave oculta]` e os cortes em unidades UTF-16.
//!
//! Diferenças declaradas:
//! - a mensagem de erro de rede é a do `reqwest` (o Node usa a do `fetch`);
//! - a ordenação dos modelos detectados reproduz o `localeCompare` para ids
//!   ASCII por comparação sem caixa e, depois, exata (a colação ICU completa
//!   não é portada).

use std::cmp::Ordering;
use std::time::{Duration, Instant};

use calmon_storage::{
    external_provider, js_slice, js_string, js_truthy, validate_provider_base_url,
};
use serde_json::{json, Value};

use crate::control_plane::clock::format_iso_ms;

/// Timeout default das sondas de provedor (`testExternalProviderConnection`).
pub const PROVIDER_PROBE_TIMEOUT_MS: u64 = 8_000;
/// Timeout do `probeProviderModelSupport` antes do clamp 1..10 s.
pub const MODEL_PROBE_TIMEOUT_MS: u64 = 5_000;
/// Timeout do `fetchOllamaLocalModels`.
pub const OLLAMA_PROBE_TIMEOUT_MS: u64 = 6_000;
/// Base do Gemini em produção (o Node tem a URL fixa; os testes trocam).
pub const GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com";
/// Modelo que o health do Gemini declara (mesmo rótulo do Node).
pub const GEMINI_PROBE_MODEL: &str = "gemini-4-hydrogen";
/// User-Agent das chamadas do Node.
pub const PROVIDER_USER_AGENT: &str = "calmon-ai-hub";

/// Instala o provedor criptográfico do `rustls` uma única vez (o workspace usa
/// `rustls-no-provider`; mesma decisão do cliente do worker Python).
pub fn install_crypto_provider() {
    use std::sync::Once;
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Cliente HTTP das sondas (sem TLS externo: o provedor criptográfico é o
/// `ring` instalado acima).
pub fn probe_client() -> Result<reqwest::Client, reqwest::Error> {
    install_crypto_provider();
    reqwest::Client::builder()
        // Não encaminhar Authorization/x-api-key para outro host por redirect.
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// `Date.now() - start` em milissegundos.
pub fn elapsed_ms(started: Instant) -> u64 {
    started.elapsed().as_millis() as u64
}

/// `nowIso()` sem depender do SQLite.
pub fn now_iso() -> String {
    format_iso_ms(crate::control_plane::clock::system_now_ms())
}

/// `String(value[key] || '')` de um campo JSON.
fn text_field(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(item) if js_truthy(item) => js_string(item),
        _ => String::new(),
    }
}

/// `new URL(url).host` (host[:porta]).
pub fn url_host(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(parsed) => match parsed.port() {
            Some(port) => format!("{}:{port}", parsed.host_str().unwrap_or_default()),
            None => parsed.host_str().unwrap_or_default().to_owned(),
        },
        Err(_) => String::new(),
    }
}

/// Aproximação do `localeCompare` default do Node para ids de modelo: primeiro
/// sem caixa, depois exato. A colação ICU completa (pontuação ignorada) não é
/// portada; para o catálogo de provedores o resultado é o mesmo.
fn locale_compare(left: &str, right: &str) -> Ordering {
    left.to_lowercase()
        .cmp(&right.to_lowercase())
        .then_with(|| left.cmp(right))
}

/// `Array.from(new Set(items)).sort(localeCompare).slice(0, 250)`.
pub fn unique_sorted_models(items: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut unique: Vec<String> = Vec::new();
    for item in items {
        if seen.insert(item.clone()) {
            unique.push(item);
        }
    }
    unique.sort_by(|left, right| locale_compare(left, right));
    unique.truncate(250);
    unique
}

/// `formatProviderNetworkError(err, label)` para o erro do `reqwest`.
pub fn format_provider_network_error(error: &reqwest::Error, provider_label: &str) -> String {
    if error.is_timeout() {
        return format!(
            "Tempo limite de conexão/primeiro token excedido ao contatar {provider_label}."
        );
    }
    let message = error.to_string();
    format!(
        "Não foi possível alcançar {provider_label}: {}",
        js_slice(&message, 160)
    )
}

/// `extractProviderHttpError(response, secretToMask)`: `HTTP {status}` mais a
/// mensagem curta do corpo JSON, com a chave mascarada e corte de 180.
pub async fn extract_provider_http_error(
    response: reqwest::Response,
    secret_to_mask: &str,
) -> String {
    let status = response.status().as_u16();
    let mut detail = format!("HTTP {status}");
    if let Ok(body) = response.json::<Value>().await {
        let raw = body
            .get("error")
            .and_then(|error| error.get("message"))
            .or_else(|| body.get("message"))
            .or_else(|| body.get("detail"));
        if let Some(raw) = raw.filter(|value| !value.is_null()) {
            let mut message = match raw {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            if !secret_to_mask.is_empty() {
                message = message.replace(secret_to_mask, "[chave oculta]");
            }
            detail = format!("{detail}: {}", js_slice(&message, 180));
        }
    }
    detail
}

/// Resultado de `testExternalProviderConnection`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderTestResult {
    pub ok: bool,
    pub provider: String,
    pub status_code: u16,
    pub latency_ms: u64,
    pub endpoint_host: String,
    pub models_detected: Vec<String>,
    pub message: String,
}

impl ProviderTestResult {
    fn failure(provider: &str, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            provider: provider.to_owned(),
            status_code: 400,
            latency_ms: 0,
            endpoint_host: String::new(),
            models_detected: Vec::new(),
            message: message.into(),
        }
    }

    /// Objeto na ordem do Node (`ProviderTestResult`).
    pub fn to_json(&self) -> Value {
        json!({
            "ok": self.ok,
            "provider": self.provider,
            "status_code": self.status_code,
            "latency_ms": self.latency_ms,
            "endpoint_host": self.endpoint_host,
            "models_detected": self.models_detected,
            "message": self.message,
        })
    }
}

/// `testExternalProviderConnection` completo: valida a URL, exige chave e sonda
/// `{base}/models` (ou `/v1/models` no protocolo Anthropic).
pub async fn test_external_provider_connection(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    timeout_ms: Option<u64>,
) -> ProviderTestResult {
    if external_provider(provider).is_none() {
        return ProviderTestResult::failure(provider, "Endpoint inválido.");
    }
    let url_check = match validate_provider_base_url(provider, base_url.unwrap_or("")) {
        Ok(normalized) => normalized,
        Err(error) => return ProviderTestResult::failure(provider, error),
    };
    let endpoint_host = url_host(&url_check);

    let api_key = calmon_storage::js_trim(api_key).to_owned();
    if api_key.is_empty() {
        let mut result = ProviderTestResult::failure(
            provider,
            "Informe uma chave de API válida antes de testar a conexão.",
        );
        result.endpoint_host = endpoint_host;
        return result;
    }

    probe_external_endpoint(client, provider, &api_key, &url_check, timeout_ms).await
}

/// Parte HTTP de `testExternalProviderConnection` sobre uma URL já validada.
async fn probe_external_endpoint(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    normalized_url: &str,
    timeout_ms: Option<u64>,
) -> ProviderTestResult {
    let meta = external_provider(provider).expect("provedor tem metadados");
    let endpoint_host = url_host(normalized_url);
    let started = Instant::now();
    let anthropic = meta.protocol == "anthropic";
    let endpoint = if anthropic {
        let base = normalized_without_v1(normalized_url);
        format!("{base}/v1/models")
    } else {
        format!("{normalized_url}/models")
    };

    let mut request = client
        .get(endpoint)
        .timeout(Duration::from_millis(
            timeout_ms.unwrap_or(PROVIDER_PROBE_TIMEOUT_MS),
        ))
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, PROVIDER_USER_AGENT);
    request = if anthropic {
        request
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
    } else {
        let request = request.bearer_auth(api_key);
        if provider == "openrouter" {
            request.header("X-Title", "Calmon Studio")
        } else {
            request
        }
    };

    match request.send().await {
        Ok(response) => {
            let latency_ms = elapsed_ms(started);
            let status = response.status();
            if !status.is_success() {
                let detail = extract_provider_http_error(response, api_key).await;
                let friendly = if status.as_u16() == 401 || status.as_u16() == 403 {
                    format!(
                        "Credencial recusada por {} ({detail}). Verifique se a chave está ativa e sem espaços extras.",
                        meta.short_label
                    )
                } else {
                    format!("Falha ao validar {} ({detail}).", meta.short_label)
                };
                return ProviderTestResult {
                    ok: false,
                    provider: provider.to_owned(),
                    status_code: status.as_u16(),
                    latency_ms,
                    endpoint_host,
                    models_detected: Vec::new(),
                    message: friendly,
                };
            }

            let payload: Value = response.json().await.unwrap_or_else(|_| json!({}));
            let detected = payload
                .get("data")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .map(|item| text_field(item, "id").trim().to_owned())
                        .filter(|id| !id.is_empty())
                        .collect::<Vec<_>>()
                })
                .map(unique_sorted_models)
                .unwrap_or_default();

            let message = if detected.is_empty() {
                format!(
                    "Conexão autenticada com {} em {latency_ms} ms.",
                    meta.short_label
                )
            } else {
                format!(
                    "Conexão autenticada com {} em {latency_ms} ms ({}+ modelos disponíveis).",
                    meta.short_label,
                    detected.len()
                )
            };
            ProviderTestResult {
                ok: true,
                provider: provider.to_owned(),
                status_code: status.as_u16(),
                latency_ms,
                endpoint_host,
                models_detected: detected,
                message,
            }
        }
        Err(error) => ProviderTestResult {
            ok: false,
            provider: provider.to_owned(),
            status_code: 0,
            latency_ms: elapsed_ms(started),
            endpoint_host,
            models_detected: Vec::new(),
            message: format_provider_network_error(&error, meta.short_label),
        },
    }
}

/// `normalizedUrl.replace(/\/v1$/i, '')`.
fn normalized_without_v1(url: &str) -> String {
    let trimmed = url.trim_end_matches('/');
    if trimmed.len() >= 3 && trimmed[trimmed.len() - 3..].eq_ignore_ascii_case("/v1") {
        trimmed[..trimmed.len() - 3].to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Resultado de `probeProviderModelSupport`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderModelProbeResult {
    pub verdict: &'static str,
    pub status_code: u16,
    pub latency_ms: u64,
    pub message: String,
}

impl ProviderModelProbeResult {
    /// Objeto na ordem do Node.
    pub fn to_json(&self) -> Value {
        json!({
            "verdict": self.verdict,
            "status_code": self.status_code,
            "latency_ms": self.latency_ms,
            "message": self.message,
        })
    }
}

/// `classifyModelProbeOutcome(status, bodyText)`.
pub fn classify_model_probe_outcome(status: u16, body_text: &str) -> &'static str {
    if (200..300).contains(&status) {
        return "supported";
    }
    if status == 404 || status == 410 {
        return "unsupported";
    }
    let pattern = regex::Regex::new(
        r"(?i)model[^.]{0,60}(not found|not exist|does not exist|unavailable|decommissioned|deprecated|unsupported|invalid|unknown|no longer)|no such model|not a valid model|unsupported model|end[- ]of[- ]life|has been deprecated|has been decommissioned|was retired",
    )
    .expect("regex do classificador compila");
    if pattern.is_match(body_text) {
        "unsupported"
    } else {
        "unknown"
    }
}

/// `probeProviderModelSupport`: completion mínima (`max_tokens: 1`) para saber
/// se o modelo default escolhido responde.
pub async fn probe_provider_model_support(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    let model = calmon_storage::js_trim(model).to_owned();
    let api_key = calmon_storage::js_trim(api_key).to_owned();
    if model.is_empty() {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Nenhum modelo informado para o teste rápido.".to_owned(),
        };
    }
    if api_key.is_empty() {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Sem chave de API para testar o modelo.".to_owned(),
        };
    }
    if external_provider(provider).is_none() {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Endpoint inválido.".to_owned(),
        };
    }
    let normalized = match validate_provider_base_url(provider, base_url.unwrap_or("")) {
        Ok(normalized) => normalized,
        Err(error) => {
            return ProviderModelProbeResult {
                verdict: "unknown",
                status_code: 0,
                latency_ms: 0,
                message: error.to_owned(),
            }
        }
    };
    probe_model_endpoint(client, provider, &api_key, &normalized, &model, timeout_ms).await
}

/// Confirma streaming real: exige Content-Type SSE e recebimento de ao
/// menos um chunk. Só envia uma mensagem sintética e não registra seu conteúdo.
pub async fn probe_provider_streaming_support(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    let model = calmon_storage::js_trim(model).to_owned();
    let api_key = calmon_storage::js_trim(api_key).to_owned();
    let Some(meta) = external_provider(provider) else {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Provedor inválido para probe de streaming.".to_owned(),
        };
    };
    if model.is_empty() || api_key.is_empty() {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Modelo ou credencial ausente para probe de streaming.".to_owned(),
        };
    }
    let normalized = match validate_provider_base_url(provider, base_url.unwrap_or("")) {
        Ok(value) => value,
        Err(error) => {
            return ProviderModelProbeResult {
                verdict: "unknown",
                status_code: 0,
                latency_ms: 0,
                message: error.to_owned(),
            }
        }
    };
    let timeout = timeout_ms
        .unwrap_or(MODEL_PROBE_TIMEOUT_MS)
        .clamp(1_000, 10_000);
    let anthropic = meta.protocol == "anthropic";
    let endpoint = if anthropic {
        format!("{}/v1/messages", normalized_without_v1(&normalized))
    } else {
        format!("{normalized}/chat/completions")
    };
    let body = if anthropic {
        json!({
            "model": model,
            "max_tokens": 4,
            "stream": true,
            "messages": [{ "role": "user", "content": "Responda apenas OK." }],
        })
    } else {
        json!({
            "model": model,
            "max_tokens": 4,
            "stream": true,
            "messages": [{ "role": "user", "content": "Responda apenas OK." }],
        })
    };
    let started = Instant::now();
    let mut request = client
        .post(endpoint)
        .timeout(Duration::from_millis(timeout))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .header(reqwest::header::USER_AGENT, PROVIDER_USER_AGENT)
        .json(&body);
    request = if anthropic {
        request
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
    } else {
        request.bearer_auth(&api_key)
    };
    match request.send().await {
        Ok(mut response) => {
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return ProviderModelProbeResult {
                    verdict: "unknown",
                    status_code: status,
                    latency_ms: elapsed_ms(started),
                    message: format!("HTTP {status}; streaming não confirmado."),
                };
            }
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !content_type.contains("text/event-stream") {
                return ProviderModelProbeResult {
                    verdict: "unknown",
                    status_code: status,
                    latency_ms: elapsed_ms(started),
                    message: "O endpoint respondeu sem Content-Type text/event-stream.".to_owned(),
                };
            }
            let received_chunk = tokio::time::timeout(Duration::from_millis(timeout), async {
                let mut buffered = Vec::new();
                loop {
                    match response.chunk().await {
                        Ok(Some(chunk)) if !chunk.is_empty() => {
                            buffered.extend_from_slice(&chunk);
                            if buffered.windows(5).any(|window| window == b"data:") {
                                return Ok::<bool, reqwest::Error>(true);
                            }
                            if buffered.len() >= 8 * 1024 {
                                return Ok(false);
                            }
                        }
                        Ok(Some(_)) => continue,
                        Ok(None) => return Ok(false),
                        Err(error) => return Err(error),
                    }
                }
            })
            .await;
            let supported = matches!(received_chunk, Ok(Ok(true)));
            ProviderModelProbeResult {
                verdict: if supported { "supported" } else { "unknown" },
                status_code: status,
                latency_ms: elapsed_ms(started),
                message: if supported {
                    "SSE confirmado: Content-Type e primeiro chunk recebidos.".to_owned()
                } else {
                    "SSE anunciado, mas não foi possível confirmar o primeiro chunk.".to_owned()
                },
            }
        }
        Err(error) => ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: elapsed_ms(started),
            message: format_provider_network_error(&error, meta.short_label),
        },
    }
}

#[derive(Clone, Copy)]
enum ModelCapabilityProbe {
    Tools,
    StructuredOutput,
    Vision,
}

impl ModelCapabilityProbe {
    fn name(self) -> &'static str {
        match self {
            Self::Tools => "tools",
            Self::StructuredOutput => "structured_output",
            Self::Vision => "vision",
        }
    }

    fn request_body(self, model: &str, anthropic: bool) -> Value {
        let base = json!({
            "model": model,
            "stream": false,
            "max_tokens": 48
        });
        let mut body = base;
        match self {
            Self::Tools => {
                body["messages"] = json!([{
                    "role": "user",
                    "content": "Solicite a ferramenta calmon_probe_echo com probe_value igual a CALMON_TOOL_PROBE_OK. Não responda em texto."
                }]);
                if anthropic {
                    body["tools"] = json!([{
                        "name": "calmon_probe_echo",
                        "description": "Probe sintético de compatibilidade. Não execute ações externas.",
                        "input_schema": {
                            "type": "object",
                            "properties": {
                                "probe_value": {
                                    "type": "string",
                                    "enum": ["CALMON_TOOL_PROBE_OK"]
                                }
                            },
                            "required": ["probe_value"],
                            "additionalProperties": false
                        }
                    }]);
                    body["tool_choice"] = json!({
                        "type": "tool",
                        "name": "calmon_probe_echo"
                    });
                } else {
                    body["tools"] = json!([{
                        "type": "function",
                        "function": {
                            "name": "calmon_probe_echo",
                            "description": "Probe sintético de compatibilidade. Não execute ações externas.",
                            "parameters": {
                                "type": "object",
                                "properties": {
                                    "probe_value": {
                                        "type": "string",
                                        "enum": ["CALMON_TOOL_PROBE_OK"]
                                    }
                                },
                                "required": ["probe_value"],
                                "additionalProperties": false
                            }
                        }
                    }]);
                    body["tool_choice"] = json!({
                        "type": "function",
                        "function": { "name": "calmon_probe_echo" }
                    });
                }
            }
            Self::StructuredOutput => {
                body["messages"] = json!([{
                    "role": "user",
                    "content": "Retorne o objeto JSON exigido pelo schema, com probe igual a CALMON_JSON_PROBE_OK."
                }]);
                body["response_format"] = json!({
                    "type": "json_schema",
                    "json_schema": {
                        "name": "calmon_capability_probe",
                        "strict": true,
                        "schema": {
                            "type": "object",
                            "properties": {
                                "probe": {
                                    "type": "string",
                                    "enum": ["CALMON_JSON_PROBE_OK"]
                                }
                            },
                            "required": ["probe"],
                            "additionalProperties": false
                        }
                    }
                });
            }
            Self::Vision => {
                if anthropic {
                    body["messages"] = json!([{
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": "Observe a imagem anexada. Se o quadrado central for laranja, responda exatamente ORANGE. Caso contrário, responda UNKNOWN."
                            },
                            {
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": "image/png",
                                    "data": "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYElEQVR42u3asQoAIAhAwYz+O/pyG1ujRYJ7s4MHjkZmtp/r7fMAAAAAAAAAKhtXUyvKFpzphAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATuHpDwAAAAAAAOC9DeRcCHsBAU8xAAAAAElFTkSuQmCC"
                                }
                            }
                        ]
                    }]);
                } else {
                    body["messages"] = json!([{
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": "Observe a imagem anexada. Se o quadrado central for laranja, responda exatamente ORANGE. Caso contrário, responda UNKNOWN."
                            },
                            {
                                "type": "image_url",
                                "image_url": {
                                    "url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYElEQVR42u3asQoAIAhAwYz+O/pyG1ujRYJ7s4MHjkZmtp/r7fMAAAAAAAAAKhtXUyvKFpzphAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATuHpDwAAAAAAAOC9DeRcCHsBAU8xAAAAAElFTkSuQmCC"
                                }
                            }
                        ]
                    }]);
                }
            }
        }
        body
    }

    fn response_valid(self, response: &Value, anthropic: bool) -> bool {
        if anthropic {
            let blocks = response.get("content").and_then(Value::as_array);
            return match self {
                Self::Tools => blocks.into_iter().flatten().any(|block| {
                    block.get("type").and_then(Value::as_str) == Some("tool_use")
                        && block.get("name").and_then(Value::as_str) == Some("calmon_probe_echo")
                        && block
                            .get("input")
                            .and_then(|input| input.get("probe_value"))
                            .and_then(Value::as_str)
                            == Some("CALMON_TOOL_PROBE_OK")
                }),
                Self::Vision => blocks.into_iter().flatten().any(|block| {
                    block.get("type").and_then(Value::as_str) == Some("text")
                        && block
                            .get("text")
                            .and_then(Value::as_str)
                            .is_some_and(|text| text.trim().eq_ignore_ascii_case("ORANGE"))
                }),
                Self::StructuredOutput => false,
            };
        }
        let Some(message) = response
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.get("message"))
        else {
            return false;
        };
        match self {
            Self::Tools => message
                .get("tool_calls")
                .and_then(Value::as_array)
                .and_then(|calls| calls.first())
                .is_some_and(|call| {
                    call.get("function")
                        .and_then(|function| function.get("name"))
                        .and_then(Value::as_str)
                        == Some("calmon_probe_echo")
                        && call
                            .get("function")
                            .and_then(|function| function.get("arguments"))
                            .and_then(Value::as_str)
                            .and_then(|arguments| serde_json::from_str::<Value>(arguments).ok())
                            .is_some_and(|arguments| {
                                arguments.get("probe_value").and_then(Value::as_str)
                                    == Some("CALMON_TOOL_PROBE_OK")
                            })
                }),
            Self::StructuredOutput => message
                .get("content")
                .and_then(Value::as_str)
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .is_some_and(|value| {
                    value.get("probe").and_then(Value::as_str) == Some("CALMON_JSON_PROBE_OK")
                }),
            Self::Vision => message
                .get("content")
                .and_then(Value::as_str)
                .is_some_and(|text| text.trim().eq_ignore_ascii_case("ORANGE")),
        }
    }
}

/// Executa um probe sintético de capacidade num endpoint OpenAI-compatible ou Anthropic.
/// Só confirma suporte quando a resposta contém a estrutura esperada; erros
/// genéricos, incompatibilidade de protocolo e resultados ambíguos ficam unknown.
async fn probe_openai_model_capability(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
    capability: ModelCapabilityProbe,
) -> ProviderModelProbeResult {
    let model = calmon_storage::js_trim(model).to_owned();
    let api_key = calmon_storage::js_trim(api_key).to_owned();
    let Some(meta) = external_provider(provider) else {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Provedor inválido para probe de capacidade.".to_owned(),
        };
    };
    let anthropic = meta.protocol == "anthropic";
    if meta.protocol != "openai_compatible"
        && !(anthropic && !matches!(capability, ModelCapabilityProbe::StructuredOutput))
    {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: format!(
                "Probe {} ainda não possui adaptador para este protocolo.",
                capability.name()
            ),
        };
    }
    if model.is_empty() || api_key.is_empty() {
        return ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: 0,
            message: "Modelo ou credencial ausente para probe de capacidade.".to_owned(),
        };
    }
    let normalized = match validate_provider_base_url(provider, base_url.unwrap_or("")) {
        Ok(value) => value,
        Err(error) => {
            return ProviderModelProbeResult {
                verdict: "unknown",
                status_code: 0,
                latency_ms: 0,
                message: error.to_owned(),
            }
        }
    };
    let timeout = timeout_ms
        .unwrap_or(MODEL_PROBE_TIMEOUT_MS)
        .clamp(1_000, 10_000);
    let started = Instant::now();
    let endpoint = if anthropic {
        format!("{}/v1/messages", normalized_without_v1(&normalized))
    } else {
        format!("{normalized}/chat/completions")
    };
    let mut request = client
        .post(endpoint)
        .timeout(Duration::from_millis(timeout))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, PROVIDER_USER_AGENT)
        .json(&capability.request_body(&model, anthropic));
    request = if anthropic {
        request
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
    } else {
        request.bearer_auth(&api_key)
    };
    match request.send().await {
        Ok(response) => {
            let status = response.status().as_u16();
            let body = response.text().await.unwrap_or_default();
            let parsed = serde_json::from_str::<Value>(&body).ok();
            let supported = (200..300).contains(&status)
                && parsed
                    .as_ref()
                    .is_some_and(|value| capability.response_valid(value, anthropic));
            let unsupported_hint = parsed
                .as_ref()
                .and_then(|value| {
                    value
                        .get("error")
                        .and_then(|error| error.get("message"))
                        .or_else(|| value.get("message"))
                        .and_then(Value::as_str)
                })
                .unwrap_or("")
                .to_ascii_lowercase();
            let explicitly_rejected = [400, 404, 422].contains(&status)
                && (unsupported_hint.contains("not support")
                    || unsupported_hint.contains("unsupported")
                    || unsupported_hint.contains("does not support")
                    || unsupported_hint.contains("response_format")
                    || unsupported_hint.contains("tool_choice")
                    || unsupported_hint.contains("image")
                    || unsupported_hint.contains("vision"));
            ProviderModelProbeResult {
                verdict: if supported {
                    "supported"
                } else if explicitly_rejected {
                    "unsupported"
                } else {
                    "unknown"
                },
                status_code: status,
                latency_ms: elapsed_ms(started),
                message: if supported {
                    format!(
                        "{} confirmado por resposta sintética válida.",
                        capability.name()
                    )
                } else if explicitly_rejected {
                    format!(
                        "O endpoint rejeitou explicitamente o recurso {}.",
                        capability.name()
                    )
                } else {
                    format!(
                        "{} não confirmado; resposta ambígua ou formato inesperado.",
                        capability.name()
                    )
                },
            }
        }
        Err(error) => ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: elapsed_ms(started),
            message: format_provider_network_error(&error, meta.short_label),
        },
    }
}

pub async fn probe_provider_tools_support(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    probe_openai_model_capability(
        client,
        provider,
        api_key,
        base_url,
        model,
        timeout_ms,
        ModelCapabilityProbe::Tools,
    )
    .await
}

pub async fn probe_provider_structured_output_support(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    probe_openai_model_capability(
        client,
        provider,
        api_key,
        base_url,
        model,
        timeout_ms,
        ModelCapabilityProbe::StructuredOutput,
    )
    .await
}

pub async fn probe_provider_vision_support(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    base_url: Option<&str>,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    probe_openai_model_capability(
        client,
        provider,
        api_key,
        base_url,
        model,
        timeout_ms,
        ModelCapabilityProbe::Vision,
    )
    .await
}

/// Parte HTTP de `probeProviderModelSupport` sobre uma URL já validada.
async fn probe_model_endpoint(
    client: &reqwest::Client,
    provider: &str,
    api_key: &str,
    normalized_url: &str,
    model: &str,
    timeout_ms: Option<u64>,
) -> ProviderModelProbeResult {
    let meta = external_provider(provider).expect("provedor tem metadados");
    let timeout = timeout_ms
        .unwrap_or(MODEL_PROBE_TIMEOUT_MS)
        .clamp(1_000, 10_000);
    let anthropic = meta.protocol == "anthropic";
    let endpoint = if anthropic {
        format!("{}/v1/messages", normalized_without_v1(normalized_url))
    } else {
        format!("{normalized_url}/chat/completions")
    };
    let body = if anthropic {
        json!({
            "model": model,
            "max_tokens": 1,
            "messages": [{ "role": "user", "content": "ping" }],
        })
    } else {
        json!({
            "model": model,
            "max_tokens": 1,
            "stream": false,
            "messages": [{ "role": "user", "content": "ping" }],
        })
    };

    let started = Instant::now();
    let mut request = client
        .post(endpoint)
        .timeout(Duration::from_millis(timeout))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::USER_AGENT, PROVIDER_USER_AGENT)
        .json(&body);
    request = if anthropic {
        request
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
    } else {
        request
            .header(reqwest::header::ACCEPT, "application/json")
            .bearer_auth(api_key)
    };

    match request.send().await {
        Ok(response) => {
            let status = response.status().as_u16();
            let body_text = response.text().await.unwrap_or_default();
            let latency_ms = elapsed_ms(started);
            let mut detail = format!("HTTP {status}");
            if let Ok(parsed) = serde_json::from_str::<Value>(&body_text) {
                let raw = parsed
                    .get("error")
                    .and_then(|error| error.get("message"))
                    .or_else(|| parsed.get("message"));
                if let Some(raw) = raw.filter(|value| !value.is_null()) {
                    let message = match raw {
                        Value::String(text) => text.clone(),
                        other => other.to_string(),
                    };
                    let masked = message.replace(api_key, "[chave oculta]");
                    detail = format!("{detail}: {}", js_slice(&masked, 180));
                }
            }
            ProviderModelProbeResult {
                verdict: classify_model_probe_outcome(status, &body_text),
                status_code: status,
                latency_ms,
                message: detail,
            }
        }
        Err(error) => ProviderModelProbeResult {
            verdict: "unknown",
            status_code: 0,
            latency_ms: elapsed_ms(started),
            message: format_provider_network_error(&error, meta.short_label),
        },
    }
}

/// Resultado de `testGeminiServerConnection` (campos na ordem do Node).
pub async fn test_gemini_server_connection(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    timeout_ms: u64,
) -> Value {
    let checked_at = now_iso();
    let endpoint_host = url_host(base_url);
    let api_key = calmon_storage::js_trim(api_key).to_owned();
    if api_key.is_empty() {
        return json!({
            "configured": false,
            "ok": false,
            "status_code": 0,
            "latency_ms": 0,
            "endpoint_host": endpoint_host,
            "model": GEMINI_PROBE_MODEL,
            "checked_at": checked_at,
            "message": "GEMINI_API_KEY não configurada no ambiente do servidor.",
        });
    }

    let started = Instant::now();
    let url = format!(
        "{}/v1beta/models?pageSize=1",
        base_url.trim_end_matches('/')
    );
    match client
        .get(url)
        .timeout(Duration::from_millis(timeout_ms))
        .header(reqwest::header::ACCEPT, "application/json")
        .header("x-goog-api-key", &api_key)
        .header(reqwest::header::USER_AGENT, PROVIDER_USER_AGENT)
        .send()
        .await
    {
        Ok(response) => {
            let latency_ms = elapsed_ms(started);
            let status = response.status().as_u16();
            if !response.status().is_success() {
                return json!({
                    "configured": true,
                    "ok": false,
                    "status_code": status,
                    "latency_ms": latency_ms,
                    "endpoint_host": endpoint_host,
                    "model": GEMINI_PROBE_MODEL,
                    "checked_at": checked_at,
                    "message": format!("Google Gemini respondeu HTTP {status} em {latency_ms} ms."),
                });
            }
            json!({
                "configured": true,
                "ok": true,
                "status_code": status,
                "latency_ms": latency_ms,
                "endpoint_host": endpoint_host,
                "model": GEMINI_PROBE_MODEL,
                "checked_at": checked_at,
                "message": format!("Google Gemini operacional em {latency_ms} ms."),
            })
        }
        Err(error) => json!({
            "configured": true,
            "ok": false,
            "status_code": 0,
            "latency_ms": elapsed_ms(started),
            "endpoint_host": endpoint_host,
            "model": GEMINI_PROBE_MODEL,
            "checked_at": checked_at,
            "message": format_provider_network_error(&error, "Google Gemini"),
        }),
    }
}

/// Modelo local devolvido por `GET {ollama}/api/tags`.
#[derive(Debug, Clone, PartialEq)]
pub struct OllamaLocalModel {
    pub name: String,
    pub size: f64,
    pub modified_at: String,
    pub family: String,
    pub parameter_size: String,
}

impl OllamaLocalModel {
    /// Objeto na ordem do Node (`fetchOllamaLocalModels`).
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "size": calmon_contracts::JsNumber(self.size),
            "modified_at": self.modified_at,
            "family": self.family,
            "parameter_size": self.parameter_size,
        })
    }
}

/// Resultado de `fetchOllamaLocalModels`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OllamaProbe {
    pub reachable: bool,
    pub latency_ms: u64,
    pub models: Vec<OllamaLocalModel>,
    pub error: Option<String>,
}

impl OllamaProbe {
    /// Objeto na ordem do Node (`error` só quando presente).
    pub fn to_json(&self) -> Value {
        let mut payload = json!({
            "reachable": self.reachable,
            "latencyMs": self.latency_ms,
            "models": self.models.iter().map(OllamaLocalModel::to_json).collect::<Vec<_>>(),
        });
        if let Some(error) = &self.error {
            payload
                .as_object_mut()
                .expect("objeto")
                .insert("error".to_owned(), Value::String(error.clone()));
        }
        payload
    }
}

/// `fetchOllamaLocalModels(ollamaBaseUrl)` com timeout de 6 s.
pub async fn fetch_ollama_local_models(
    client: &reqwest::Client,
    ollama_base_url: &str,
) -> OllamaProbe {
    let started = Instant::now();
    let base = {
        let raw = ollama_base_url.trim_end_matches('/');
        if raw.is_empty() {
            "http://127.0.0.1:11434"
        } else {
            raw
        }
    };
    match client
        .get(format!("{base}/api/tags"))
        .timeout(Duration::from_millis(OLLAMA_PROBE_TIMEOUT_MS))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(response) => {
            if !response.status().is_success() {
                return OllamaProbe {
                    reachable: false,
                    latency_ms: elapsed_ms(started),
                    models: Vec::new(),
                    error: Some(format!("HTTP {}", response.status().as_u16())),
                };
            }
            let payload: Value = match response.json().await {
                Ok(payload) => payload,
                Err(error) => {
                    return OllamaProbe {
                        reachable: false,
                        latency_ms: elapsed_ms(started),
                        models: Vec::new(),
                        error: Some(js_slice(&error.to_string(), 160)),
                    }
                }
            };
            let models = payload
                .get("models")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .map(|model| OllamaLocalModel {
                            name: {
                                let name = text_field(model, "name");
                                if name.is_empty() {
                                    text_field(model, "model")
                                } else {
                                    name
                                }
                            },
                            size: model
                                .get("size")
                                .and_then(Value::as_f64)
                                .filter(|value| value.is_finite())
                                .unwrap_or(0.0),
                            modified_at: {
                                let raw = text_field(model, "modified_at");
                                if raw.is_empty() {
                                    now_iso()
                                } else {
                                    raw
                                }
                            },
                            family: {
                                let family = model
                                    .get("details")
                                    .map(|details| text_field(details, "family"))
                                    .unwrap_or_default();
                                if family.is_empty() {
                                    "ollama".to_owned()
                                } else {
                                    family
                                }
                            },
                            parameter_size: model
                                .get("details")
                                .map(|details| text_field(details, "parameter_size"))
                                .unwrap_or_default(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            OllamaProbe {
                reachable: true,
                latency_ms: elapsed_ms(started),
                models,
                error: None,
            }
        }
        Err(error) => OllamaProbe {
            reachable: false,
            latency_ms: elapsed_ms(started),
            models: Vec::new(),
            error: Some(if error.is_timeout() {
                "Timeout ao contactar nó Ollama local".to_owned()
            } else {
                js_slice(&error.to_string(), 160)
            }),
        },
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::extract::State;
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use axum::routing::any;
    use axum::{Json, Router};
    use serde_json::{json, Value};

    use super::*;

    /// Servidor HTTP falso: responde o script por caminho e registra as
    /// requisições (método, caminho, headers e corpo).
    #[derive(Clone, Default)]
    struct FakeProvider {
        requests: Arc<Mutex<Vec<RecordedRequest>>>,
    }

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        method: String,
        path: String,
        authorization: Option<String>,
    }

    async fn start_fake(routes: Vec<(&'static str, StatusCode, Value)>) -> (String, FakeProvider) {
        let fake = FakeProvider::default();
        let scripted: Arc<Vec<(&'static str, StatusCode, Value)>> = Arc::new(routes);
        let app = Router::new()
            .fallback(any(handle_fake))
            .with_state((fake.clone(), scripted));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), fake)
    }

    async fn handle_fake(
        State((fake, scripted)): State<(FakeProvider, Arc<Vec<(&'static str, StatusCode, Value)>>)>,
        request: axum::extract::Request,
    ) -> Response {
        let method = request.method().to_string();
        let path = request.uri().path().to_owned();
        let authorization = request
            .headers()
            .get(reqwest::header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        fake.requests.lock().unwrap().push(RecordedRequest {
            method,
            path: path.clone(),
            authorization,
        });
        match scripted
            .iter()
            .find(|(route, _, _)| *route == path.as_str())
        {
            Some((_, status, payload)) => (*status, Json(payload.clone())).into_response(),
            None => (
                StatusCode::NOT_FOUND,
                Json(json!({"error": {"message": "sem rota"}})),
            )
                .into_response(),
        }
    }

    #[tokio::test]
    async fn teste_de_provedor_externo_detecta_modelos_unicos_e_ordena() {
        let (base, fake) = start_fake(vec![(
            "/models",
            StatusCode::OK,
            json!({"data": [{"id": "gpt-b"}, {"id": "gpt-a"}, {"id": "gpt-a"}, {"id": " "}]}),
        )])
        .await;
        let client = probe_client().unwrap();
        let result =
            probe_external_endpoint(&client, "custom", "sk-teste", &base, Some(2_000)).await;
        assert!(result.ok);
        assert_eq!(result.status_code, 200);
        assert_eq!(result.models_detected, vec!["gpt-a", "gpt-b"]);
        assert_eq!(
            result.message,
            format!(
                "Conexão autenticada com Custom API em {} ms (2+ modelos disponíveis).",
                result.latency_ms
            )
        );
        let recorded = fake.requests.lock().unwrap().clone();
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].method, "GET");
        assert_eq!(recorded[0].path, "/models");
        assert_eq!(
            recorded[0].authorization.as_deref(),
            Some("Bearer sk-teste")
        );
    }

    #[tokio::test]
    async fn teste_de_provedor_externo_sem_chave_nao_faz_requisicao() {
        let (base, fake) = start_fake(vec![]).await;
        let client = probe_client().unwrap();
        // URL local é recusada pela validação do Node (HTTPS obrigatório).
        let rejected =
            test_external_provider_connection(&client, "custom", "sk-1", Some(&base), None).await;
        assert_eq!(rejected.status_code, 400);
        assert_eq!(
            rejected.message,
            "Por segurança, endpoints de provedores externos devem usar HTTPS."
        );
        // Sem chave: valida a URL default e retorna antes de qualquer requisição.
        let result = test_external_provider_connection(&client, "openai", "  ", None, None).await;
        assert!(!result.ok);
        assert_eq!(result.status_code, 400);
        assert_eq!(result.endpoint_host, "api.openai.com");
        assert_eq!(
            result.message,
            "Informe uma chave de API válida antes de testar a conexão."
        );
        assert!(fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn teste_de_provedor_externo_401_mascara_a_chave() {
        let (base, _fake) = start_fake(vec![(
            "/models",
            StatusCode::UNAUTHORIZED,
            json!({"error": {"message": "invalid key sk-segredo"}}),
        )])
        .await;
        let client = probe_client().unwrap();
        let result =
            probe_external_endpoint(&client, "custom", "sk-segredo", &base, Some(2_000)).await;
        assert!(!result.ok);
        assert_eq!(result.status_code, 401);
        assert_eq!(
            result.message,
            "Credencial recusada por Custom API (HTTP 401: invalid key [chave oculta]). Verifique se a chave está ativa e sem espaços extras."
        );
    }

    #[tokio::test]
    async fn sonda_de_modelo_classifica_os_status() {
        let (base, _fake) = start_fake(vec![(
            "/chat/completions",
            StatusCode::OK,
            json!({"id": "x"}),
        )])
        .await;
        let client = probe_client().unwrap();
        let supported =
            probe_model_endpoint(&client, "custom", "sk-1", &base, "gpt-4o-mini", Some(2_000))
                .await;
        assert_eq!(supported.verdict, "supported");
        assert_eq!(supported.status_code, 200);

        // Sem chave: a URL default valida e a função retorna antes da rede.
        let unknown =
            probe_provider_model_support(&client, "openai", "", None, "gpt-4o-mini", Some(2_000))
                .await;
        assert_eq!(unknown.verdict, "unknown");
        assert_eq!(unknown.message, "Sem chave de API para testar o modelo.");

        let no_model =
            probe_provider_model_support(&client, "custom", "sk-1", Some(&base), "  ", None).await;
        assert_eq!(no_model.verdict, "unknown");
        assert_eq!(
            no_model.message,
            "Nenhum modelo informado para o teste rápido."
        );
    }

    #[test]
    fn classificador_de_modelo_reproduz_o_padrao_do_node() {
        assert_eq!(classify_model_probe_outcome(200, ""), "supported");
        assert_eq!(classify_model_probe_outcome(404, ""), "unsupported");
        assert_eq!(classify_model_probe_outcome(410, ""), "unsupported");
        assert_eq!(
            classify_model_probe_outcome(400, r#"{"error":"model gpt-x not found"}"#),
            "unsupported"
        );
        assert_eq!(
            classify_model_probe_outcome(400, r#"{"error":"This model has been deprecated"}"#),
            "unsupported"
        );
        assert_eq!(
            classify_model_probe_outcome(429, r#"{"error":"rate limit"}"#),
            "unknown"
        );
        assert_eq!(classify_model_probe_outcome(500, "boom"), "unknown");
    }

    #[tokio::test]
    async fn health_do_gemini_sem_chave_e_deterministico() {
        let client = probe_client().unwrap();
        let payload = test_gemini_server_connection(&client, "  ", GEMINI_BASE_URL, 1_000).await;
        assert_eq!(payload["configured"], false);
        assert_eq!(payload["ok"], false);
        assert_eq!(payload["status_code"], 0);
        assert_eq!(payload["latency_ms"], 0);
        assert_eq!(
            payload["endpoint_host"],
            "generativelanguage.googleapis.com"
        );
        assert_eq!(payload["model"], GEMINI_PROBE_MODEL);
        assert_eq!(
            payload["message"],
            "GEMINI_API_KEY não configurada no ambiente do servidor."
        );
    }

    #[tokio::test]
    async fn health_do_gemini_sonda_o_endpoint_e_formata_http() {
        let (base, fake) = start_fake(vec![(
            "/v1beta/models",
            StatusCode::OK,
            json!({"models": []}),
        )])
        .await;
        let client = probe_client().unwrap();
        let payload = test_gemini_server_connection(&client, "AIza-teste", &base, 2_000).await;
        assert_eq!(payload["configured"], true);
        assert_eq!(payload["ok"], true);
        assert_eq!(payload["status_code"], 200);
        assert_eq!(payload["endpoint_host"], url_host(&base));
        assert!(payload["message"]
            .as_str()
            .unwrap()
            .starts_with("Google Gemini operacional em "));
        let recorded = fake.requests.lock().unwrap().clone();
        assert_eq!(recorded[0].path, "/v1beta/models");
        assert_eq!(recorded[0].method, "GET");
    }

    #[tokio::test]
    async fn sonda_do_ollama_le_tags_e_trata_offline() {
        let (base, _fake) = start_fake(vec![(
            "/api/tags",
            StatusCode::OK,
            json!({"models": [
                {"name": "llama3.2:3b", "size": 2019393189.0, "modified_at": "2026-01-01T00:00:00.000Z",
                 "details": {"family": "llama", "parameter_size": "3.2B"}},
                {"model": "sem-nome", "size": 10}
            ]}),
        )])
        .await;
        let client = probe_client().unwrap();
        let probe = fetch_ollama_local_models(&client, &base).await;
        assert!(probe.reachable);
        assert_eq!(probe.models.len(), 2);
        assert_eq!(probe.models[0].name, "llama3.2:3b");
        assert_eq!(probe.models[0].family, "llama");
        assert_eq!(probe.models[0].parameter_size, "3.2B");
        assert_eq!(probe.models[1].name, "sem-nome");
        assert_eq!(probe.models[1].family, "ollama");
        assert_eq!(probe.error, None);

        let offline = fetch_ollama_local_models(&client, "http://127.0.0.1:1").await;
        assert!(!offline.reachable);
        assert!(offline.models.is_empty());
        assert!(offline.error.is_some());
    }

    #[test]
    fn probes_de_capacidade_validam_respostas_openai_e_anthropic() {
        let tools = ModelCapabilityProbe::Tools;
        let tool_response = json!({
            "choices": [{
                "message": {
                    "tool_calls": [{
                        "function": {
                            "name": "calmon_probe_echo",
                            "arguments": json!({ "probe_value": "CALMON_TOOL_PROBE_OK" }).to_string()
                        }
                    }]
                }
            }]
        });
        assert!(tools.response_valid(&tool_response, false));

        let anthropic_tool_response = json!({
            "content": [{
                "type": "tool_use",
                "name": "calmon_probe_echo",
                "input": { "probe_value": "CALMON_TOOL_PROBE_OK" }
            }]
        });
        assert!(tools.response_valid(&anthropic_tool_response, true));

        let structured = ModelCapabilityProbe::StructuredOutput;
        let structured_response = json!({
            "choices": [{
                "message": {
                    "content": json!({ "probe": "CALMON_JSON_PROBE_OK" }).to_string()
                }
            }]
        });
        assert!(structured.response_valid(&structured_response, false));
        assert!(!structured.response_valid(&structured_response, true));

        let vision = ModelCapabilityProbe::Vision;
        let vision_response = json!({
            "choices": [{ "message": { "content": "ORANGE" } }]
        });
        assert!(vision.response_valid(&vision_response, false));
        let anthropic_vision_response = json!({
            "content": [{ "type": "text", "text": "ORANGE" }]
        });
        assert!(vision.response_valid(&anthropic_vision_response, true));
    }

    #[test]
    fn probes_de_capacidade_nao_confirmam_resposta_incorreta() {
        let tools = ModelCapabilityProbe::Tools;
        assert!(!tools.response_valid(
            &json!({
                "choices": [{ "message": { "content": "Posso ajudar." } }]
            }),
            false
        ));
        let structured = ModelCapabilityProbe::StructuredOutput;
        assert!(!structured.response_valid(&json!({
            "choices": [{ "message": { "content": json!({ "probe": "valor_errado" }).to_string() } }]
        }), false));
        let vision = ModelCapabilityProbe::Vision;
        assert!(!vision.response_valid(
            &json!({
                "choices": [{ "message": { "content": "UNKNOWN" } }]
            }),
            false
        ));
    }

    #[test]
    fn host_da_url_e_o_do_new_url() {
        assert_eq!(url_host("https://api.openai.com/v1"), "api.openai.com");
        assert_eq!(url_host("http://127.0.0.1:8080/x"), "127.0.0.1:8080");
        assert_eq!(url_host("nao-e-url"), "");
    }

    #[test]
    fn remove_o_sufixo_v1_do_endpoint_anthropic() {
        assert_eq!(
            normalized_without_v1("https://api.anthropic.com/v1"),
            "https://api.anthropic.com"
        );
        assert_eq!(
            normalized_without_v1("https://api.anthropic.com/V1/"),
            "https://api.anthropic.com"
        );
        assert_eq!(
            normalized_without_v1("https://api.anthropic.com"),
            "https://api.anthropic.com"
        );
    }
}
