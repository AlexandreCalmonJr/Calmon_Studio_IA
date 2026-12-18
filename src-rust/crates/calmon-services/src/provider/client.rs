//! Cliente de provedores OpenAI-compatible com streaming SSE.
//!
//! Espelha o caminho `runExternalProviderChat`/`consumeOpenAiSseStream` do
//! Express (`server/providers/providerEngine.ts`), mas com contrato tipado:
//! `stream_chat` devolve um [`ChatStream`] de [`StreamEvent`]s em vez de
//! callbacks.
//!
//! ## Por que canal (e não callback ou `Stream`)
//!
//! O consumidor costuma ser o loop de ferramentas do agente, que precisa
//! parar no meio (`finish_reason: tool_calls`), processar um evento por vez e
//! cancelar quando o cliente HTTP desconectar. Um `tokio::sync::mpsc` com
//! capacidade limitada dá backpressure de graça, o `Drop` do [`ChatStream`]
//! cancela a leitura e fecha a conexão, e não é preciso puxar `futures` para o
//! consumidor. O produtor (task de leitura) só existe enquanto o receptor
//! existir.
//!
//! ## Timeouts
//!
//! - `timeout`: tempo máximo até as headers da resposta;
//! - `idle_timeout`: tempo máximo entre chunks do corpo (inatividade), via
//!   `read_timeout` do reqwest. `0` desativa.
//!
//! A API key nunca aparece em logs, `Debug`, mensagens de erro ou URLs: o
//! header `Authorization` é o único lugar onde ela é escrita, e detalhes
//! devolvidos pelo provedor passam por redaction.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Once;
use std::time::Duration;

use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT,
};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use url::Url;

use super::events::{Completion, StreamEvent, ToolCall, ToolCallDelta, Usage};
use super::sse::{SseDecoder, SseFrame};
use super::ProviderError;

/// Capacidade do canal de eventos: backpressure sem reter o stream inteiro.
const EVENT_CHANNEL_CAPACITY: usize = 32;
/// Teto de leitura do corpo de erro HTTP (nunca logamos o corpo inteiro).
const MAX_ERROR_BODY: usize = 8 * 1024;
/// Teto de caracteres de uma mensagem de erro exposta ao chamador.
const MAX_ERROR_MESSAGE: usize = 300;

/// Cliente reutilizável de um endpoint OpenAI-compatible.
///
/// `Clone` compartilha o pool de conexões do reqwest.
#[derive(Clone)]
pub struct OpenAiClient {
    http: reqwest::Client,
    base_url: String,
    api_key: String,
    default_model: Option<String>,
    request_timeout: Duration,
    extra_headers: HeaderMap,
}

impl fmt::Debug for OpenAiClient {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("OpenAiClient")
            .field("base_url", &self.base_url)
            .field("default_model", &self.default_model)
            .field("api_key", &"<redacted>")
            .field("request_timeout", &self.request_timeout)
            .finish_non_exhaustive()
    }
}

impl OpenAiClient {
    /// Começa a configuração com a base URL (ex.: `https://api.openai.com/v1`)
    /// e a API key do provedor.
    pub fn builder(base_url: impl Into<String>, api_key: impl Into<String>) -> OpenAiClientBuilder {
        OpenAiClientBuilder {
            base_url: base_url.into(),
            api_key: api_key.into(),
            default_model: None,
            request_timeout: Duration::from_secs(60),
            idle_timeout: Duration::from_secs(45),
            headers: Vec::new(),
        }
    }

