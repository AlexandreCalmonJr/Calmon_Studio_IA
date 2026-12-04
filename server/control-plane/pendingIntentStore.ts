/**
 * Intenção pendente por sessão.
 *
 * Quando o registry precisa desambiguar ("qual módulo?"), guardamos o comando e
 * o slot faltante. A próxima fala do usuário completa o slot e executa o comando
 * — sem o usuário precisar repetir a frase inteira.
 */
import { normalizeUtterance, resolveModuleId } from './commandRegistry.ts';

export interface PendingIntentState {
  userId: string;
  sessionId: string;
  commandId: string;
  capabilityId: string;
  title: string;
  /** Nome do slot faltante (ex.: `module`). */
  slot: string;
  args: Record<string, unknown>;
  questionPt: string;
  options: string[];
  createdAt: number;
  updatedAt: number;
  attempts: number;
}

const TTL_MS = 2 * 60_000;
const MAX_ATTEMPTS = 2;

const pending = new Map<string, PendingIntentState>();

function sessionKey(userId: string, sessionId?: string): string {
  return `${userId || 'anon'}:${sessionId || 'default'}`;
}

export function setPendingIntent(input: Omit<PendingIntentState, 'createdAt' | 'updatedAt' | 'attempts'>): PendingIntentState {
  const now = Date.now();
  const record: PendingIntentState = {
    ...input,
    createdAt: now,
    updatedAt: now,
    attempts: 0,
  };
  pending.set(sessionKey(input.userId, input.sessionId), record);
  return record;
}

export function getPendingIntent(
  userId: string,
  sessionId?: string,
  now = Date.now()
): PendingIntentState | null {
  const key = sessionKey(userId, sessionId);
  const record = pending.get(key);
  if (!record) return null;
  if (now - record.updatedAt > TTL_MS) {
    pending.delete(key);
    return null;
  }
  return record;
}

export function touchPendingIntent(record: PendingIntentState): PendingIntentState {
  record.attempts += 1;
  record.updatedAt = Date.now();
  pending.set(sessionKey(record.userId, record.sessionId), record);
  return record;
}

export function clearPendingIntent(userId: string, sessionId?: string): boolean {
  return pending.delete(sessionKey(userId, sessionId));
}

export function resetPendingIntents(): void {
  pending.clear();
}

export function pendingIntentExpired(record: PendingIntentState, now = Date.now()): boolean {
  return now - record.updatedAt > TTL_MS || record.attempts >= MAX_ATTEMPTS;
}

/**
 * Tenta casar a fala do usuário com uma das opções apresentadas na pergunta.
 * Retorna a opção canônica (como exibida) ou `null`.
 */
export function matchPendingOption(options: string[], text: string): string | null {
  const norm = normalizeUtterance(text);
  if (!norm) return null;
  const exact = options.find((option) => normalizeUtterance(option) === norm);
  if (exact) return exact;
  const partial = options.filter((option) => {
    const optionNorm = normalizeUtterance(option);
    return optionNorm.includes(norm) || norm.includes(optionNorm);
  });
  return partial.length === 1 ? partial[0] : null;
}

/**
 * Resolve o valor do slot pendente a partir da fala curta do usuário.
 * `module` aceita aliases PT-BR; `choice` casa com os títulos de comando.
 */
export function resolvePendingValue(record: PendingIntentState, text: string): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (record.slot === 'module') {
    return resolveModuleId(raw) || matchPendingOption(record.options, raw);
  }
  return matchPendingOption(record.options, raw) || raw;
}
