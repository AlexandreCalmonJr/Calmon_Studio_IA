//! Eventos tipados do stream de um provedor OpenAI-compatible.

use serde::{Deserialize, Serialize};

use super::ProviderError;

/// Evento incremental entregue por [`super::ChatStream`].
///
/// A sequência é sempre `Started`, zero ou mais deltas e um terminal
/// (`Completed` ou `Failed`). `Failed` encerra o stream.
#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    /// Headers 2xx recebidos; o corpo começa a ser consumido.
    Started { model: String },
    /// Fragmento de texto do assistente.
    TextDelta(String),
    /// Fragmento de raciocínio (`reasoning_content` ou `reasoning`).
    ReasoningDelta(String),
    /// Snapshot agregado de uma tool call (ver [`ToolCallDelta`]).
    ToolCallDelta(ToolCallDelta),
    /// Fim do stream com `finish_reason` e uso quando o provedor enviou.
    Completed(Completion),
    /// Erro terminal; o stream termina logo depois.
    Failed(ProviderError),
}

/// Snapshot de uma tool call em construção.
///
/// `id`/`name` são os valores agregados conhecidos até agora e `arguments` é o
/// texto ACUMULADO (não só o fragmento), para o chamador poder simplesmente
/// substituir o estado anterior por este evento. O parser funde fragmentos
/// pelo `index`, como o `consumeOpenAiSseStream` do Node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolCallDelta {
    pub index: u32,
    pub id: Option<String>,
    pub name: Option<String>,
    pub arguments: String,
}

/// Agregado final de uma tool call, ordenado por `index`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolCall {
    pub id: Option<String>,
    pub name: String,
    pub arguments: String,
}

/// Fecho do stream.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Completion {
    pub finish_reason: Option<String>,
    pub usage: Option<Usage>,
    /// Tool calls completas (id/nome/argumentos já concatenados).
    pub tool_calls: Vec<ToolCall>,
}

/// Bloco `usage` do provedor, quando presente.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    #[serde(default)]
    pub prompt_tokens: u64,
    #[serde(default)]
    pub completion_tokens: u64,
    #[serde(default)]
    pub total_tokens: u64,
}