    /// Abre um stream de chat (`POST {base}/chat/completions`, `stream: true`).
    ///
    /// Erros de conexão, timeout até as headers e respostas não-2xx voltam
    /// como [`ProviderError`] aqui. Erros DEPOIS das headers chegam como
    /// [`StreamEvent::Failed`] dentro do stream.
    pub async fn stream_chat(&self, request: ChatRequest) -> Result<ChatStream, ProviderError> {
        let model = request
            .model
            .clone()
            .or_else(|| self.default_model.clone())
            .map(|model| model.trim().to_owned())
            .filter(|model| !model.is_empty())
            .ok_or_else(|| {
                ProviderError::InvalidConfig(
                    "modelo não definido (builder .model() ou ChatRequest::model)".to_owned(),
                )
            })?;

        let url = format!("{}/chat/completions", self.base_url);
        let body = ChatBody::new(&request, &model);
        let payload = serde_json::to_vec(&body).map_err(|error| {
            ProviderError::InvalidConfig(format!("payload não serializou: {error}"))
        })?;

        let mut builder = self
            .http
            .post(&url)
            .header(AUTHORIZATION, format!("Bearer {}", self.api_key))
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "text/event-stream")
            .header(USER_AGENT, "calmon-ai-hub")
            .body(payload);
        // Headers extras entram DEPOIS dos padrões: o chamador pode
        // sobrescrever Accept/Content-Type (ex.: x-api-key de gateways).
        builder = builder.headers(self.extra_headers.clone());

        let send = builder.send();
        let response = if self.request_timeout.is_zero() {
            send.await
        } else {
            match tokio::time::timeout(self.request_timeout, send).await {
                Ok(response) => response,
                Err(_) => {
                    return Err(ProviderError::Timeout(format!(
                        "sem headers do provedor em {} ms",
                        self.request_timeout.as_millis()
                    )))
                }
            }
        };
        let response = response.map_err(|error| self.transport_error(error))?;

        let status = response.status();
        if !status.is_success() {
            let body = read_error_body(response).await;
            return Err(ProviderError::Http {
                status: status.as_u16(),
                message: extract_error_message(&body, &self.api_key),
            });
        }

        let (sender, receiver) = mpsc::channel(EVENT_CHANNEL_CAPACITY);
        let task = tokio::spawn(pump(response, sender, model, self.api_key.clone()));
        Ok(ChatStream { receiver, task })
    }

    fn transport_error(&self, error: reqwest::Error) -> ProviderError {
        let detail = redact(&error.to_string(), &self.api_key);
        if error.is_timeout() {
            ProviderError::Timeout(detail)
        } else {
            ProviderError::Network(detail)
        }
    }
}

/// Configuração do [`OpenAiClient`].
pub struct OpenAiClientBuilder {
    base_url: String,
    api_key: String,
    default_model: Option<String>,
    request_timeout: Duration,
    idle_timeout: Duration,
    headers: Vec<(String, String)>,
}

impl OpenAiClientBuilder {
    /// Modelo padrão usado quando o [`ChatRequest`] não traz um.
    pub fn model(mut self, model: impl Into<String>) -> Self {
        self.default_model = Some(model.into());
        self
    }

    /// Tempo máximo até as headers da resposta (não vale para o corpo).
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.request_timeout = timeout;
        self
    }

    /// Tempo máximo sem bytes no corpo do stream. `Duration::ZERO` desativa.
    pub fn idle_timeout(mut self, timeout: Duration) -> Self {
        self.idle_timeout = timeout;
        self
    }

    /// Header extra enviado em toda requisição (ex.: `x-title` do OpenRouter).
    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Valida a configuração e instala o provedor criptográfico do rustls.
    pub fn build(self) -> Result<OpenAiClient, ProviderError> {
        let api_key = self.api_key.trim().to_owned();
        if api_key.is_empty() {
            return Err(ProviderError::InvalidConfig("API key vazia".to_owned()));
        }
        let base_url = normalize_base_url(&self.base_url)?;

        let mut extra_headers = HeaderMap::new();
        for (name, value) in &self.headers {
            let header_name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| {
                ProviderError::InvalidConfig(format!("nome de header inválido: {name}"))
            })?;
            let header_value = HeaderValue::from_str(value).map_err(|_| {
                ProviderError::InvalidConfig(format!("valor inválido para o header {name}"))
            })?;
            extra_headers.insert(header_name, header_value);
        }

        // rustls sem provedor embutido: instala o `ring` uma única vez.
        // O aviso de "sem algoritmos pós-quânticos" do rustls é aceito aqui:
        // ring é o provedor disponível no cache do workspace (aws-lc-rs não).
        static INSTALL_CRYPTO_PROVIDER: Once = Once::new();
        INSTALL_CRYPTO_PROVIDER.call_once(|| {
            #[allow(deprecated)]
            let _ = rustls::crypto::ring::default_provider().install_default();
        });

        let mut http = reqwest::Client::builder()
            .connect_timeout(self.request_timeout.min(Duration::from_secs(15)))
            // A key vai num header: um redirect poderia levá-la para outro host.
            .redirect(reqwest::redirect::Policy::none());
        if !self.idle_timeout.is_zero() {
            http = http.read_timeout(self.idle_timeout);
        }
        let http = http.build().map_err(|error| {
            ProviderError::InvalidConfig(format!(
                "não foi possível criar o cliente HTTP: {}",
                redact(&error.to_string(), &api_key)
            ))
        })?;

        Ok(OpenAiClient {
            http,
            base_url,
            api_key,
            default_model: self.default_model,
            request_timeout: self.request_timeout,
            extra_headers,
        })
    }
}

