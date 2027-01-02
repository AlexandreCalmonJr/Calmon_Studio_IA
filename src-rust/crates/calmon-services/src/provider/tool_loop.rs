//! Loop de ferramentas (agent turn) sobre o stream do provedor.
//!
//! Uma rodada = uma completion em streaming. Se ela termina com `tool_calls`,
//! cada chamada vai para um [`ToolExecutor`] injetado, o resultado entra como
//! mensagem `role: tool` e uma nova rodada é pedida. A última rodada permitida
//! (`max_steps`) é enviada SEM `tools`, obrigando o modelo a responder em texto.
//!
//! Referência de comportamento: o loop OpenAI-compatible de
//! `server/providers/providerEngine.ts`. Nenhuma ferramenta real vive aqui: só
//! o contrato. Os testes usam um executor falso e um servidor SSE falso.
//!
//! ## Segurança
//!
//! - Argumentos de ferramenta são texto opaco: o loop nunca faz `JSON.parse`,
//!   então JSON inválido (ou id ausente) não derruba nada.
//! - Uma falha do executor, ferramenta desconhecida ou chamada sem nome vira
//!   resultado de erro para o modelo; o loop continua.
//! - O módulo não loga nada. Conteúdo de mensagens e resultados nunca sai por
//!   `Debug` de erro: [`ToolLoopError`] só carrega erros do provedor já redigidos.

use std::collections::BTreeMap;
use std::fmt;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use super::client::{ChatMessage, ChatRequest, OpenAiClient, ToolCallRequest};
use super::events::{Completion, StreamEvent, ToolCall, ToolCallDelta, Usage};
use super::{ChatStream, ProviderError};

/// Resultado de uma ferramenta.
///
/// `content` é o que o modelo lê na mensagem `tool`; `is_error` fica para a
/// UI/telemetria do chamador (o protocolo OpenAI não tem campo de erro).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolOutcome {
    pub content: String,
    pub is_error: bool,
}

impl ToolOutcome {
    pub fn success(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: false,
        }
    }

    pub fn failure(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: true,
        }
    }
}

/// Contrato mínimo de execução de ferramentas.
///
/// O loop não conhece nenhuma ferramenta: quem implementa decide o que fazer
/// com `call.name`/`call.arguments`. O futuro precisa ser `Send` para o loop
/// poder rodar dentro de `tokio::spawn`.
pub trait ToolExecutor {
    fn execute(&self, call: ToolCall) -> impl Future<Output = ToolOutcome> + Send;
}

/// Token de cancelamento cooperativo do chamador.
///
/// Clonar compartilha o mesmo sinal. Quando cancelado, o loop abandona o
/// stream em curso (o `Drop` do [`ChatStream`] fecha a conexão) e devolve
/// [`ToolLoopError::Cancelled`].
#[derive(Clone)]
pub struct CancelToken {
    sender: Arc<watch::Sender<bool>>,
    receiver: watch::Receiver<bool>,
}

impl CancelToken {
    pub fn new() -> Self {
        let (sender, receiver) = watch::channel(false);
        Self {
            sender: Arc::new(sender),
            receiver,
        }
    }

    pub fn cancel(&self) {
        self.sender.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.receiver.borrow()
    }

    /// Espera até o token ser cancelado (retorna na hora se já foi).
    pub async fn cancelled(&self) {
        let mut receiver = self.receiver.clone();
        if *receiver.borrow() {
            return;
        }
        while receiver.changed().await.is_ok() {
            if *receiver.borrow() {
                return;
            }
        }
    }
}

impl Default for CancelToken {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for CancelToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CancelToken")
            .field("cancelled", &self.is_cancelled())
            .finish()
    }
}

