import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ChatModelRunResult,
  TextMessagePart,
  ThreadAssistantMessagePart,
  ThreadMessage,
} from '@assistant-ui/react';
import { API_BASE } from '../api/client';
import { apiFetch } from '../chat/sessionTransport';
import { parseCalmonStreamEvent } from './calmonStreamEvents';
import { SseParser, type SseEvent } from './sseParser';

/** `fetch` injetável: aceita o terceiro argumento de timeout do `apiFetch`. */
export type CalmonFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { timeoutMs?: number }
) => Promise<Response>;

export interface CalmonChatModelAdapterOptions {
  /** Sessão do backend que guarda o histórico da conversa. */
  sessionId: string;
  /** Modelo explícito; `auto`/vazio delega ao roteamento do backend. */
  model?: string;
  assistantName?: string;
  projectId?: string;
  studioProjectId?: string | null;
  /** Sobrescreve `/api/v1` em testes ou hosts alternativos. */
  apiBase?: string;
  /** Injetável nos testes; em produção usa o transporte de sessão. */
  fetchImpl?: CalmonFetch;
  /** Teto do apiFetch para não cortar streams longos no timeout padrão. */
  timeoutMs?: number;
}

const DEFAULT_STREAM_TIMEOUT_MS = 10 * 60_000;

/**
 * O runtime do assistant-ui entrega a thread inteira; o backend do Calmon
 * mantém o histórico pela sessão e espera apenas o último turno do usuário.
 */
export function extractLatestUserPrompt(messages: readonly ThreadMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const text = readUserText(message);
    if (text) return text;
  }
  throw new Error('Nenhuma mensagem do usuário encontrada para enviar ao assistente.');
}

/** Payload de anexo aceito pelo `/chat/stream` do backend. */
export interface CalmonAttachmentPayload {
  name: string;
  mimeType: string;
  kind: 'image' | 'pdf' | 'text';
  dataBase64?: string;
  textContent?: string;
  sizeBytes?: number;
}

const DATA_URL_PATTERN = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/;

