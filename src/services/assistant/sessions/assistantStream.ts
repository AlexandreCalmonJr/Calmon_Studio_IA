/**
 * Cliente SSE do `/assistant/command/stream` (A2).
 *
 * O backend envia três tipos de evento:
 * - `{ type: 'token', chunk }`  → texto incremental do LLM
 * - `{ type: 'final', ...payload }` → payload completo (mesmo contrato do JSON)
 * - `{ type: 'error', detail }` → falha antes de qualquer resposta
 *
 * O stream é consumido com `ReadableStream`, sem dependências externas, e
 * tolera frames partidos entre chunks, CRLF e comentários de keep-alive.
 */

export type AssistantStreamEvent =
  | { type: 'token'; chunk: string }
  | { type: 'final'; payload: Record<string, unknown> }
  | { type: 'error'; detail: string };

export interface AssistantStreamOutcome {
  /** Texto final; usa `final.reply` quando presente, senão os tokens acumulados. */
  reply: string;
  /** Payload do evento `final` (roteou para ação determinística, card, etc.). */
  payload: Record<string, unknown> | null;
}

export interface AssistantStreamOptions {
  /** Recebe o texto acumulado a cada token (útil para exibir na HUD). */
  onToken?: (accumulated: string) => void;
  /** Observa todos os eventos já normalizados. */
  onEvent?: (event: AssistantStreamEvent) => void;
  signal?: AbortSignal;
}

const SSE_FRAME_SEPARATOR = '\n\n';

/** Converte um frame SSE bruto em evento tipado; ignora comentários/pings. */
export function parseAssistantSseFrame(frame: string): AssistantStreamEvent | null {
  const dataLines: string[] = [];
  for (const rawLine of frame.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith(':')) continue;
    if (!line.startsWith('data:')) continue;
    dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  if (dataLines.length === 0) return null;

  const raw = dataLines.join('\n').trim();
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const record = parsed as Record<string, unknown>;
  if (record.type === 'token') {
    return typeof record.chunk === 'string'
      ? { type: 'token', chunk: record.chunk }
      : null;
  }
  if (record.type === 'error') {
    return {
      type: 'error',
      detail: String(record.detail || 'Falha no stream do assistente.'),
    };
  }
  if (record.type === 'final') {
    const { type: _type, ...payload } = record;
    return { type: 'final', payload };
  }
  return null;
}

export async function consumeAssistantStream(
  body: ReadableStream<Uint8Array> | null | undefined,
  options: AssistantStreamOptions = {}
): Promise<AssistantStreamOutcome | null> {
  if (!body) return null;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let payload: Record<string, unknown> | null = null;
  let streamError: string | null = null;

  const handleFrame = (frame: string): void => {
    const event = parseAssistantSseFrame(frame);
    if (!event) return;
    options.onEvent?.(event);
    if (event.type === 'token') {
      accumulated += event.chunk;
      options.onToken?.(accumulated);
      return;
    }
    if (event.type === 'error') {
      streamError = event.detail;
      return;
    }
    payload = event.payload;
    if (payload && typeof payload.reply === 'string' && payload.reply.trim()) {
      accumulated = String(payload.reply);
    }
  };

  try {
    while (true) {
      if (options.signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let separator = buffer.indexOf(SSE_FRAME_SEPARATOR);
      while (separator >= 0) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + SSE_FRAME_SEPARATOR.length);
        handleFrame(frame);
        separator = buffer.indexOf(SSE_FRAME_SEPARATOR);
      }
    }

    buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
    if (buffer.trim()) handleFrame(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // reader já liberado ou stream cancelado
    }
  }

  if (streamError) throw new Error(streamError);
  const reply = accumulated.trim();
  if (!payload && !reply) return null;
  return { reply, payload };
}
