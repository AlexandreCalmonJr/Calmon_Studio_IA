//! Resposta do assistente via LLM (`server/maestro/assistantLlm.ts`).
//!
//! Porte de `generateAssistantReply` e dos tipos `AssistantLlmResult`: monta a
//! instrução de sistema (nome do assistente, especialista em contexto, plano
//! multi-agente e memória durável), normaliza o histórico, aplica a política de
//! privacidade e roda o loop de ferramentas sobre o provedor OpenAI-compatible
//! injetado. Qualquer falha (provedor ausente, timeout, erro, texto vazio)
//! devolve `None`, para o roteador de regras continuar respondendo.
//!
//! # Origem Node
//!
//! - `assistantLlm.ts`: [`ASSISTANT_LLM_TIMEOUT_MS`], [`AssistantLlmResult`],
//!   [`AssistantToolCall`], [`ToolUnavailableReason`], [`AssistantPrivacyMode`],
//!   [`ToolStepEvent`] e [`generate_assistant_reply`].
//! - `assistantCommandHandler.ts`: política de privacidade do prompt
//!   (`hybrid_redacted` redige PII antes de sair; `air_gapped` bloqueia a nuvem).
//! - `providerEngine.ts`/`hybridAiEngine.ts`: eventos `onToolStep`
//!   (`start` com `Executando <tool>`, `done` com o resumo da execução).
//!
//! # Cadeia portada
//!
//! - [`crate::control_plane::assistant_loop::build_system_instruction`] monta a
//!   instrução base e [`crate::control_plane::assistant_loop::normalize_history`]
//!   normaliza o `body.history` (ambos já portados da mesma origem);
//! - [`crate::control_plane::turn_context::build_turn_context`] fornece o
//!   histórico comprimido, o modelo resolvido e o pacote do agente;
//! - [`crate::control_plane::executor::GatewayExecutor`] executa as ferramentas
//!   no gateway do Control Plane;
//! - [`crate::control_plane::assistant_bridge::describe_output`] resume o
//!   resultado das ferramentas;
//! - [`crate::control_plane::offline_brain::redact_sensitive_pii_for_cloud`]
//!   redige CPF, e-mail, segredo e telefone no modo híbrido.
//!
//! # Diferenças declaradas
//!
//! - O Node escolhe Gemini/Ollama/provedor externo do cofre via `serverState` e
//!   faz fallback de modelo; aqui há um único [`AssistantRuntime`]
//!   (OpenAI-compatible) injetado, sem fallback de provedor. `provider` é o
//!   rótulo informado (padrão `openai-compatible`) e `modelUsed` é o modelo
//!   resolvido do turno (ou o padrão do runtime).
//! - `providerSupportsTools`/`externalToolsEnabled` viram as flags injetadas
//!   [`GenerateAssistantReplyInput::provider_tool_capable`] e
//!   [`GenerateAssistantReplyInput::external_tools_enabled`]; o `toolContext`
//!   do Node vira `gateway` + [`ToolContext`] do Rust, e sem gateway não há
//!   ferramentas.
//! - O timeout total (`AbortSignal.timeout`) é reproduzido com
//!   `tokio::time::timeout` em volta do loop inteiro; o cancelamento do chamador
//!   entra por [`calmon_services::provider::CancelToken`].
//! - `latencyMs` é medido localmente com `Instant` (no Node vem do motor
//!   híbrido).
//! - A privacidade é aplicada dentro desta função: o Node redige apenas o
//!   prompt em `assistantCommandHandler.ts`; aqui o mesmo escudo cobre prompt,
//!   histórico, memória e contexto extra no modo `hybrid_redacted`, e
//!   `air_gapped` devolve `None` antes de qualquer chamada externa
//!   (`cloud_full` envia sem redação). Modo ausente/desconhecido segue o padrão
//!   `hybrid_redacted` do Node.
//! - `buildTurnContext` é puro no Rust (estado do store injetado em
//!   [`BuildTurnContextInput`]): não existe o `try/catch` de fallback nem os
//!   logs `assistant.context_fallback`, `assistant.llm_reply`,
//!   `assistant.llm_fallback` e `assistant.tool_unavailable` do Node.
//! - `ollamaBaseUrl`, `geminiConnected`, `enableWebSearch`, `routingPolicy` e
//!   `fallbackModel` não são modelados (provedor único injetado).
//! - Cortes de texto usam unidades UTF-16
//!   ([`crate::control_plane::domains::text::slice_utf16`]) como
//!   `String.prototype.slice`; o `trim` segue o conjunto de whitespace do
//!   ECMAScript.

use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use calmon_services::provider::{
    run_tool_loop, CancelToken, ChatMessage, ChatRequest, ToolCall, ToolExecutor, ToolLoopOptions,
    ToolOutcome,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::control_plane::assistant_bridge::describe_output;
use crate::control_plane::assistant_loop::{
    build_system_instruction, normalize_history, runtime_model_for, tool_specs,
    AssistantInstructionInput, AssistantRuntime, OrchestrationSummary, MAX_HISTORY_TURNS,
};
use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};
use crate::control_plane::executor::GatewayExecutor;
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::offline_brain::redact_sensitive_pii_for_cloud;
use crate::control_plane::turn_context::{build_turn_context, BuildTurnContextInput};
use crate::control_plane::types::ToolContext;