function readUserText(message: ThreadMessage): string {
  if (message.role !== 'user') return '';
  return message.content
    .filter((part): part is TextMessagePart => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function readUserAttachments(message: ThreadMessage): CalmonAttachmentPayload[] {
  if (message.role !== 'user') return [];
  const payloads: CalmonAttachmentPayload[] = [];
  for (const attachment of message.attachments) {
    const contentType = attachment.contentType ?? '';
    const sizeBytes = attachment.file?.size;
    for (const part of attachment.content) {
      if (part.type === 'image') {
        const match = DATA_URL_PATTERN.exec(part.image);
        if (!match?.[2] || !match[3]) continue;
        payloads.push({
          name: attachment.name,
          mimeType: match[1] || contentType || 'image/png',
          kind: 'image',
          dataBase64: match[3],
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      } else if (part.type === 'text') {
        payloads.push({
          name: attachment.name,
          mimeType: contentType || 'text/plain',
          kind: 'text',
          textContent: part.text,
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      } else if (part.type === 'file' && contentType === 'application/pdf') {
        payloads.push({
          name: attachment.name,
          mimeType: contentType,
          kind: 'pdf',
          dataBase64: part.data,
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      }
    }
  }
  return payloads;
}

/**
 * Traduz os anexos completos da última mensagem do usuário no contrato do
 * backend. Só formatos básicos: imagem (data URL), texto e PDF.
 */
export function extractLatestUserAttachments(
  messages: readonly ThreadMessage[]
): CalmonAttachmentPayload[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    return readUserAttachments(message);
  }
  return [];
}

export interface CalmonLatestUserTurn {
  prompt: string;
  attachments: CalmonAttachmentPayload[];
}

/**
 * Último turno do usuário em uma única leitura: prompt (com fallback quando
 * só há anexos) e anexos. Turnos sem texto nem anexos não reaproveitam um
 * prompt antigo por engano.
 */
export function extractLatestUserTurn(
  messages: readonly ThreadMessage[]
): CalmonLatestUserTurn {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const attachments = readUserAttachments(message);
    const text = readUserText(message);
    if (text || attachments.length > 0) {
      return { prompt: text || 'Analise os anexos enviados.', attachments };
    }
    break;
  }
  throw new Error('Nenhuma mensagem do usuário encontrada para enviar ao assistente.');
}

/** Conteúdo cumulativo: o runtime recebe sempre o estado completo da resposta. */
function buildContent(text: string, reasoning: string): ThreadAssistantMessagePart[] {
  const content: ThreadAssistantMessagePart[] = [];
  if (reasoning) content.push({ type: 'reasoning', text: reasoning });
  content.push({ type: 'text', text });
  return content;
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const error = new Error(
    reason instanceof Error && reason.message ? reason.message : 'Geração cancelada pelo usuário.'
  );
  error.name = 'AbortError';
  return error;
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

async function readErrorDetail(response: Response): Promise<string> {
  const fallback = `Falha ao abrir o stream do assistente (HTTP ${response.status}).`;
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      const detail = record.detail ?? record.error ?? record.message;
      if (typeof detail === 'string' && detail.trim()) return detail;
    }
  } catch {
    // Corpo não-JSON: mantém a mensagem com o status HTTP.
  }
  return fallback;
}

/**
 * Adapter do assistant-ui sobre o contrato SSE do `/api/v1/chat/stream`.
 * Cada chunk de token gera um `yield` com o texto cumulativo.
 */
export function createCalmonChatModelAdapter(
  options: CalmonChatModelAdapterOptions
): ChatModelAdapter {
  const {
    sessionId,
    model,
    assistantName,
    projectId,
    studioProjectId,
    apiBase = API_BASE,
    fetchImpl = apiFetch,
    timeoutMs = DEFAULT_STREAM_TIMEOUT_MS,
  } = options;

  return {
    async *run({ messages, abortSignal }: ChatModelRunOptions): AsyncGenerator<
      ChatModelRunResult,
      void
    > {
      const { prompt, attachments } = extractLatestUserTurn(messages);
      assertNotAborted(abortSignal);

      const response = await fetchImpl(
        `${apiBase}/chat/stream`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            session_id: sessionId,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(model && model !== 'auto' ? { model } : {}),
            ...(assistantName ? { assistant_name: assistantName } : {}),
            ...(projectId ? { project_id: projectId } : {}),
            ...(studioProjectId ? { studio_project_id: studioProjectId } : {}),
          }),
          signal: abortSignal,
        },
        { timeoutMs }
      );

      if (!response.ok) {
        throw new Error(
          `Erro do backend ao abrir o stream: ${await readErrorDetail(response)}`
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('O backend respondeu sem corpo de streaming (SSE).');

      const decoder = new TextDecoder('utf-8');
      const parser = new SseParser();
      let text = '';
      let reasoning = '';
      let finished = false;

      const consume = (sse: SseEvent): ChatModelRunResult | null => {
        const event = parseCalmonStreamEvent(sse);
        if (!event) return null;
        if (event.type === 'text') {
          text += event.delta;
          return { content: buildContent(text, reasoning) };
        }
        if (event.type === 'reasoning') {
          reasoning += event.delta;
          return { content: buildContent(text, reasoning) };
        }
        if (event.type === 'error') {
          throw new Error(
            `Erro do backend no streaming: ${event.message}${event.code ? ` (${event.code})` : ''}`
          );
        }
        // done/final: reconcilia o acumulado com o resumo autoritativo.
        if (event.finalSummary) text = event.finalSummary;
        if (event.reasoning && !reasoning) reasoning = event.reasoning;
        finished = true;
        return null;
      };

      try {
        while (!finished) {
          assertNotAborted(abortSignal);
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          for (const sse of parser.push(chunk)) {
            assertNotAborted(abortSignal);
            const update = consume(sse);
            if (update) yield update;
            if (finished) break;
          }
        }
        if (!finished) {
          for (const sse of parser.flush()) {
            assertNotAborted(abortSignal);
            const update = consume(sse);
            if (update) yield update;
            if (finished) break;
          }
        }
        assertNotAborted(abortSignal);
        yield {
          content: buildContent(text, reasoning),
          status: { type: 'complete', reason: 'stop' },
        };
      } finally {
        if (!finished) {
          try {
            await reader.cancel();
          } catch {
            // Stream já encerrado ou abortado pelo cliente.
          }
        }
        try {
          reader.releaseLock();
        } catch {
          // Lock já liberado.
        }
      }
    },
  };
}
