//! Cliente de provedores OpenAI-compatible com streaming SSE.
//!
//! Referência de comportamento: `consumeOpenAiSseStream` e
//! `runExternalProviderChat` em `server/providers/providerEngine.ts`, validado
//! por `server/providers/openAiStreaming.test.ts`. Nenhum byte sai da máquina
//! nos testes: o servidor SSE é falso e roda em porta efêmera.

mod client;
mod error;
mod events;
mod sse;
mod tool_loop;

pub use client::{
    ChatMessage, ChatRequest, ChatStream, ImageAttachment, OpenAiClient, OpenAiClientBuilder,
    ToolCallFunction, ToolCallRequest, ToolSpec,
};
pub use error::ProviderError;
pub use events::{Completion, StreamEvent, ToolCall, ToolCallDelta, Usage};
pub use sse::{SseDecoder, SseFrame};
pub use tool_loop::{
    run_tool_loop, CancelToken, ToolExecutor, ToolLoopError, ToolLoopOptions, ToolLoopResult,
    ToolOutcome, ToolResultRecord,
};