/// Timeout padrão da resposta do assistente (`ASSISTANT_LLM_TIMEOUT_MS`).
pub const ASSISTANT_LLM_TIMEOUT_MS: u64 = 25_000;

/// Teto do `systemPromptExtra` enviado ao provedor (2.400 unidades UTF-16).
const MAX_SYSTEM_EXTRA_CHARS: usize = 2_400;

/// Teto da memória durável anexada à instrução (1.200 unidades UTF-16).
const MAX_MEMORY_CHARS: usize = 1_200;

/// Por que as ferramentas não foram oferecidas (`ToolUnavailableReason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolUnavailableReason {
    /// O provedor suporta ferramentas, mas a flag de ferramentas externas
    /// está desligada.
    ToolsDisabledByFlag,
    /// O provedor planejado não suporta ferramentas.
    ProviderNotToolCapable,
    /// O agente não autorizou nenhuma ferramenta para este turno.
    AgentPolicyNoTools,
}

/// Ferramenta realmente executada no turno (`toolCallsExecuted` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantToolCall {
    /// Nome da ferramenta como o modelo chamou.
    pub tool: String,
    /// Resumo em português do resultado.
    pub summary: String,
}

/// Resultado de [`generate_assistant_reply`] (`AssistantLlmResult`).
///
/// Campos opcionais são omitidos na serialização, como o `undefined` do Node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantLlmResult {
    /// Texto final do assistente (já aparado).
    pub text: String,
    /// Provedor que respondeu.
    pub provider: String,
    /// Modelo usado.
    pub model_used: String,
    /// Indica se o modelo foi atendido por uma conexão alternativa.
    #[serde(default)]
    pub fallback_occurred: bool,
    /// Latência total do turno em milissegundos.
    pub latency_ms: u64,
    /// Ferramentas realmente executadas pelo gateway neste turno.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<AssistantToolCall>>,
    /// Se o turno recebeu declarações de ferramenta.
    pub tools_enabled: bool,
    /// Por que as ferramentas não foram oferecidas, quando aplicável.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools_unavailable_reason: Option<ToolUnavailableReason>,
}

/// Fase do evento de ferramenta (`onToolStep`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolStepPhase {
    /// A ferramenta começou a executar.
    Start,
    /// A ferramenta terminou.
    Done,
}

/// Evento de ferramenta entregue ao SSE (`onToolStep` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolStepEvent {
    /// Nome da ferramenta.
    pub tool: String,
    /// Fase do ciclo.
    pub phase: ToolStepPhase,
    /// Resumo em português (no `start`, `Executando <tool>`).
    pub summary: String,
}

/// Modo de privacidade do turno (coluna `privacy_mode` da governança).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AssistantPrivacyMode {
    /// Nada sai da máquina: a resposta por LLM é bloqueada.
    AirGapped,
    /// PII é redigida antes de qualquer chamada externa (padrão).
    #[default]
    HybridRedacted,
    /// Envia o texto integral ao provedor.
    CloudFull,
}

impl AssistantPrivacyMode {
    /// Converte o rótulo cru (`air_gapped`/`hybrid_redacted`/`cloud_full`).
    ///
    /// Ausente ou desconhecido cai no padrão `hybrid_redacted`, como
    /// `row?.privacy_mode || 'hybrid_redacted'` no Node.
    pub fn from_label(label: Option<&str>) -> Self {
        match label {
            Some("air_gapped") => Self::AirGapped,
            Some("cloud_full") => Self::CloudFull,
            _ => Self::HybridRedacted,
        }
    }
}

/// Callback de tokens conforme o provedor transmite (`onToken`).
pub type TokenCallback = Arc<dyn Fn(&str) + Send + Sync>;

/// Callback de eventos de ferramenta (`onToolStep`).
pub type ToolStepCallback = Arc<dyn Fn(ToolStepEvent) + Send + Sync>;