/// Configuração do loop.
#[derive(Clone)]
pub struct ToolLoopOptions {
    /// Número máximo de rodadas do modelo (mínimo efetivo: 1). Na última,
    /// `tools` não é enviado.
    pub max_steps: usize,
    /// Tempo máximo para consumir uma rodada inteira (stream). `None` desativa.
    pub round_timeout: Option<Duration>,
    /// Cancelamento cooperativo do chamador.
    pub cancel: Option<CancelToken>,
    /// Lista opcional de ferramentas conhecidas. Quando presente, uma chamada
    /// fora dela vira erro para o modelo sem consultar o executor.
    pub known_tools: Option<Vec<String>>,
    /// Recebe cada fragmento de texto do provedor ao vivo (SSE do chat).
    pub on_text: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    /// Provedores alternativos autorizados. Usados apenas se a primeira
    /// abertura de stream falhar transitoriamente, antes de tokens/ferramentas.
    pub fallbacks: Vec<(OpenAiClient, String)>,
}

impl fmt::Debug for ToolLoopOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ToolLoopOptions")
            .field("max_steps", &self.max_steps)
            .field("round_timeout", &self.round_timeout)
            .field("cancel", &self.cancel)
            .field("known_tools", &self.known_tools)
            .field("on_text", &self.on_text.is_some())
            .field("fallback_count", &self.fallbacks.len())
            .finish()
    }
}

impl Default for ToolLoopOptions {
    fn default() -> Self {
        Self {
            max_steps: 8,
            round_timeout: None,
            cancel: None,
            known_tools: None,
            on_text: None,
            fallbacks: Vec::new(),
        }
    }
}

impl ToolLoopOptions {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn max_steps(mut self, max_steps: usize) -> Self {
        self.max_steps = max_steps;
        self
    }

    pub fn round_timeout(mut self, timeout: Duration) -> Self {
        self.round_timeout = Some(timeout);
        self
    }

    pub fn cancel(mut self, token: CancelToken) -> Self {
        self.cancel = Some(token);
        self
    }

    pub fn known_tools<I, S>(mut self, tools: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.known_tools = Some(tools.into_iter().map(Into::into).collect());
        self
    }

    /// Recebe cada fragmento de texto do provedor ao vivo.
    pub fn on_text(mut self, callback: impl Fn(&str) + Send + Sync + 'static) -> Self {
        self.on_text = Some(Arc::new(callback));
        self
    }

    /// Configura alternativas pré-autorizadas para falha transitória antes
    /// do primeiro stream. Cada alternativa inclui seu próprio ID de modelo.
    pub fn fallbacks(mut self, candidates: Vec<(OpenAiClient, String)>) -> Self {
        self.fallbacks = candidates;
        self
    }
}

/// Erro terminal do loop.
#[derive(Debug, thiserror::Error)]
pub enum ToolLoopError {
    /// O provedor falhou antes de a rodada terminar.
    #[error(transparent)]
    Provider(#[from] ProviderError),
    /// O chamador cancelou pelo [`CancelToken`].
    #[error("loop de ferramentas cancelado pelo chamador")]
    Cancelled,
    /// A rodada não terminou dentro de `round_timeout`.
    #[error("timeout de {timeout:?} na rodada {step} do loop de ferramentas")]
    RoundTimeout { step: usize, timeout: Duration },
}

/// Registro de uma ferramenta executada (a mensagem `tool` leva só `content`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolResultRecord {
    pub call: ToolCall,
    pub outcome: ToolOutcome,
}

/// Resultado de uma execução completa do loop.
#[derive(Debug, Clone)]
pub struct ToolLoopResult {
    /// Transcrição completa: mensagens iniciais, assistant com tool_calls,
    /// resultados `tool` e a resposta final do assistant.
    pub messages: Vec<ChatMessage>,
    /// Texto da última rodada (a resposta final).
    pub text: String,
    /// Soma do `usage` de todas as rodadas que o provedor reportou.
    pub usage: Option<Usage>,
    /// Rodadas do modelo efetivamente consumidas.
    pub steps: usize,
    /// Ferramentas executadas (ou sintetizadas como erro), na ordem.
    pub tool_results: Vec<ToolResultRecord>,
    /// Modelo efetivamente usado após eventual failover.
    pub model_used: String,
    /// Indica se uma conexão alternativa assumiu antes do primeiro stream.
    pub fallback_occurred: bool,
    /// Índice da alternativa usada, na lista recebida pelo loop.
    pub fallback_index: Option<usize>,
    /// Modelos que retornaram HTTP 404 antes do primeiro stream.
    pub unavailable_models: Vec<String>,
}

