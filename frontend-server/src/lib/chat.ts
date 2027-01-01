/**
 * Streaming do chat pelo contrato SSE do `/api/v1/chat/stream`.
 *
 * O backend mantém o histórico pela sessão; a UI só envia o último turno e
 * recebe os tokens cumulativos.
 */
import { apiFetch, apiJson } from './api';

/** Checagem rápida de provedores antes de enviar ao chat. */
export interface ChatPreflightResponse {
  ready: boolean;
  gemini_configured?: boolean;
  ollama_connected?: boolean;
  external_providers_count?: number;
  default_model?: string;
  guidance?: string;
}

export const fetchChatPreflight = (): Promise<ChatPreflightResponse> =>
  apiJson<ChatPreflightResponse>('/chat/preflight');

// --- Comparação lado a lado (POST /chat/compare) ---

export interface CompareTelemetry {
  model?: string;
  provider?: string;
  ttft_ms?: number;
  latency_ms?: number;
  tokens_per_sec?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  estimated_cost_usd?: number;
}

export interface CompareSide {
  requested_model: string;
  model_used: string;
  provider: string;
  execution_mode: string;
  text: string;
  reasoning?: string;
  telemetry?: CompareTelemetry | null;
  error?: string | null;
}

export interface ChatCompareResponse {
  prompt: string;
  left: CompareSide;
  right: CompareSide;
}

export const compareChatModels = (input: {
  prompt: string;
  leftModel?: string;
  rightModel?: string;
}): Promise<ChatCompareResponse> =>
  apiJson<ChatCompareResponse>('/chat/compare', {
    method: 'POST',
    body: JSON.stringify({
      prompt: input.prompt,
      ...(input.leftModel ? { left_model: input.leftModel } : {}),
      ...(input.rightModel ? { right_model: input.rightModel } : {}),
    }),
  });

export interface ChatAttachmentInput {
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
}

/** Opções de envio que a UI do AI Studio repassa ao stream. */
export interface ChatSendOptions {
  attachments?: ChatAttachmentInput[];
  model?: string;
  enableWebSearch?: boolean;
  enableTools?: boolean;
  /** Projeto do Studio vinculado à conversa. */
  projectId?: string;
  /** Ajustes da sessão (`thinking_level`, `system_prompt_override`, …). */
  sessionSettings?: Record<string, unknown>;
}

export interface ChatCitation {
  index: number;
  title: string;
  excerpt?: string;
  sourceType?: string;
}

export interface AgentOutput {
  agent_role?: string;
  agent_name?: string;
  summary?: string;
  objective?: string;
  model_used?: string;
  requested_model?: string;
}

export interface ChatOrchestrationInfo {
  agentOutputs: AgentOutput[];
  selectedAgents: string[];
  mode?: string;
  planSteps: string[];
}

export interface StreamChatOptions extends ChatSendOptions {
  prompt: string;
  sessionId: string;
  signal?: AbortSignal;
  /** Texto cumulativo a cada token. */
  onDelta: (text: string) => void;
  /** Resumo final (autoritativo quando o backend manda `final_summary`). */
  onDone: (text: string) => void;
  onError: (message: string) => void;
  /** Agente principal que respondeu (evento `meta`). */
  onAgent?: (agentName: string) => void;
  /** Artefato persistido pelo run (evento `run_artifact`). */
  onArtifact?: (artifact: { id: string; title: string; runId: string }) => void;
  /** Payload rico do artefato gerado (slides/seções/poster) no evento `done`. */
  onArtifactPayload?: (payload: Record<string, unknown>) => void;
  /** Citações do RAG de projeto (evento `done`). */
  onCitations?: (citations: ChatCitation[]) => void;
  /** Pareceres dos especialistas e modo de orquestração (evento `done`). */
  onOrchestration?: (info: ChatOrchestrationInfo) => void;
}

/** Lê um arquivo do navegador no formato aceito por `/chat/stream`. */
export async function readFileAsAttachment(file: File): Promise<ChatAttachmentInput> {
  const mimeType = file.type || 'text/plain';
  if (mimeType.startsWith('image/') || mimeType === 'application/pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return { name: file.name, mimeType, dataBase64: btoa(binary) };
  }
  return { name: file.name, mimeType, textContent: await file.text() };
}

interface StreamEvent {
  type?: string;
  chunk?: string;
  text?: string;
  content?: string;
  final_summary?: string;
  error?: string;
  message?: string;
  detail?: string;
  run_id?: string;
  selected_agents?: unknown[];
  agent_meta?: { proper_name?: string; name?: string } | null;
  artifact?: { id?: string; title?: string; filename?: string } | null;
  artifact_payload?: Record<string, unknown> | null;
  citations?: unknown[];
  task_data?: {
    agent_outputs?: AgentOutput[];
    selected_agents?: unknown[];
    orchestration_mode?: string;
    plan_steps?: unknown[];
  } | null;
}