/// Entrada de [`generate_assistant_reply`].
///
/// Substitui o `req`/`store`/`serverState` do Node por valores injetados: o
/// runtime do provedor, o gateway do Control Plane, o [`ToolContext`] do turno
/// e, opcionalmente, a entrada já resolvida do contexto do turno.
pub struct GenerateAssistantReplyInput<'a> {
    /// Runtime do provedor; sem ele não há resposta por LLM.
    pub runtime: Option<&'a AssistantRuntime>,
    /// Gateway do Control Plane (o `toolContext` do Node); sem ele, sem tools.
    pub gateway: Option<Arc<ToolGateway>>,
    /// Contexto do turno passado às capacidades.
    pub ctx: ToolContext,
    /// Pedido do usuário.
    pub prompt: &'a str,
    /// Histórico bruto (`body.history`), usado sem contexto de turno.
    pub history: Option<&'a Value>,
    /// Estado do catálogo/store para montar o turno
    /// ([`crate::control_plane::turn_context::build_turn_context`]).
    pub turn_context: Option<&'a BuildTurnContextInput>,
    /// Nome exibido do assistente.
    pub assistant_name: Option<&'a str>,
    /// Especialista em contexto (rótulo curto).
    pub specialist_label_pt: Option<&'a str>,
    /// Plano multi-agente a explicitar na instrução.
    pub orchestration: Option<&'a OrchestrationSummary>,
    /// Resumo durável da sessão para continuidade.
    pub memory_summary: Option<&'a str>,
    /// Contexto adicional (fatos pessoais, pendências).
    pub system_prompt_extra: Option<&'a str>,
    /// `air_gapped` | `hybrid_redacted` | `cloud_full`.
    pub privacy_mode: Option<&'a str>,
    /// Timeout total em ms; zero/ausente usa [`ASSISTANT_LLM_TIMEOUT_MS`].
    pub timeout_ms: Option<u64>,
    /// Cancelamento cooperativo do chamador (`signal` do Node).
    pub cancel: Option<CancelToken>,
    /// Desliga o tool-calling sem remover o gateway (`enableTools !== false`).
    pub enable_tools: bool,
    /// Política fechada de ferramentas/autonomia do agente ativo; ausente mantém
    /// o comportamento genérico dos chamadores que não executam um agente nomeado.
    pub agent_tool_policy: Option<&'a crate::control_plane::agent_tool_policy::AgentToolPolicy>,
    /// Flag `ASSISTANT_EXTERNAL_TOOLS` (tools de provedor externo).
    pub external_tools_enabled: bool,
    /// Se o provedor planejado suporta ferramentas.
    pub provider_tool_capable: bool,
    /// Rótulo do provedor devolvido no resultado.
    pub provider_label: Option<&'a str>,
    /// Recebe os tokens conforme o provedor transmite.
    pub on_token: Option<TokenCallback>,
    /// Recebe os eventos de início/fim de cada ferramenta.
    pub on_tool_step: Option<ToolStepCallback>,
}

impl<'a> GenerateAssistantReplyInput<'a> {
    /// Entrada mínima com os padrões do Node: tools habilitadas na entrada,
    /// provedor tool-capable, sem flag de tools externas.
    pub fn new(runtime: &'a AssistantRuntime, ctx: ToolContext, prompt: &'a str) -> Self {
        Self {
            runtime: Some(runtime),
            gateway: None,
            ctx,
            prompt,
            history: None,
            turn_context: None,
            assistant_name: None,
            specialist_label_pt: None,
            orchestration: None,
            memory_summary: None,
            system_prompt_extra: None,
            privacy_mode: None,
            timeout_ms: None,
            cancel: None,
            enable_tools: true,
            agent_tool_policy: None,
            external_tools_enabled: false,
            provider_tool_capable: true,
            provider_label: None,
            on_token: None,
            on_tool_step: None,
        }
    }
}

