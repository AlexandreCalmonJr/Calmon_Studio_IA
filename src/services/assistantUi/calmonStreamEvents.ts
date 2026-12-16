import type { SseEvent } from './sseParser';

/**
 * Eventos do contrato SSE do `/api/v1/chat/stream` que interessam ao runtime.
 * Frames de orquestração (run_started/run_step/run_artifact/run_completed,
 * meta, status) são ignorados nesta POC.
 */
export type CalmonStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'done'; finalSummary?: string; reasoning?: string }
  | { type: 'error'; message: string; code?: string };

function readString(payload: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

/** Traduz um frame SSE do backend em evento semântico do runtime. */
export function parseCalmonStreamEvent(event: SseEvent): CalmonStreamEvent | null {
  const raw = event.data.trim();
  if (!raw) return null;
  if (raw === '[DONE]') return { type: 'done' };

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Frame não-JSON: ignora em vez de derrubar a thread inteira.
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : (event.event ?? '');

  switch (type) {
    case 'token': {
      const reasoningDelta = readString(
        record,
        'reasoning_content',
        'reasoning_chunk',
        'thinking'
      );
      if (reasoningDelta) return { type: 'reasoning', delta: reasoningDelta };
      const delta = readString(record, 'chunk', 'text', 'content', 'delta');
      if (!delta) return null;
      const isReasoning =
        record.reasoning === true || record.kind === 'reasoning' || record.channel === 'reasoning';
      return isReasoning ? { type: 'reasoning', delta } : { type: 'text', delta };
    }
    case 'reasoning':
    case 'thinking': {
      const delta = readString(
        record,
        'chunk',
        'reasoning',
        'reasoning_content',
        'text',
        'content',
        'delta'
      );
      return delta ? { type: 'reasoning', delta } : null;
    }
    case 'error': {
      const message =
        readString(record, 'error', 'message', 'detail') || 'Erro no streaming do assistente.';
      const code = typeof record.code === 'string' && record.code ? record.code : undefined;
      return code ? { type: 'error', message, code } : { type: 'error', message };
    }
    case 'done':
    case 'final': {
      const finalSummary = readString(record, 'final_summary', 'text');
      const reasoning =
        typeof record.reasoning === 'string' && record.reasoning ? record.reasoning : '';
      return {
        type: 'done',
        ...(finalSummary ? { finalSummary } : {}),
        ...(reasoning ? { reasoning } : {}),
      };
    }
    default:
      return null;
  }
}