export async function streamChat(options: StreamChatOptions): Promise<void> {
  const {
    prompt,
    sessionId,
    attachments,
    model,
    enableWebSearch,
    enableTools,
    projectId,
    sessionSettings,
    signal,
    onDelta,
    onDone,
    onError,
    onAgent,
    onArtifact,
    onArtifactPayload,
    onCitations,
    onOrchestration,
  } = options;
  const res = await apiFetch('/chat/stream', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      prompt,
      session_id: sessionId,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(model ? { model } : {}),
      ...(enableWebSearch !== undefined ? { enable_web_search: enableWebSearch } : {}),
      ...(enableTools !== undefined ? { enable_tools: enableTools } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(sessionSettings && Object.keys(sessionSettings).length > 0
        ? { session_settings: sessionSettings }
        : {}),
    }),
  });

  const reader = res.body?.getReader();
  if (!reader) {
    onError('O backend respondeu sem corpo de streaming.');
    return;
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let text = '';
  let finished = false;

  const consume = (frame: string): boolean => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!data) return false;
    if (data === '[DONE]') {
      onDone(text);
      return true;
    }

    let event: StreamEvent;
    try {
      event = JSON.parse(data) as StreamEvent;
    } catch {
      return false;
    }

    switch (event.type) {
      case 'token': {
        const delta = event.chunk ?? event.text ?? event.content ?? '';
        if (delta) {
          text += delta;
          onDelta(text);
        }
        return false;
      }
      case 'final': {
        const final = event.final_summary ?? event.text ?? '';
        if (final) {
          text = final;
          onDelta(text);
        }
        return false;
      }
      case 'error': {
        onError(event.error ?? event.message ?? event.detail ?? 'Erro no streaming do assistente.');
        return true;
      }
      case 'meta': {
        const agentName = String(
          event.agent_meta?.proper_name || event.agent_meta?.name || ''
        ).trim();
        if (agentName) onAgent?.(agentName);
        return false;
      }
      case 'run_artifact': {
        const artifact = event.artifact;
        if (artifact?.id) {
          onArtifact?.({
            id: String(artifact.id),
            title: String(artifact.title || artifact.filename || 'Artefato'),
            runId: String(event.run_id || ''),
          });
        }
        return false;
      }
      case 'done': {
        const citations = Array.isArray(event.citations)
          ? event.citations
              .map((item) => {
                const raw = item as {
                  index?: number;
                  title?: string;
                  excerpt?: string;
                  source_type?: string;
                };
                return {
                  index: Number(raw.index ?? 0),
                  title: String(raw.title || '').trim(),
                  excerpt: String(raw.excerpt || '').trim() || undefined,
                  sourceType: String(raw.source_type || '').trim() || undefined,
                };
              })
              .filter((citation) => citation.title)
          : [];
        if (citations.length > 0) onCitations?.(citations);
        const task = event.task_data;
        if (task && typeof task === 'object' && onOrchestration) {
          const agentOutputs = Array.isArray(task.agent_outputs)
            ? task.agent_outputs.filter(
                (item): item is AgentOutput => Boolean(item) && typeof item === 'object'
              )
            : [];
          const selectedAgents = Array.isArray(task.selected_agents)
            ? task.selected_agents.map((item) => String(item || '').trim()).filter(Boolean)
            : [];
          const planSteps = Array.isArray(task.plan_steps)
            ? task.plan_steps.map((item) => String(item || '').trim()).filter(Boolean)
            : [];
          const mode = String(task.orchestration_mode || '').trim() || undefined;
          if (agentOutputs.length > 0 || selectedAgents.length > 1 || (mode && mode !== 'single')) {
            onOrchestration({ agentOutputs, selectedAgents, mode, planSteps });
          }
        }
        if (
          event.artifact_payload &&
          typeof event.artifact_payload === 'object' &&
          !Array.isArray(event.artifact_payload)
        ) {
          onArtifactPayload?.(event.artifact_payload);
        }
        return false;
      }
      default:
        // meta/status/run_* não afetam o texto nesta primeira integração.
        return false;
    }
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let match = /\r?\n\r?\n/.exec(buffer);
      while (match) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (consume(frame)) {
          finished = true;
          break;
        }
        match = /\r?\n\r?\n/.exec(buffer);
      }
    }
    if (!finished) {
      if (buffer.trim()) consume(buffer);
      onDone(text);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // stream já encerrado
    }
    reader.releaseLock();
  }
}