/// `String.prototype.trim()` do ECMAScript.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// Gera uma resposta conversacional (`generateAssistantReply`).
///
/// Devolve `None` (fallback gracioso para as regras) quando o prompt está
/// vazio, o modo é `air_gapped`, não há runtime, o provedor falha/estoura o
/// timeout ou a resposta vem vazia.
pub async fn generate_assistant_reply(
    input: GenerateAssistantReplyInput<'_>,
) -> Option<AssistantLlmResult> {
    let prompt = js_trim(input.prompt).to_owned();
    if prompt.is_empty() {
        return None;
    }
    let privacy = AssistantPrivacyMode::from_label(input.privacy_mode);
    // Air-gapped aceita somente identificadores locais do Ollama
    // (mesma convenção usada por resolve_chat_runtime); nunca aceita fallback cloud.
    let runtime = input.runtime?;
    let runtime_is_local = runtime.is_local;
    if privacy == AssistantPrivacyMode::AirGapped && !runtime_is_local {
        return None;
    }
    // Disponibilidade do provedor: no Node é `isAssistantLlmAvailable`;
    // aqui o runtime já foi resolvido pelo HybridRouter/cofre.

    // Modo híbrido: a mesma redação de PII do `assistantCommandHandler.ts`
    // antes de qualquer texto sair para o provedor.
    let prompt = match privacy {
        AssistantPrivacyMode::HybridRedacted => redact_sensitive_pii_for_cloud(&prompt),
        _ => prompt,
    };

    // Contexto unificado (HUD = Chat): o chamador injeta o estado do store e o
    // prompt respondido substitui o da entrada, como o `safePrompt` do Node.
    let turn_context = input.turn_context.map(|raw| {
        let mut resolved = raw.clone();
        resolved.prompt = prompt.clone();
        build_turn_context(&resolved)
    });

    let mut history: Vec<ChatMessage> = match &turn_context {
        Some(built) => built
            .runtime
            .history
            .iter()
            .map(|turn| ChatMessage::new(turn.role.as_str(), turn.content.as_str()))
            .collect(),
        None => normalize_history(input.history.unwrap_or(&Value::Null), MAX_HISTORY_TURNS),
    };
    if privacy == AssistantPrivacyMode::HybridRedacted {
        for message in &mut history {
            message.content = redact_sensitive_pii_for_cloud(&message.content);
        }
    }

    // Plano de ferramentas: o provedor injetado é externo, então a flag decide.
    let tools_requested = input.gateway.is_some() && input.enable_tools;
    let tools_allowed = tools_requested
        && input.provider_tool_capable
        && input.external_tools_enabled
        && privacy != AssistantPrivacyMode::AirGapped;
    let tool_specs = if tools_allowed {
        match &input.gateway {
            Some(gateway) => {
                let declarations = tool_specs(gateway.registry(), &[]);
                match input.agent_tool_policy {
                    Some(policy) => declarations
                        .into_iter()
                        .filter(|spec| {
                            let request =
                                crate::control_plane::agent_tool_policy::ToolAccessRequest::new(
                                    crate::control_plane::agent_tool_policy::ToolAccessKind::Native,
                                    spec.name.clone(),
                                    crate::control_plane::types::RiskLevel::Read,
                                );
                            crate::control_plane::agent_tool_policy::is_tool_in_allowed_list(
                                &policy.allowed_tools,
                                &request,
                            )
                        })
                        .collect(),
                    None => declarations,
                }
            }
            None => Vec::new(),
        }
    } else {
        Vec::new()
    };
    let tools_enabled = !tool_specs.is_empty();
    let tools_unavailable_reason = if tools_requested && !tools_enabled {
        Some(if !input.provider_tool_capable {
            ToolUnavailableReason::ProviderNotToolCapable
        } else if !input.external_tools_enabled {
            ToolUnavailableReason::ToolsDisabledByFlag
        } else if input.agent_tool_policy.is_some() {
            ToolUnavailableReason::AgentPolicyNoTools
        } else {
            ToolUnavailableReason::ToolsDisabledByFlag
        })
    } else {
        None
    };

    let base_instruction = build_system_instruction(AssistantInstructionInput {
        assistant_name: input.assistant_name,
        specialist_label_pt: input.specialist_label_pt,
        tools_enabled,
        orchestration: input.orchestration,
    });
    // Pacote do agente por último: mesmo texto e mesmo orçamento do /chat.
    let agent_instruction = turn_context
        .as_ref()
        .map(|built| js_trim(&built.runtime.system_instruction).to_owned())
        .filter(|instruction| !instruction.is_empty());
    let hud_instruction = match agent_instruction {
        Some(agent) => format!("{base_instruction}\n\n{agent}"),
        None => base_instruction,
    };
    let memory = input
        .memory_summary
        .map(js_trim)
        .filter(|memory| !memory.is_empty())
        .map(|memory| match privacy {
            AssistantPrivacyMode::HybridRedacted => redact_sensitive_pii_for_cloud(memory),
            _ => memory.to_owned(),
        });
    let system_instruction = match memory {
        Some(memory) => format!(
            "{hud_instruction}\n\nMemória durável desta sessão (use para continuidade, sem repetir literalmente):\n{}",
            slice_utf16(&memory, MAX_MEMORY_CHARS)
        ),
        None => hud_instruction,
    };
    let system_extra = input
        .system_prompt_extra
        .map(|extra| slice_utf16(extra, MAX_SYSTEM_EXTRA_CHARS))
        .filter(|extra| !extra.is_empty())
        .map(|extra| match privacy {
            AssistantPrivacyMode::HybridRedacted => redact_sensitive_pii_for_cloud(&extra),
            _ => extra,
        });
    let system_instruction = match system_extra {
        Some(extra) => format!("{system_instruction}\n\n{extra}"),
        None => system_instruction,
    };

    let model_used = turn_context
        .as_ref()
        .map(|built| {
            runtime_model_for(
                &built.runtime.resolved_model.requested_model,
                &runtime.model,
            )
        })
        .unwrap_or_else(|| runtime.model.clone());

    let messages = {
        let mut messages = Vec::with_capacity(history.len() + 2);
        messages.push(ChatMessage::system(system_instruction));
        messages.extend(history);
        messages.push(ChatMessage::user(prompt));
        messages
    };
    let mut request = ChatRequest::new(messages);
    if !js_trim(&model_used).is_empty() {
        request = request.model(js_trim(&model_used));
    }
    let known_tools = tool_specs
        .iter()
        .map(|spec| spec.name.clone())
        .collect::<Vec<_>>();
    if tools_enabled {
        request = request.tools(tool_specs);
    }

    // Alguns provedores só entregam o texto via callback de stream; acumulamos
    // para que a resposta final nunca dependa de `result.text`.
    let streamed = Arc::new(Mutex::new(String::new()));
    let user_on_token = input.on_token.clone();
    let streamed_for_callback = streamed.clone();
    let on_text = move |chunk: &str| {
        if chunk.is_empty() {
            return;
        }
        if let Ok(mut text) = streamed_for_callback.lock() {
            text.push_str(chunk);
        }
        if let Some(callback) = &user_on_token {
            callback(chunk);
        }
    };
    let mut loop_options = ToolLoopOptions::new()
        .max_steps(runtime.max_steps)
        .known_tools(known_tools)
        .fallbacks(runtime.fallback_clients.clone())
        .on_text(on_text);
    if let Some(cancel) = input.cancel.clone() {
        loop_options = loop_options.cancel(cancel);
    }

    let gateway = input.gateway.clone();
    let executor = AssistantToolExecutor {
        inner: gateway
            .as_ref()
            .map(|gateway| GatewayExecutor::new(gateway.clone(), input.ctx.clone())),
        gateway: gateway.clone(),
        agent_tool_policy: input.agent_tool_policy.cloned(),
        on_tool_step: input.on_tool_step.clone(),
    };

    let timeout_ms = input
        .timeout_ms
        .filter(|timeout| *timeout > 0)
        .unwrap_or(ASSISTANT_LLM_TIMEOUT_MS);
    let started = Instant::now();
    let result = match tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        run_tool_loop(&runtime.client, request, &executor, loop_options),
    )
    .await
    {
        Ok(Ok(result)) => result,
        // Erro do provedor, cancelamento ou timeout: fallback para as regras.
        Ok(Err(_)) | Err(_) => return None,
    };
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);

    let streamed_text = streamed.lock().map(|text| text.clone()).unwrap_or_default();
    let raw_text = if result.text.is_empty() {
        streamed_text
    } else {
        result.text.clone()
    };
    let text = js_trim(&raw_text).to_owned();
    if text.is_empty() {
        return None;
    }

    let tool_calls = if result.tool_results.is_empty() {
        None
    } else {
        Some(
            result
                .tool_results
                .iter()
                .map(|record| AssistantToolCall {
                    tool: record.call.name.clone(),
                    summary: summarize_tool_outcome(
                        gateway.as_deref(),
                        &record.call.name,
                        &record.outcome,
                    ),
                })
                .collect(),
        )
    };

    let effective_model = if result.model_used.trim().is_empty() {
        model_used
    } else {
        result.model_used.clone()
    };
    Some(AssistantLlmResult {
        text,
        provider: input
            .provider_label
            .unwrap_or("openai-compatible")
            .to_owned(),
        model_used: effective_model,
        fallback_occurred: result.fallback_occurred,
        latency_ms,
        tool_calls,
        tools_enabled,
        tools_unavailable_reason,
    })
}