/// Mensagem do histórico enviada ao provedor.
///
/// `tool_calls` (mensagem `assistant`) e `tool_call_id` (mensagem `tool`) só
/// aparecem no loop de ferramentas; mensagens comuns serializam exatamente
/// `{ role, content }`, como antes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    /// Imagens anexadas à mensagem (`image_url` com data URL).
    ///
    /// Vazio na imensa maioria dos casos: aí `content` serializa como string,
    /// exatamente como antes. Com imagens, `content` vira a lista de partes do
    /// provedor (`[{type:"text",...}, {type:"image_url",...}]`), espelhando
    /// `openAiUserContent` de `providerEngine.ts`.
    pub images: Vec<ImageAttachment>,
    pub tool_calls: Option<Vec<ToolCallRequest>>,
    pub tool_call_id: Option<String>,
}

/// Imagem embutida em mensagem de usuário (`mimeType` + base64 cru, sem prefixo).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageAttachment {
    pub mime_type: String,
    pub data_base64: String,
}

impl ImageAttachment {
    pub fn new(mime_type: impl Into<String>, data_base64: impl Into<String>) -> Self {
        Self {
            mime_type: mime_type.into(),
            data_base64: data_base64.into(),
        }
    }

    /// Data URL `data:<mime>;base64,<dados>`, como o Node envia ao provedor.
    pub fn data_url(&self) -> String {
        format!("data:{};base64,{}", self.mime_type, self.data_base64)
    }
}

impl Serialize for ChatMessage {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        // Ordem e chaves iguais ao derive anterior: `{ role, content }` para
        // mensagens comuns; `tool_calls`/`tool_call_id` só quando presentes.
        let mut state = serializer.serialize_struct("ChatMessage", 4)?;
        state.serialize_field("role", &self.role)?;
        if self.images.is_empty() {
            state.serialize_field("content", &self.content)?;
        } else {
            let mut parts = Vec::with_capacity(self.images.len() + 1);
            parts.push(serde_json::json!({ "type": "text", "text": self.content }));
            for image in &self.images {
                parts.push(serde_json::json!({
                    "type": "image_url",
                    "image_url": { "url": image.data_url() },
                }));
            }
            state.serialize_field("content", &parts)?;
        }
        if let Some(tool_calls) = &self.tool_calls {
            state.serialize_field("tool_calls", tool_calls)?;
        }
        if let Some(tool_call_id) = &self.tool_call_id {
            state.serialize_field("tool_call_id", tool_call_id)?;
        }
        state.end()
    }
}

