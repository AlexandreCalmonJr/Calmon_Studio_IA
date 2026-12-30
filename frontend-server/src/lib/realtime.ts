/**
 * Assinatura de eventos em tempo real do backend (`/ws`).
 *
 * O canal entrega quadros `{ type, payload, timestamp }` (ex.: progresso de
 * execução de fluxos). Reconecta com espera crescente até ser cancelado.
 */
import { API_BASE } from './api';

export interface RealtimeEvent {
  type: string;
  payload: unknown;
  timestamp?: string;
}

export type RealtimeHandler = (event: RealtimeEvent) => void;

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 10_000;

function socketUrl(): string {
  const base = /^https?:\\/\\//i.test(API_BASE) ? new URL(API_BASE) : new URL(window.location.href);
  const protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${base.host}/ws`;
}

/** Abre o WebSocket e devolve a função de cancelamento. */
export function subscribeRealtime(onEvent: RealtimeHandler): () => void {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return () => {};

  let socket: WebSocket | null = null;
  let disposed = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (disposed) return;
    socket = new WebSocket(socketUrl());
    socket.onopen = () => {
      attempt = 0;
    };
    socket.onmessage = (message) => {
      try {
        const parsed = JSON.parse(String(message.data)) as Partial<RealtimeEvent>;
        if (parsed && typeof parsed.type === 'string') {
          onEvent({ type: parsed.type, payload: parsed.payload, timestamp: parsed.timestamp });
        }
      } catch {
        // quadro não-JSON: ignora
      }
    };
    socket.onclose = () => {
      socket = null;
      if (disposed) return;
      attempt += 1;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (attempt - 1));
      retryTimer = setTimeout(connect, delay);
    };
    socket.onerror = () => {
      try {
        socket?.close();
      } catch {
        // ignora socket já fechado
      }
    };
  };

  connect();

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    try {
      socket?.close();
    } catch {
      // ignora socket já fechado
    }
    socket = null;
  };
}
