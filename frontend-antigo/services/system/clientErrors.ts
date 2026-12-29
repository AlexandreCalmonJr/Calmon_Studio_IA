import { API_BASE } from '../api/client';
import { apiFetch } from '../chat/sessionTransport';

export interface ClientErrorPayload {
  source: string;
  message: string;
  stack?: string;
}

export interface ClientErrorInput {
  message?: unknown;
  source?: string;
  stack?: string;
}

export const DEFAULT_CLIENT_ERROR_SOURCE = 'ui';
const MAX_MESSAGE = 500;
const MAX_STACK = 2000;
const MAX_SOURCE = 64;

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  if (value === undefined || value === null) return '';
  try {
    return String(value);
  } catch {
    return '';
  }
}

/**
 * Normaliza o erro para o contrato estrito de `POST /system/client-errors`
 * (`{ source?, message, stack? }` com limites de tamanho).
 */
export function buildClientErrorPayload(input: ClientErrorInput): ClientErrorPayload {
  const message = toText(input.message).trim().slice(0, MAX_MESSAGE) || 'Erro desconhecido no cliente';
  const payload: ClientErrorPayload = {
    source: (input.source || DEFAULT_CLIENT_ERROR_SOURCE).trim().slice(0, MAX_SOURCE) || DEFAULT_CLIENT_ERROR_SOURCE,
    message,
  };
  const stack = toText(input.stack).trim();
  if (stack) payload.stack = stack.slice(0, MAX_STACK);
  return payload;
}

export interface ClientErrorGate {
  accept(key: string): boolean;
}

/**
 * Evita inundar o servidor com o mesmo erro repetido (ex.: loop de render).
 */
export function createClientErrorGate(options: { windowMs?: number; now?: () => number } = {}): ClientErrorGate {
  const windowMs = Math.max(1_000, Number(options.windowMs) || 30_000);
  const now = options.now || (() => Date.now());
  const seen = new Map<string, number>();

  return {
    accept(key: string): boolean {
      const at = now();
      for (const [entry, timestamp] of seen) {
        if (at - timestamp >= windowMs) seen.delete(entry);
      }
      const last = seen.get(key);
      if (last !== undefined && at - last < windowMs) return false;
      seen.set(key, at);
      return true;
    },
  };
}

const defaultGate = createClientErrorGate();

export async function reportClientError(input: ClientErrorInput): Promise<boolean> {
  const payload = buildClientErrorPayload(input);
  if (!defaultGate.accept(payload.message)) return false;
  try {
    const res = await apiFetch(
      `${API_BASE}/system/client-errors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      { timeoutMs: 8_000 }
    );
    return res.ok;
  } catch {
    return false;
  }
}

let installed = false;

/**
 * Instala listeners globais de erro. Retorna a função de limpeza.
 * Idempotente para não duplicar listeners em hot reload.
 */
export function installClientErrorReporter(): () => void {
  if (typeof window === 'undefined' || installed) return () => {};
  installed = true;

  const onError = (event: ErrorEvent) => {
    void reportClientError({
      source: 'window.onerror',
      message: event.message || 'Erro não tratado no cliente',
      stack: event.error instanceof Error ? event.error.stack : undefined,
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    void reportClientError({
      source: 'window.unhandledrejection',
      message: reason instanceof Error ? reason.message : toText(reason) || 'Promise rejeitada sem detalhes',
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    installed = false;
  };
}