impl ChatMessage {
    pub fn new(role: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: role.into(),
            content: content.into(),
            images: Vec::new(),
            tool_calls: None,
            tool_call_id: None,
        }
    }

    pub fn system(content: impl Into<String>) -> Self {
        Self::new("system", content)
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self::new("user", content)
    }

    /// Mensagem de usuário com imagens anexadas (vira `content` em partes).
    pub fn user_with_images(content: impl Into<String>, images: Vec<ImageAttachment>) -> Self {
        Self {
            images,
            ..Self::user(content)
        }
    }

    pub fn assistant(content: impl Into<String>) -> Self {
        Self::new("assistant", content)
    }

    /// Mensagem `assistant` que pediu uma ou mais ferramentas.
    pub fn assistant_with_tool_calls(
        content: impl Into<String>,
        tool_calls: Vec<ToolCallRequest>,
    ) -> Self {
        Self {
            tool_calls: Some(tool_calls),
            ..Self::assistant(content)
        }
    }

    /// Mensagem `tool` com o resultado de uma ferramenta.
    pub fn tool_result(tool_call_id: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            tool_call_id: Some(tool_call_id.into()),
            ..Self::new("tool", content)
        }
    }
}

/// Tool call no formato de fio da OpenAI, anexada à mensagem `assistant`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolCallRequest {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: ToolCallFunction,
}

impl ToolCallRequest {
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        arguments: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            kind: "function".to_owned(),
            function: ToolCallFunction {
                name: name.into(),
                arguments: arguments.into(),
            },
        }
    }
}

/// Nome e argumentos (JSON cru, como o modelo emitiu) de uma tool call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolCallFunction {
    pub name: String,
    pub arguments: String,
}

/// Declaração de ferramenta (JSON Schema dos parâmetros).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Pedido de completion. O cliente sempre envia `stream: true`.
#[derive(Debug, Clone, Default)]
pub struct ChatRequest {
    pub messages: Vec<ChatMessage>,
    /// Sobrescreve o modelo padrão do cliente.
    pub model: Option<String>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
    pub tools: Option<Vec<ToolSpec>>,
    pub response_format: Option<Value>,
}

impl ChatRequest {
    pub fn new(messages: Vec<ChatMessage>) -> Self {
        Self {
            messages,
            ..Self::default()
        }
    }

    pub fn model(mut self, model: impl Into<String>) -> Self {
        self.model = Some(model.into());
        self
    }

    pub fn temperature(mut self, temperature: f64) -> Self {
        self.temperature = Some(temperature);
        self
    }

    pub fn max_tokens(mut self, max_tokens: u32) -> Self {
        self.max_tokens = Some(max_tokens);
        self
    }

    pub fn tools(mut self, tools: Vec<ToolSpec>) -> Self {
        self.tools = Some(tools);
        self
    }
}

/// Corpo JSON do `POST /chat/completions`.
#[derive(Serialize)]
struct ChatBody<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tools: Option<Vec<OpenAiTool<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_choice: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<&'a Value>,
}

#[derive(Serialize)]
struct OpenAiTool<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    function: OpenAiFunction<'a>,
}

#[derive(Serialize)]
struct OpenAiFunction<'a> {
    name: &'a str,
    description: &'a str,
    parameters: &'a Value,
}

impl<'a> ChatBody<'a> {
    fn new(request: &'a ChatRequest, model: &'a str) -> Self {
        let tools = request.tools.as_ref().map(|tools| {
            tools
                .iter()
                .map(|tool| OpenAiTool {
                    kind: "function",
                    function: OpenAiFunction {
                        name: &tool.name,
                        description: &tool.description,
                        parameters: &tool.parameters,
                    },
                })
                .collect::<Vec<_>>()
        });
        Self {
            model,
            messages: &request.messages,
            stream: true,
            temperature: request.temperature,
            max_tokens: request.max_tokens,
            tool_choice: tools.as_ref().map(|_| "auto"),
            tools,
            response_format: request.response_format.as_ref(),
        }
    }
}

/// Stream tipado de eventos. Terminal em `Completed` ou `Failed`.
///
/// Se o provedor fechar a conexão sem `[DONE]`/`finish_reason` mas já tendo
/// enviado texto, o stream termina em `Completed` com `finish_reason: None`
/// (mesma tolerância do Node). Sem nenhum conteúdo, ou com tool calls
/// pendentes, termina em `Failed(StreamInterrupted)`.
///
/// Descartar o `ChatStream` cancela a leitura e fecha a conexão HTTP.
#[derive(Debug)]
pub struct ChatStream {
    receiver: mpsc::Receiver<StreamEvent>,
    task: JoinHandle<()>,
}