/// Executa o ciclo rodada → ferramentas → rodada até a resposta final,
/// o limite de passos ou um erro/cancelamento.
pub async fn run_tool_loop<E>(
    client: &OpenAiClient,
    mut request: ChatRequest,
    executor: &E,
    options: ToolLoopOptions,
) -> Result<ToolLoopResult, ToolLoopError>
where
    E: ToolExecutor,
{
    let max_steps = options.max_steps.max(1);
    let mut messages = request.messages.clone();
    let mut usage: Option<Usage> = None;
    let mut tool_results = Vec::new();
    let mut text = String::new();
    let mut steps = 0;
    let mut active_client = client.clone();
    let mut model_used = request.model.clone().unwrap_or_default();
    let mut fallback_occurred = false;
    let mut fallback_index = None;
    let mut unavailable_models: Vec<String> = Vec::new();

    for step in 0..max_steps {
        if options
            .cancel
            .as_ref()
            .is_some_and(CancelToken::is_cancelled)
        {
            return Err(ToolLoopError::Cancelled);
        }
        steps = step + 1;
        let is_last = steps == max_steps;

        let mut round_request = request.clone();
        round_request.messages = messages.clone();
        if is_last {
            // Sem tools na última rodada: o modelo é obrigado a responder texto.
            round_request.tools = None;
        }

        let stream = match active_client.stream_chat(round_request.clone()).await {
            Ok(stream) => stream,
            Err(first_error) if step == 0 && retryable_before_stream(&first_error) => {
                if model_unavailable_error(&first_error) && !model_used.is_empty() {
                    unavailable_models.push(model_used.clone());
                }
                let mut last_error = first_error;
                let mut connected = None;
                for (candidate_index, (fallback_client, fallback_model)) in
                    options.fallbacks.iter().enumerate()
                {
                    let fallback_request = round_request.clone().model(fallback_model.clone());
                    match fallback_client.stream_chat(fallback_request).await {
                        Ok(stream) => {
                            active_client = fallback_client.clone();
                            model_used = fallback_model.clone();
                            fallback_occurred = true;
                            fallback_index = Some(candidate_index);
                            request = request.model(fallback_model.clone());
                            connected = Some(stream);
                            break;
                        }
                        Err(error) if retryable_before_stream(&error) => {
                            if model_unavailable_error(&error)
                                && !fallback_model.is_empty()
                                && !unavailable_models.contains(fallback_model)
                            {
                                unavailable_models.push(fallback_model.clone());
                            }
                            last_error = error;
                        }
                        Err(error) => return Err(ToolLoopError::Provider(error)),
                    }
                }
                match connected {
                    Some(stream) => stream,
                    None => return Err(ToolLoopError::Provider(last_error)),
                }
            }
            Err(error) => return Err(ToolLoopError::Provider(error)),
        };
        let round = read_round(
            stream,
            options.cancel.as_ref(),
            options.round_timeout,
            options.on_text.as_ref(),
            steps,
        )
        .await?;
        accumulate_usage(&mut usage, round.usage);
        text = round.text.clone();

        if round.tool_calls.is_empty() || is_last {
            // Chamadas da última rodada não são executadas (não há próxima).
            messages.push(ChatMessage::assistant(round.text));
            break;
        }

        let calls = normalize_calls(steps, &round.tool_calls);
        let requests = calls
            .iter()
            .map(|(call, id)| {
                ToolCallRequest::new(id.clone(), call.name.clone(), call.arguments.clone())
            })
            .collect();
        messages.push(ChatMessage::assistant_with_tool_calls(round.text, requests));

        for (call, id) in calls {
            let outcome = execute_one(
                executor,
                call.clone(),
                options.cancel.as_ref(),
                options.known_tools.as_ref(),
            )
            .await?;
            messages.push(ChatMessage::tool_result(id, outcome.content.clone()));
            tool_results.push(ToolResultRecord { call, outcome });
        }
    }

    Ok(ToolLoopResult {
        messages,
        text,
        usage,
        steps,
        tool_results,
        model_used,
        fallback_occurred,
        fallback_index,
        unavailable_models,
    })
}

