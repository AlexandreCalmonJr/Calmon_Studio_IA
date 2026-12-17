/**
 * Streaming do chat pelo contrato SSE do `/api/v1/chat/stream`.
 *
 * O backend mantém o histórico pela sessão; a UI só envia o último turno e
 * recebe os tokens cumulativos.
 */
import { apiFetch } from './api';

export interface StreamChatOptions {
  prompt: string;
  sessionId: string;
  signal?: AbortSignal;
  /** Texto cumulativo a cada token. */
  onDelta: (text: string) => void;
  /** Resumo final (autoritativo quando o backend manda `final_summary`). */
  onDone: (text: string) => void;
  onError: (message: string) => void;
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
}

export async function streamChat(options: StreamChatOptions): Promise<void> {
  const { prompt, sessionId, signal, onDelta, onDone, onError } = options;
  const res = await apiFetch('/chat/stream', {
    method: 'POST',
    signal,
    body: JSON.stringify({ prompt, session_id: sessionId }),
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