impl ChatStream {
    /// Próximo evento; `None` depois do terminal ou do cancelamento.
    pub async fn recv(&mut self) -> Option<StreamEvent> {
        self.receiver.recv().await
    }

    /// Cancela explicitamente (o mesmo efeito de dropar o stream).
    pub fn cancel(&mut self) {
        self.task.abort();
        self.receiver.close();
    }
}

impl Drop for ChatStream {
    fn drop(&mut self) {
        // Abortar a task derruba a Response e, com ela, a conexão TCP.
        self.task.abort();
    }
}

/// Lê o corpo da resposta e empurra eventos até o canal fechar.
async fn pump(
    mut response: reqwest::Response,
    sender: mpsc::Sender<StreamEvent>,
    model: String,
    api_key: String,
) {
    if sender.send(StreamEvent::Started { model }).await.is_err() {
        return;
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    // Gateway ignorou `stream: true` e devolveu a completion inteira em JSON.
    if content_type.contains("application/json") {
        match response.text().await {
            Ok(text) => {
                let mut state = StreamState::default();
                match handle_full_json(&text, &mut state) {
                    Ok(events) => {
                        for event in events {
                            if sender.send(event).await.is_err() {
                                return;
                            }
                        }
                    }
                    Err(error) => {
                        let _ = sender
                            .send(StreamEvent::Failed(redact_error(error, &api_key)))
                            .await;
                    }
                }
            }
            Err(error) => {
                let _ = sender
                    .send(StreamEvent::Failed(body_error(error, &api_key)))
                    .await;
            }
        }
        return;
    }

    let mut decoder = SseDecoder::new();
    let mut state = StreamState::default();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let keep_reading =
                    send_frames(decoder.feed(&chunk), &mut state, &sender, &api_key).await;
                if !keep_reading || state.done {
                    return;
                }
            }
            Ok(None) => {
                let keep_reading =
                    send_frames(decoder.finish(), &mut state, &sender, &api_key).await;
                if !keep_reading || state.done {
                    return;
                }
                match state.termination() {
                    Some(error) => {
                        let _ = sender
                            .send(StreamEvent::Failed(redact_error(error, &api_key)))
                            .await;
                    }
                    None => {
                        let _ = sender
                            .send(StreamEvent::Completed(state.completion()))
                            .await;
                    }
                }
                return;
            }
            Err(error) => {
                let _ = sender
                    .send(StreamEvent::Failed(body_error(error, &api_key)))
                    .await;
                return;
            }
        }
    }
}

/// Processa frames e envia os eventos; `false` = pare de ler (erro/canal fechado).
async fn send_frames(
    frames: Vec<SseFrame>,
    state: &mut StreamState,
    sender: &mpsc::Sender<StreamEvent>,
    api_key: &str,
) -> bool {
    for frame in frames {
        match handle_frame(frame, state) {
            Ok(events) => {
                for event in events {
                    if sender.send(event).await.is_err() {
                        return false;
                    }
                }
            }
            Err(error) => {
                let _ = sender
                    .send(StreamEvent::Failed(redact_error(error, api_key)))
                    .await;
                return false;
            }
        }
        if state.done {
            return true;
        }
    }
    true
}

/// Estado agregado de um stream (tool calls por index, uso, finish_reason).
#[derive(Debug, Default)]
struct StreamState {
    done: bool,
    finish_reason: Option<String>,
    usage: Option<Usage>,
    content_events: usize,
    reasoning_events: usize,
    tool_calls: BTreeMap<u32, ToolAccumulator>,
}

#[derive(Debug, Default, Clone)]
struct ToolAccumulator {
    id: String,
    name: String,
    arguments: String,
}

impl StreamState {
    fn completion(&self) -> Completion {
        Completion {
            finish_reason: self.finish_reason.clone(),
            usage: self.usage,
            tool_calls: self
                .tool_calls
                .iter()
                .map(|(_, acc)| ToolCall {
                    id: (!acc.id.is_empty()).then(|| acc.id.clone()),
                    name: acc.name.clone(),
                    arguments: acc.arguments.clone(),
                })
                .collect(),
        }
    }