/// HTTP 404 indica modelo ou função não liberada para a conta.
fn model_unavailable_error(error: &ProviderError) -> bool {
    matches!(error, ProviderError::Http { status: 404, .. })
}

/// Erros transitórios na abertura HTTP do primeiro stream.
/// Falhas depois das headers chegam como eventos do stream e nunca são repetidas.
fn retryable_before_stream(error: &ProviderError) -> bool {
    match error {
        ProviderError::Network(_) | ProviderError::Timeout(_) => true,
        // 404 em provedor multi-modelo normalmente é modelo/function não
        // disponível na conta: tenta o próximo modelo candidato do cofre.
        ProviderError::Http { status, .. } => {
            *status == 404 || *status == 429 || (500..=599).contains(status)
        }
        ProviderError::InvalidConfig(_)
        | ProviderError::StreamInterrupted(_)
        | ProviderError::Stream(_) => false,
    }
}

/// Estado agregado de uma rodada.
#[derive(Default)]
struct RoundOutput {
    text: String,
    tool_calls: Vec<ToolCall>,
    usage: Option<Usage>,
    deltas: BTreeMap<u32, ToolCallDelta>,
    completed: bool,
}

impl RoundOutput {
    fn finish(&mut self, completion: Completion) {
        self.completed = true;
        self.usage = completion.usage;
        if !completion.tool_calls.is_empty() {
            self.tool_calls = completion.tool_calls;
        } else {
            self.tool_calls = self.calls_from_deltas();
        }
    }

    /// Corpo fechou sem terminal: mantém o que os deltas agregaram.
    fn finish_without_completion(&mut self) {
        if !self.completed {
            self.tool_calls = self.calls_from_deltas();
        }
    }

    fn calls_from_deltas(&self) -> Vec<ToolCall> {
        self.deltas
            .values()
            .filter(|delta| !delta.name.as_deref().unwrap_or("").is_empty())
            .map(|delta| ToolCall {
                id: delta.id.clone(),
                name: delta.name.clone().unwrap_or_default(),
                arguments: delta.arguments.clone(),
            })
            .collect()
    }
}

async fn read_round(
    mut stream: ChatStream,
    cancel: Option<&CancelToken>,
    timeout: Option<Duration>,
    on_text: Option<&Arc<dyn Fn(&str) + Send + Sync>>,
    step: usize,
) -> Result<RoundOutput, ToolLoopError> {
    let read = async {
        let mut output = RoundOutput::default();
        while let Some(event) = stream.recv().await {
            match event {
                StreamEvent::Started { .. } => {}
                StreamEvent::TextDelta(text) => {
                    if let Some(on_text) = on_text {
                        on_text(&text);
                    }
                    output.text.push_str(&text);
                }
                // Raciocínio fica interno: não é logado nem anexado à resposta.
                StreamEvent::ReasoningDelta(_) => {}
                StreamEvent::ToolCallDelta(delta) => {
                    output.deltas.insert(delta.index, delta);
                }
                StreamEvent::Completed(completion) => {
                    output.finish(completion);
                    break;
                }
                StreamEvent::Failed(error) => return Err(ToolLoopError::Provider(error)),
            }
        }
        output.finish_without_completion();
        Ok(output)
    };

    let cancelled = wait_cancel(cancel);
    match timeout {
        Some(limit) => {
            tokio::select! {
                biased;
                _ = cancelled => Err(ToolLoopError::Cancelled),
                result = tokio::time::timeout(limit, read) => match result {
                    Ok(inner) => inner,
                    Err(_) => Err(ToolLoopError::RoundTimeout { step, timeout: limit }),
                },
            }
        }
        None => {
            tokio::select! {
                biased;
                _ = cancelled => Err(ToolLoopError::Cancelled),
                result = read => result,
            }
        }
    }
}