/// Executor que publica eventos de ferramenta e delega ao gateway.
struct AssistantToolExecutor {
    inner: Option<GatewayExecutor>,
    gateway: Option<Arc<ToolGateway>>,
    agent_tool_policy: Option<crate::control_plane::agent_tool_policy::AgentToolPolicy>,
    on_tool_step: Option<ToolStepCallback>,
}

impl ToolExecutor for AssistantToolExecutor {
    fn execute(&self, call: ToolCall) -> impl Future<Output = ToolOutcome> + Send {
        let inner = self.inner.clone();
        let gateway = self.gateway.clone();
        let callback = self.on_tool_step.clone();
        let policy = self.agent_tool_policy.clone();
        let tool = call.name.clone();
        async move {
            if let Some(policy) = policy.as_ref() {
                let arguments = serde_json::from_str::<Value>(&call.arguments)
                    .ok()
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                let risk = crate::control_plane::agent_tool_policy::classify_native_tool_risk(
                    &tool, &arguments,
                );
                let request = crate::control_plane::agent_tool_policy::ToolAccessRequest::new(
                    crate::control_plane::agent_tool_policy::ToolAccessKind::Native,
                    tool.clone(),
                    risk,
                );
                let decision = crate::control_plane::agent_tool_policy::evaluate_agent_tool_access(
                    Some(policy),
                    &request,
                );
                if let crate::control_plane::agent_tool_policy::ToolAccessDecision::Denied {
                    code,
                    reason,
                } = decision
                {
                    return ToolOutcome::failure(
                        serde_json::json!({
                            "status": "denied",
                            "error": code.as_str(),
                            "reason": reason,
                            "tool": tool,
                        })
                        .to_string(),
                    );
                }
            }
            if let Some(callback) = &callback {
                callback(ToolStepEvent {
                    tool: tool.clone(),
                    phase: ToolStepPhase::Start,
                    summary: format!("Executando {tool}"),
                });
            }
            let outcome = match inner {
                Some(inner) => inner.execute(call).await,
                None => ToolOutcome::failure(format!("ferramenta desconhecida: {tool}")),
            };
            if let Some(callback) = &callback {
                let summary = summarize_tool_outcome(gateway.as_deref(), &tool, &outcome);
                callback(ToolStepEvent {
                    tool,
                    phase: ToolStepPhase::Done,
                    summary,
                });
            }
            outcome
        }
    }
}