    /// Fim de corpo sem `[DONE]`: decide entre completar e falhar.
    fn termination(&self) -> Option<ProviderError> {
        if self.finish_reason.is_some() {
            return None;
        }
        if !self.tool_calls.is_empty() {
            return Some(ProviderError::StreamInterrupted(
                "tool_calls sem finish_reason; os argumentos podem estar incompletos".to_owned(),
            ));
        }
        if self.content_events == 0 && self.reasoning_events == 0 {
            return Some(ProviderError::StreamInterrupted(
                "o provedor encerrou o stream antes de enviar qualquer conteúdo".to_owned(),
            ));
        }
        None
    }
}

/// Converte um frame SSE em eventos tipados.
fn handle_frame(
    frame: SseFrame,
    state: &mut StreamState,
) -> Result<Vec<StreamEvent>, ProviderError> {
    let payload = frame.data.trim();
    if payload.is_empty() {
        return Ok(Vec::new());
    }
    if payload == "[DONE]" {
        state.done = true;
        return Ok(vec![StreamEvent::Completed(state.completion())]);
    }
    let parsed: Value = match serde_json::from_str(payload) {
        Ok(parsed) => parsed,
        // Linha não-JSON (keep-alive textual): o frame seguinte continua.
        Err(_) => return Ok(Vec::new()),
    };
    if !parsed.is_object() {
        return Ok(Vec::new());
    }

    let event_name = frame.event.as_deref().unwrap_or("");
    let is_error = event_name == "error"
        || parsed.get("error").is_some()
        || parsed.get("type").and_then(Value::as_str) == Some("error")
        || parsed.get("object").and_then(Value::as_str) == Some("error");
    if is_error {
        let detail = error_detail(&parsed).unwrap_or_else(|| "erro no stream".to_owned());
        return Err(ProviderError::Stream(detail));
    }

    let mut events = Vec::new();
    absorb_usage(parsed.get("usage"), state);

    let Some(choice) = parsed
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
    else {
        return Ok(events);
    };
    if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
        if !reason.is_empty() {
            state.finish_reason = Some(reason.to_owned());
        }
    }
    // `delta` é o caminho normal do streaming; `message` cobre gateways que
    // devolvem a mensagem inteira dentro de um frame SSE.
    if let Some(delta) = choice.get("delta") {
        absorb_message(delta, state, &mut events);
    }
    if let Some(message) = choice.get("message") {
        absorb_message(message, state, &mut events);
    }
    Ok(events)
}

/// Completion inteira devolvida como JSON (provedor ignorou `stream: true`).
fn handle_full_json(
    text: &str,
    state: &mut StreamState,
) -> Result<Vec<StreamEvent>, ProviderError> {
    let parsed: Value = serde_json::from_str(text).map_err(|_| {
        ProviderError::StreamInterrupted("resposta JSON inválida do provedor".to_owned())
    })?;
    if parsed.get("error").is_some() {
        return Err(ProviderError::Stream(
            error_detail(&parsed).unwrap_or_else(|| "erro do provedor".to_owned()),
        ));
    }

    let mut events = Vec::new();
    absorb_usage(parsed.get("usage"), state);
    if let Some(choice) = parsed
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
    {
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
            if !reason.is_empty() {
                state.finish_reason = Some(reason.to_owned());
            }
        }
        if let Some(message) = choice.get("message") {
            absorb_message(message, state, &mut events);
        }
    }
    state.done = true;
    events.push(StreamEvent::Completed(state.completion()));
    Ok(events)
}

