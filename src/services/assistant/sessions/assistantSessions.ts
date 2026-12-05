/**
 * A3 — Sessões/histórico do Modo Assistente no cliente.
 *
 * O `sessionId` é estável por conta (localStorage) e enviado em cada comando,
 * permitindo que o backend carregue o histórico e persista os turnos.
 */
import { apiFetch } from '../../chat/sessionTransport';
import { API_BASE } from '../../api/client';
import { getAccountStorageKey } from '../../security/accountScope';

const SESSION_STORAGE_KEY = 'calmon_assistant_session_id';
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface AssistantSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantSessionMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface AssistantSessionDetail {
  session: AssistantSessionSummary;
  messages: AssistantSessionMessage[];
}

export function isValidAssistantSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value.trim());
}

export function generateAssistantSessionId(): string {
  let random: string;
  try {
    random =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  } catch {
    random = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  return `asst_${random.replace(/[^A-Za-z0-9_-]/g, '')}`;
}

function storageKey(): string {
  try {
    return getAccountStorageKey(SESSION_STORAGE_KEY);
  } catch {
    return SESSION_STORAGE_KEY;
  }
}

export function readStoredAssistantSessionId(): string | null {
  try {
    const raw = localStorage.getItem(storageKey());
    return isValidAssistantSessionId(raw) ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function storeAssistantSessionId(sessionId: string): void {
  if (!isValidAssistantSessionId(sessionId)) return;
  try {
    localStorage.setItem(storageKey(), sessionId.trim());
  } catch {
    // armazenamento indisponível: sessão continua válida em memória
  }
}

export function clearStoredAssistantSessionId(): void {
  try {
    localStorage.removeItem(storageKey());
  } catch {
    // armazenamento indisponível
  }
}

/** Retorna o id atual ou cria/guarda um novo. Descarta ids legados inválidos. */
export function getOrCreateAssistantSessionId(): string {
  const stored = readStoredAssistantSessionId();
  if (stored) return stored;
  const created = generateAssistantSessionId();
  storeAssistantSessionId(created);
  return created;
}

export async function listAssistantSessions(limit = 30): Promise<AssistantSessionSummary[]> {
  try {
    const res = await apiFetch(`${API_BASE}/assistant/sessions?limit=${encodeURIComponent(limit)}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { sessions?: AssistantSessionSummary[] };
    return Array.isArray(data.sessions) ? data.sessions : [];
  } catch {
    return [];
  }
}

export async function getAssistantSession(
  sessionId: string,
  messageLimit = 200
): Promise<AssistantSessionDetail | null> {
  if (!isValidAssistantSessionId(sessionId)) return null;
  try {
    const res = await apiFetch(
      `${API_BASE}/assistant/sessions/${encodeURIComponent(sessionId)}?messageLimit=${encodeURIComponent(messageLimit)}`
    );
    if (!res.ok) return null;
    return (await res.json()) as AssistantSessionDetail;
  } catch {
    return null;
  }
}

export async function deleteAssistantSession(sessionId: string): Promise<boolean> {
  if (!isValidAssistantSessionId(sessionId)) return false;
  try {
    const res = await apiFetch(`${API_BASE}/assistant/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
    return res.ok;
  } catch {
    return false;
  }
}