/// Resumo em português de um resultado de ferramenta.
///
/// Espelha as mensagens de `executeAssistantTool` (`assistantTools.ts`) e
/// reusa [`describe_output`] no sucesso.
fn summarize_tool_outcome(
    gateway: Option<&ToolGateway>,
    tool: &str,
    outcome: &ToolOutcome,
) -> String {
    let data: Value = serde_json::from_str(&outcome.content).unwrap_or(Value::Null);
    let capability_id = data
        .get("capabilityId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let title = gateway
        .and_then(|gateway| gateway.registry().get(capability_id))
        .map(|capability| capability.title.clone())
        .unwrap_or_else(|| tool.to_owned());
    let status = data
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("failed");
    let error = data
        .get("error")
        .and_then(Value::as_str)
        .filter(|error| !error.is_empty());
    match status {
        "executed" => describe_output(capability_id, data.get("output")),
        "pending_approval" => {
            format!("Aprovação necessária para {title}. Nada foi executado ainda.")
        }
        "denied" => format!(
            "Ação negada pela política: {}.",
            error.unwrap_or("sem permissão")
        ),
        _ if error == Some("unknown_tool") => format!("Ferramenta desconhecida: {tool}."),
        _ => format!(
            "Não foi possível concluir {title}: {}.",
            error.unwrap_or("erro inesperado")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    use axum::body::{Body, Bytes};
    use axum::extract::State as AxumState;
    use axum::http::StatusCode;
    use axum::response::Response;
    use axum::routing::post;
    use axum::Router;
    use calmon_services::provider::OpenAiClient;
    use serde_json::json;
    use tokio::net::TcpListener;

    use crate::control_plane::assistant_loop::OrchestrationAgent;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::gateway::CapabilityHandler;
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::turn_context::{BuildTurnContextInput, HistoryMessage};
    use crate::control_plane::types::{ActorRole, AutonomyLevel};

    // ---- provedor SSE falso (padrão dos testes de assistant_loop.rs) ----

    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<Mutex<VecDeque<String>>>,
        captured: Arc<Mutex<Vec<Value>>>,
        delay_ms: u64,
        status: u16,
    }

    async fn provider_handler(AxumState(fake): AxumState<FakeProvider>, body: Bytes) -> Response {
        if let Ok(mut captured) = fake.captured.lock() {
            captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null));
        }
        if fake.delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(fake.delay_ms)).await;
        }
        if fake.status != 200 {
            return Response::builder()
                .status(
                    StatusCode::from_u16(fake.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
                )
                .body(Body::from("falha do provedor"))
                .unwrap_or_default();
        }
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }

    struct FakeServer {
        base_url: String,
        server: tokio::task::JoinHandle<()>,
        captured: Arc<Mutex<Vec<Value>>>,
    }

    impl FakeServer {
        /// Encerra o servidor e devolve os pedidos capturados.
        fn stop(self) -> Vec<Value> {
            self.server.abort();
            self.captured
                .lock()
                .map(|captured| captured.clone())
                .unwrap_or_default()
        }
    }

    async fn spawn_fake(scripts: Vec<String>) -> FakeServer {
        spawn_fake_with(scripts, 0, 200).await
    }

    async fn spawn_fake_with(scripts: Vec<String>, delay_ms: u64, status: u16) -> FakeServer {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: Arc::new(Mutex::new(scripts.into())),
            captured: Arc::new(Mutex::new(Vec::new())),
            delay_ms,
            status,
        };
        let captured = fake.captured.clone();
        let app = Router::new()
            .route("/v1/chat/completions", post(provider_handler))
            .with_state(fake);
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        FakeServer {
            base_url: format!("http://{address}/v1"),
            server,
            captured,
        }
    }

    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }

    fn tool_round(name: &str) -> String {
        [
            sse(json!({
                "choices": [{ "index": 0, "delta": { "tool_calls": [{
                    "index": 0, "id": "call_1",
                    "function": { "name": name, "arguments": "{}" }
                }] } }]
            })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "tool_calls" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }

    fn text_round(text: &str) -> String {
        // Dois deltas para provar o encaminhamento incremental ao vivo.
        let mid = text
            .char_indices()
            .nth(text.chars().count() / 2)
            .map(|(index, _)| index)
            .unwrap_or(0);
        let (first, second) = text.split_at(mid);
        [
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": first } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": second } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }

    fn test_runtime(base_url: String) -> AssistantRuntime {
        AssistantRuntime {
            client: OpenAiClient::builder(base_url, "test")
                .build()
                .expect("cliente"),
            model: "test-model".to_owned(),
            max_steps: 4,
            fallback_clients: Vec::new(),
            is_local: false,
        }
    }

    fn ctx() -> ToolContext {
        ToolContext::new(
            ActorRole::Admin,
            AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        )
    }

    fn gateway() -> Arc<ToolGateway> {
        let manifest = json!({
            "capabilities": [{
                "id": "test.echo", "namespace": "test", "title": "Eco",
                "description": "Eco.", "risk": "read", "undoable": false,
                "requiresApproval": false, "scopes": ["test:read"],
                "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
            }]
        });
        let registry = Arc::new(
            CapabilityRegistry::from_manifest_json(&manifest.to_string()).expect("manifesto"),
        );
        let mut gateway = ToolGateway::new(
            registry,
            Arc::new(FixedClock::new(0)),
            Arc::new(SequentialIdSource::new(0)),
        );
        let handler: CapabilityHandler = Arc::new(|input, _ctx| Box::pin(async move { Ok(input) }));
        gateway.register_handler("test.echo", handler);
        Arc::new(gateway)
    }

    /// Última mensagem de usuário do primeiro pedido capturado.
    fn last_user_content(captured: &[Value]) -> String {
        captured
            .first()
            .and_then(|sent| sent["messages"].as_array())
            .and_then(|messages| messages.last())
            .and_then(|message| message["content"].as_str())
            .unwrap_or("")
            .to_owned()
    }

    // ---- casos ----

    #[tokio::test]
    async fn prompt_vazio_devolve_none() {
        let fake = spawn_fake(vec![text_round("nunca")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result =
            generate_assistant_reply(GenerateAssistantReplyInput::new(&runtime, ctx(), "   "))
                .await;
        let captured = fake.stop();
        assert!(result.is_none());
        assert!(captured.is_empty(), "nenhum pedido para prompt vazio");
    }

    #[tokio::test]
    async fn resposta_feliz_acumula_e_entrega_tokens() {
        let fake = spawn_fake(vec![text_round("Feito.")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let tokens = Arc::new(Mutex::new(Vec::<String>::new()));
        let collected = tokens.clone();
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            on_token: Some(Arc::new(move |chunk: &str| {
                collected.lock().expect("tokens").push(chunk.to_owned());
            })),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "oi")
        })
        .await
        .expect("resposta");
        fake.stop();

        assert_eq!(result.text, "Feito.");
        assert_eq!(result.provider, "openai-compatible");
        assert_eq!(result.model_used, "test-model");
        assert!(!result.tools_enabled);
        assert!(result.tools_unavailable_reason.is_none());
        assert!(result.tool_calls.is_none());
        let tokens = tokens.lock().expect("tokens").clone();
        assert_eq!(tokens.len(), 2, "dois deltas = dois tokens");
        assert_eq!(tokens.concat(), "Feito.");
    }

    #[tokio::test]
    async fn modo_air_gapped_nao_chama_o_provedor() {
        let fake = spawn_fake(vec![text_round("nunca")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            privacy_mode: Some("air_gapped"),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "bom dia")
        })
        .await;
        let captured = fake.stop();
        assert!(result.is_none());
        assert!(captured.is_empty(), "air-gapped não faz chamada externa");
    }

    #[tokio::test]
    async fn modo_hibrido_redige_pii_antes_de_enviar() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let history = json!([
            { "role": "user", "content": "contato anterior: velho@empresa.com" }
        ]);
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            privacy_mode: Some("hybrid_redacted"),
            history: Some(&history),
            ..GenerateAssistantReplyInput::new(
                &runtime,
                ctx(),
                "Meu CPF é 123.456.789-00 e email teste@empresa.com",
            )
        })
        .await;
        let captured = fake.stop();
        assert!(result.is_some());

        let user = last_user_content(&captured);
        assert!(user.contains("[CPF_OCULTO]"), "{user}");
        assert!(user.contains("[EMAIL_OCULTO]"), "{user}");
        assert!(!user.contains("123.456.789-00"));
        assert!(!user.contains("teste@empresa.com"));

        let messages = captured[0]["messages"].as_array().expect("mensagens");
        let previous = messages[messages.len() - 2]["content"]
            .as_str()
            .expect("histórico");
        assert!(previous.contains("[EMAIL_OCULTO]"), "{previous}");
        assert!(!previous.contains("velho@empresa.com"));
    }

    #[tokio::test]
    async fn modo_cloud_full_envia_sem_redacao() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            privacy_mode: Some("cloud_full"),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "email teste@empresa.com")
        })
        .await;
        let captured = fake.stop();
        assert!(result.is_some());
        assert!(last_user_content(&captured).contains("teste@empresa.com"));
    }

    #[tokio::test]
    async fn timeout_devolve_none() {
        let fake = spawn_fake_with(vec![text_round("tarde")], 5_000, 200).await;
        let runtime = test_runtime(fake.base_url.clone());
        let started = Instant::now();
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            timeout_ms: Some(50),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "oi")
        })
        .await;
        let elapsed = started.elapsed();
        fake.stop();
        assert!(result.is_none());
        assert!(
            elapsed < Duration::from_secs(2),
            "o timeout deveria cortar antes da resposta, levou {elapsed:?}"
        );
    }

    #[tokio::test]
    async fn erro_do_provedor_devolve_none() {
        let fake = spawn_fake_with(Vec::new(), 0, 500).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result =
            generate_assistant_reply(GenerateAssistantReplyInput::new(&runtime, ctx(), "oi")).await;
        let captured = fake.stop();
        assert!(result.is_none());
        assert_eq!(captured.len(), 1, "a chamada aconteceu e falhou");
    }

    #[tokio::test]
    async fn tools_habilitadas_declaram_catalogo_e_executam() {
        let fake = spawn_fake(vec![tool_round("test_echo"), text_round("Pronto.")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let steps = Arc::new(Mutex::new(Vec::<ToolStepEvent>::new()));
        let collected = steps.clone();
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            gateway: Some(gateway()),
            external_tools_enabled: true,
            on_tool_step: Some(Arc::new(move |event| {
                collected.lock().expect("passos").push(event);
            })),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "olá")
        })
        .await
        .expect("resposta");
        let captured = fake.stop();

        assert!(result.tools_enabled);
        assert!(result.tools_unavailable_reason.is_none());
        assert_eq!(result.text, "Pronto.");
        assert_eq!(
            result.tool_calls,
            Some(vec![AssistantToolCall {
                tool: "test_echo".to_owned(),
                summary: "Feito: test.echo.".to_owned(),
            }])
        );
        let steps = steps.lock().expect("passos").clone();
        assert_eq!(steps.len(), 2);
        assert_eq!(
            steps[0],
            ToolStepEvent {
                tool: "test_echo".to_owned(),
                phase: ToolStepPhase::Start,
                summary: "Executando test_echo".to_owned(),
            }
        );
        assert_eq!(steps[1].phase, ToolStepPhase::Done);
        assert_eq!(steps[1].summary, "Feito: test.echo.");
        assert!(captured[0]["tools"]
            .as_array()
            .is_some_and(|tools| !tools.is_empty()));
    }

    #[tokio::test]
    async fn politica_vazia_do_agente_nao_expoe_tools_e_bloqueia_chamada_forjada() {
        let fake = spawn_fake(vec![tool_round("test_echo"), text_round("Sem permissão.")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let policy = crate::control_plane::agent_tool_policy::AgentToolPolicy {
            agent_role: "research".to_owned(),
            agent_name: "Research".to_owned(),
            allowed_tools: Vec::new(),
            read_only: true,
            autonomy: AutonomyLevel::ReadOnly,
            user_role: ActorRole::Admin,
        };
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            gateway: Some(gateway()),
            external_tools_enabled: true,
            agent_tool_policy: Some(&policy),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "pesquise")
        })
        .await
        .expect("resposta final");
        let captured = fake.stop();

        assert!(!result.tools_enabled);
        assert_eq!(
            result.tools_unavailable_reason,
            Some(ToolUnavailableReason::AgentPolicyNoTools)
        );
        assert!(captured[0].get("tools").is_none());
        assert_eq!(result.text, "Sem permissão.");
    }

    #[tokio::test]
    async fn tools_desabilitadas_pela_flag_nao_declaram() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            gateway: Some(gateway()),
            external_tools_enabled: false,
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "olá")
        })
        .await
        .expect("resposta");
        let captured = fake.stop();

        assert!(!result.tools_enabled);
        assert_eq!(
            result.tools_unavailable_reason,
            Some(ToolUnavailableReason::ToolsDisabledByFlag)
        );
        assert!(captured[0].get("tools").is_none());
    }

    #[tokio::test]
    async fn provedor_sem_suporte_a_tools_declara_o_motivo() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            gateway: Some(gateway()),
            external_tools_enabled: true,
            provider_tool_capable: false,
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "olá")
        })
        .await
        .expect("resposta");
        fake.stop();

        assert!(!result.tools_enabled);
        assert_eq!(
            result.tools_unavailable_reason,
            Some(ToolUnavailableReason::ProviderNotToolCapable)
        );
    }

    #[tokio::test]
    async fn instrucao_de_sistema_combina_base_agente_e_memoria() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let orchestration = OrchestrationSummary {
            mode: "parallel".to_owned(),
            invoked_agents: vec![OrchestrationAgent {
                role: "designer".to_owned(),
                name: "Dora".to_owned(),
                proper_name: Some("Dora Design".to_owned()),
                handle: Some("@dora".to_owned()),
            }],
            steps: vec!["abrir".to_owned(), "aplicar".to_owned()],
            summary: "Plano X".to_owned(),
        };
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            assistant_name: Some("Aurora"),
            specialist_label_pt: Some("Design"),
            orchestration: Some(&orchestration),
            memory_summary: Some("resumo durável"),
            system_prompt_extra: Some("contexto extra"),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "oi")
        })
        .await;
        let captured = fake.stop();
        assert!(result.is_some());
        let system = captured[0]["messages"][0]["content"]
            .as_str()
            .expect("instrução de sistema");
        assert!(system.starts_with("Você é Aurora,"), "{system}");
        assert!(system.contains("Especialista em contexto: Design."));
        assert!(system.contains("Plano multi-agente: Plano X (modo parallel)."));
        assert!(system.contains("Memória durável desta sessão"));
        assert!(system.ends_with("contexto extra"));
    }

    #[tokio::test]
    async fn turn_context_fornece_historico_e_modelo() {
        let fake = spawn_fake(vec![text_round("ok")]).await;
        let runtime = test_runtime(fake.base_url.clone());
        let turn = BuildTurnContextInput {
            owner_user_id: "u1".to_owned(),
            prompt: "oi".to_owned(),
            requested_model: Some("modelo-do-turno".to_owned()),
            history_messages: vec![HistoryMessage {
                role: Some("user".to_owned()),
                content: Some("antes".to_owned()),
            }],
            now_iso: "2026-01-01T00:00:00.000Z".to_owned(),
            ..BuildTurnContextInput::default()
        };
        let result = generate_assistant_reply(GenerateAssistantReplyInput {
            turn_context: Some(&turn),
            ..GenerateAssistantReplyInput::new(&runtime, ctx(), "oi")
        })
        .await
        .expect("resposta");
        let captured = fake.stop();

        assert_eq!(result.model_used, "modelo-do-turno");
        assert_eq!(captured[0]["model"], "modelo-do-turno");
        let messages = captured[0]["messages"].as_array().expect("mensagens");
        assert!(messages.iter().any(|message| message["content"] == "antes"));
    }
}