/// Absorve `delta`/`message`: texto, raciocínio e fragmentos de tool calls.
fn absorb_message(value: &Value, state: &mut StreamState, events: &mut Vec<StreamEvent>) {
    if let Some(reasoning) = value
        .get("reasoning_content")
        .and_then(Value::as_str)
        .or_else(|| value.get("reasoning").and_then(Value::as_str))
    {
        if !reasoning.is_empty() {
            state.reasoning_events += 1;
            events.push(StreamEvent::ReasoningDelta(reasoning.to_owned()));
        }
    }

    let content = content_text(value.get("content"));
    if !content.is_empty() {
        state.content_events += 1;
        events.push(StreamEvent::TextDelta(content));
    }

    if let Some(calls) = value.get("tool_calls").and_then(Value::as_array) {
        for (position, call) in calls.iter().enumerate() {
            let index = call
                .get("index")
                .and_then(Value::as_u64)
                .map(|index| index as u32)
                .unwrap_or(position as u32);
            let entry = state.tool_calls.entry(index).or_default();
            if let Some(id) = call.get("id").and_then(Value::as_str) {
                if !id.is_empty() {
                    entry.id = id.to_owned();
                }
            }
            if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
                entry.name.push_str(name);
            }
            if let Some(arguments) = call.pointer("/function/arguments").and_then(Value::as_str) {
                entry.arguments.push_str(arguments);
            }
            events.push(StreamEvent::ToolCallDelta(ToolCallDelta {
                index,
                id: (!entry.id.is_empty()).then(|| entry.id.clone()),
                name: (!entry.name.is_empty()).then(|| entry.name.clone()),
                arguments: entry.arguments.clone(),
            }));
        }
    }
}

/// `content` pode ser string ou lista de partes (`{type:"text", text}`).
fn content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .map(|part| match part {
                Value::String(text) => text.clone(),
                other => other
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            })
            .collect(),
        _ => String::new(),
    }
}

fn absorb_usage(usage: Option<&Value>, state: &mut StreamState) {
    let Some(usage) = usage.filter(|usage| !usage.is_null()) else {
        return;
    };
    let number = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
    state.usage = Some(Usage {
        prompt_tokens: number("prompt_tokens"),
        completion_tokens: number("completion_tokens"),
        total_tokens: number("total_tokens"),
    });
}

fn error_detail(value: &Value) -> Option<String> {
    value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| value.pointer("/error/type").and_then(Value::as_str))
        .or_else(|| value.get("message").and_then(Value::as_str))
        .or_else(|| value.get("error").and_then(Value::as_str))
        .map(str::to_owned)
}

fn extract_error_message(body: &str, api_key: &str) -> String {
    // Redige ANTES de truncar: um corte no meio da key não pode vazar prefixo.
    let redacted = redact(body, api_key);
    let trimmed = redacted.trim();
    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
        if let Some(detail) = error_detail(&parsed) {
            return truncate(&detail, MAX_ERROR_MESSAGE);
        }
    }
    if trimmed.is_empty() {
        "corpo vazio".to_owned()
    } else {
        truncate(trimmed, MAX_ERROR_MESSAGE)
    }
}

async fn read_error_body(mut response: reqwest::Response) -> String {
    let mut body = Vec::new();
    while body.len() < MAX_ERROR_BODY {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = MAX_ERROR_BODY - body.len();
                body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            _ => break,
        }
    }
    String::from_utf8_lossy(&body).into_owned()
}

/// Remove a API key de qualquer texto que vá para o chamador (nunca logamos).
fn redact(text: &str, api_key: &str) -> String {
    let key = api_key.trim();
    if key.is_empty() {
        return text.to_owned();
    }
    text.replace(key, "[chave oculta]")
}

fn redact_error(error: ProviderError, api_key: &str) -> ProviderError {
    match error {
        ProviderError::InvalidConfig(message) => {
            ProviderError::InvalidConfig(redact(&message, api_key))
        }
        ProviderError::Network(message) => ProviderError::Network(redact(&message, api_key)),
        ProviderError::Timeout(message) => ProviderError::Timeout(redact(&message, api_key)),
        ProviderError::Http { status, message } => ProviderError::Http {
            status,
            message: redact(&message, api_key),
        },
        ProviderError::StreamInterrupted(message) => {
            ProviderError::StreamInterrupted(redact(&message, api_key))
        }
        ProviderError::Stream(message) => ProviderError::Stream(redact(&message, api_key)),
    }
}

