/**
 * Rate limit dedicado do Modo Assistente (achado F2).
 *
 * Regras:
 * - a chave é a identidade autenticada (`user:<id>`), o hash do token de
 *   companion (`companion:<sha256 curto>`) ou, por último, o IP;
 * - comandos e streams têm limites separados, configuráveis por env;
 * - streams simultâneos são contados por chave, com liberação idempotente.
 *
 * O token cru nunca aparece em chave, log ou métrica.
 */
import crypto from 'node:crypto';
import { rateKeyType } from './rateLimiter';
import { assistantStreamEnded, assistantStreamStarted } from './assistantMetrics';

export type AssistantRateKeyType = 'user' | 'companion' | 'ip';

export interface AssistantRateKey {
  key: string;
  keyType: AssistantRateKeyType;
}

export interface AssistantRateLimits {
  commandLimit: number;
  commandWindowMs: number;
  streamLimit: number;
  streamWindowMs: number;
  maxConcurrentStreams: number;
}

export interface StreamSlots {
  tryAcquire(key: string): boolean;
  release(key: string): void;
  active(key: string): number;
}

function envInt(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = Number(env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}

/** Lê e valida os limites do ambiente (com clamp). */
export function readAssistantRateLimits(
  env: Record<string, string | undefined> = process.env
): AssistantRateLimits {
  return {
    commandLimit: envInt(env, 'ASSISTANT_CMD_LIMIT_PER_MIN', 20, 1, 120),
    commandWindowMs: 60_000,
    streamLimit: envInt(env, 'ASSISTANT_STREAM_LIMIT_PER_MIN', 10, 1, 60),
    streamWindowMs: 60_000,
    maxConcurrentStreams: envInt(env, 'ASSISTANT_MAX_CONCURRENT_STREAMS', 2, 1, 8),
  };
}

/** Hash curto e estável de um token de companion. Nunca expõe o token. */
export function hashCompanionToken(token: string): string {
  return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
}

/** Monta a chave do bucket a partir das identidades disponíveis. */
export function buildAssistantRateKey(input: {
  userId?: string | null;
  companionToken?: string | null;
  ip?: string | null;
}): AssistantRateKey {
  const userId = String(input.userId || '').trim();
  if (userId) return { key: `user:${userId}`, keyType: 'user' };
  const token = String(input.companionToken || '').trim();
  if (token) return { key: `companion:${hashCompanionToken(token)}`, keyType: 'companion' };
  return { key: `ip:${String(input.ip || 'unknown').trim() || 'unknown'}`, keyType: 'ip' };
}

/** Resposta padrão do limite de streams simultâneos. */
export const STREAM_LIMIT_DETAIL =
  'Muitas conversas simultâneas. Feche uma delas para continuar.';

/**
 * Portão de streams simultâneos. Adquire o slot antes do pipeline e libera
 * quando a resposta fecha (fim, erro ou cliente desconectado), de forma
 * idempotente.
 */
export function createAssistantStreamGate(options: {
  maxConcurrentStreams: number;
  resolveKey: (req: any) => string;
}): (req: any, res: any, next: () => void) => void {
  const slots = createStreamSlots(options.maxConcurrentStreams);
  return (req, res, next) => {
    const key = options.resolveKey(req);
    if (!slots.tryAcquire(key)) {
      console.warn(
        JSON.stringify({
          event: 'assistant.stream_rejected',
          reason: 'concurrency',
          key_type: rateKeyType(key),
        })
      );
      res.status(429).json({ detail: STREAM_LIMIT_DETAIL, code: 'STREAM_LIMIT' });
      return;
    }
    assistantStreamStarted();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      slots.release(key);
      assistantStreamEnded();
    };
    // `close` cobre fim normal, erro e cliente desconectado.
    res.on('close', release);
    next();
  };
}

/** Contador de streams simultâneos por chave. */
export function createStreamSlots(max: number): StreamSlots {
  const active = new Map<string, number>();
  return {
    tryAcquire(key: string): boolean {
      const current = active.get(key) || 0;
      if (current >= max) return false;
      active.set(key, current + 1);
      return true;
    },
    release(key: string): void {
      const current = active.get(key) || 0;
      if (current <= 1) active.delete(key);
      else active.set(key, current - 1);
    },
    active(key: string): number {
      return active.get(key) || 0;
    },
  };
}