async fn execute_one<E>(
    executor: &E,
    call: ToolCall,
    cancel: Option<&CancelToken>,
    known_tools: Option<&Vec<String>>,
) -> Result<ToolOutcome, ToolLoopError>
where
    E: ToolExecutor,
{
    // Nome vazio: chamada malformada, não chega ao executor.
    if call.name.trim().is_empty() {
        return Ok(ToolOutcome::failure(
            "tool call sem nome; não foi executada",
        ));
    }
    if let Some(known) = known_tools {
        if !known.iter().any(|name| name == &call.name) {
            return Ok(ToolOutcome::failure(format!(
                "ferramenta desconhecida: {}",
                call.name
            )));
        }
    }

    tokio::select! {
        biased;
        _ = wait_cancel(cancel) => Err(ToolLoopError::Cancelled),
        outcome = executor.execute(call) => Ok(outcome),
    }
}

/// Espera o cancelamento; sem token, nunca resolve.
async fn wait_cancel(cancel: Option<&CancelToken>) {
    match cancel {
        Some(token) => token.cancelled().await,
        None => std::future::pending::<()>().await,
    }
}

/// Normaliza ids ausentes (o provedor pode omitir) para a transcrição fechar.
fn normalize_calls(step: usize, calls: &[ToolCall]) -> Vec<(ToolCall, String)> {
    calls
        .iter()
        .enumerate()
        .map(|(index, call)| {
            let id = call
                .id
                .clone()
                .filter(|id| !id.is_empty())
                .unwrap_or_else(|| format!("call_{step}_{index}"));
            (call.clone(), id)
        })
        .collect()
}

fn accumulate_usage(total: &mut Option<Usage>, round: Option<Usage>) {
    let Some(round) = round else {
        return;
    };
    let entry = total.get_or_insert_with(Usage::default);
    entry.prompt_tokens = entry.prompt_tokens.saturating_add(round.prompt_tokens);
    entry.completion_tokens = entry
        .completion_tokens
        .saturating_add(round.completion_tokens);
    entry.total_tokens = entry.total_tokens.saturating_add(round.total_tokens);
}

#[cfg(test)]
mod failover_policy_tests {
    use super::{model_unavailable_error, retryable_before_stream};
    use crate::provider::ProviderError;

    #[test]
    fn failover_somente_para_falhas_transitorias_antes_do_stream() {
        assert!(retryable_before_stream(&ProviderError::Network(
            "connect".into()
        )));
        assert!(retryable_before_stream(&ProviderError::Timeout(
            "headers".into()
        )));
        assert!(retryable_before_stream(&ProviderError::Http {
            status: 429,
            message: "rate limited".into(),
        }));
        assert!(retryable_before_stream(&ProviderError::Http {
            status: 503,
            message: "unavailable".into(),
        }));
        assert!(retryable_before_stream(&ProviderError::Http {
            status: 404,
            message: "model not found for account".into(),
        }));
        assert!(model_unavailable_error(&ProviderError::Http {
            status: 404,
            message: "model not found for account".into(),
        }));
        assert!(!model_unavailable_error(&ProviderError::Http {
            status: 429,
            message: "rate limited".into(),
        }));
        assert!(!retryable_before_stream(&ProviderError::Http {
            status: 400,
            message: "bad request".into(),
        }));
        assert!(!retryable_before_stream(&ProviderError::Http {
            status: 401,
            message: "unauthorized".into(),
        }));
        assert!(!retryable_before_stream(&ProviderError::Http {
            status: 403,
            message: "forbidden".into(),
        }));
        assert!(!retryable_before_stream(&ProviderError::StreamInterrupted(
            "partial stream".into(),
        )));
    }
}