fn body_error(error: reqwest::Error, api_key: &str) -> ProviderError {
    let detail = redact(&error.to_string(), api_key);
    if error.is_timeout() {
        ProviderError::Timeout(format!("inatividade no stream do provedor: {detail}"))
    } else {
        ProviderError::Network(detail)
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    let clean = text.trim();
    let mut out: String = clean.chars().take(max_chars).collect();
    if clean.chars().count() > max_chars {
        out.push('…');
    }
    out
}

/// Valida e normaliza a base URL; `http` só é aceito em loopback (testes).
fn normalize_base_url(raw: &str) -> Result<String, ProviderError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ProviderError::InvalidConfig("base URL vazia".to_owned()));
    }
    let url = Url::parse(trimmed)
        .map_err(|_| ProviderError::InvalidConfig(format!("base URL inválida: {trimmed}")))?;
    match url.scheme() {
        "https" => {}
        "http" if is_loopback(&url) => {}
        "http" => {
            return Err(ProviderError::InvalidConfig(
                "http só é permitido para loopback (testes); use https".to_owned(),
            ))
        }
        other => {
            return Err(ProviderError::InvalidConfig(format!(
                "esquema não suportado na base URL: {other}"
            )))
        }
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(ProviderError::InvalidConfig(
            "base URL não pode ter query nem fragmento".to_owned(),
        ));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn is_loopback(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("localhost") | Some("127.0.0.1") | Some("[::1]") | Some("::1")
    )
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_base_url, ChatMessage, ChatRequest, ImageAttachment, OpenAiClient, ProviderError,
    };

    #[test]
    fn mensagem_comum_serializa_como_antes() {
        let plain = serde_json::to_value(ChatMessage::user("oi")).unwrap();
        assert_eq!(
            plain,
            serde_json::json!({ "role": "user", "content": "oi" })
        );
        let tool = serde_json::to_value(ChatMessage::tool_result("call_1", "ok")).unwrap();
        assert_eq!(
            tool,
            serde_json::json!({ "role": "tool", "content": "ok", "tool_call_id": "call_1" })
        );
    }

    #[test]
    fn mensagem_com_imagem_vira_partes_do_provedor() {
        let message = ChatMessage::user_with_images(
            "descreva",
            vec![ImageAttachment::new("image/png", "QUJD")],
        );
        let wire = serde_json::to_value(&message).unwrap();
        assert_eq!(
            wire,
            serde_json::json!({
                "role": "user",
                "content": [
                    { "type": "text", "text": "descreva" },
                    { "type": "image_url", "image_url": { "url": "data:image/png;base64,QUJD" } }
                ]
            })
        );
    }

    #[test]
    fn rejeita_http_fora_de_loopback() {
        let error = OpenAiClient::builder("http://api.example.com/v1", "sk-teste-123456")
            .build()
            .unwrap_err();
        assert!(matches!(error, ProviderError::InvalidConfig(_)));
    }

    #[test]
    fn aceita_http_loopback_e_normaliza_barra_final() {
        assert_eq!(
            normalize_base_url("http://127.0.0.1:8080/v1/").unwrap(),
            "http://127.0.0.1:8080/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com/v1"
        );
    }

    #[test]
    fn debug_nao_expoe_api_key() {
        let client = OpenAiClient::builder("https://api.example.com/v1", "sk-super-secreta-123")
            .build()
            .unwrap();
        let debug = format!("{client:?}");
        assert!(!debug.contains("sk-super-secreta-123"));
        assert!(debug.contains("<redacted>"));
    }

    #[test]
    fn header_invalido_falha_no_build() {
        let error = OpenAiClient::builder("https://api.example.com/v1", "sk-teste-123456")
            .header("nome inválido", "x")
            .build()
            .unwrap_err();
        assert!(matches!(error, ProviderError::InvalidConfig(_)));
    }

    #[tokio::test]
    async fn modelo_ausente_falha_antes_de_rede() {
        let client = OpenAiClient::builder("http://127.0.0.1:9/v1", "sk-teste-123456")
            .build()
            .unwrap();
        let error = client
            .stream_chat(ChatRequest::new(vec![ChatMessage::user("oi")]))
            .await
            .unwrap_err();
        assert!(matches!(error, ProviderError::InvalidConfig(_)));
    }
}
