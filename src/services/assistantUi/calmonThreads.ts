/**
 * Adapter de threads do assistant-ui sobre as sessões do backend Calmon.
 *
 * O backend já persiste cada turno em `/chat/stream`; aqui só lemos o
 * catálogo (`GET /chat/sessions`) e o histórico (`GET /chat/sessions/:id`)
 * para listar e retomar conversas na thread AI-native.
 */
import { ExportedMessageRepository } from '@assistant-ui/react';
import type { ThreadHistoryAdapter, ThreadMessageLike } from '@assistant-ui/react';
import type { ChatSessionItem } from '../../types/chat';
import { API_BASE } from '../api/client';
import { apiFetch } from '../chat/sessionTransport';

export interface CalmonThreadSummary {
  id: string;
  title: string;
  updatedAt?: string;
  messageCount: number;
  pinned: boolean;
}

export interface CalmonThreadMessageRecord {
  id?: string | number;
  role: string;
  content: string;
  created_at?: string;
}

export interface CalmonThreadDetails {
  sessionId: string;
  title?: string;
  messages: CalmonThreadMessageRecord[];
}

/** `fetch` injetável nos testes; em produção usa o transporte de sessão. */
export type CalmonThreadsFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface CalmonThreadsClientOptions {
  apiBase?: string;
  fetchImpl?: CalmonThreadsFetch;
}

export interface CalmonThreadsClient {
  listThreads(): Promise<CalmonThreadSummary[]>;
  loadThread(sessionId: string): Promise<CalmonThreadDetails>;
}

/** Erro HTTP do catálogo/histórico, com o status para distinguir 404 esperado. */
export class CalmonThreadApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'CalmonThreadApiError';
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function toSessionItem(value: unknown): ChatSessionItem | null {
  if (!isRecord(value)) return null;
  const sessionId = readString(value, 'session_id');
  if (!sessionId) return null;
  return {
    session_id: sessionId,
    title: readString(value, 'title'),
    first_prompt: readString(value, 'first_prompt') || undefined,
    task_count: typeof value.task_count === 'number' ? value.task_count : 0,
    message_count: typeof value.message_count === 'number' ? value.message_count : undefined,
    last_activity: readString(value, 'last_activity'),
    pinned: value.pinned === true,
    studio_project_id:
      typeof value.studio_project_id === 'string' ? value.studio_project_id : null,
  };
}

function toMessageRecord(value: unknown): CalmonThreadMessageRecord | null {
  if (!isRecord(value)) return null;
  const content = readString(value, 'content');
  const role = readString(value, 'role');
  if (!content || !role) return null;
  const id = value.id;
  return {
    role,
    content,
    ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}),
    ...(readString(value, 'created_at') ? { created_at: readString(value, 'created_at') } : {}),
  };
}

export function mapSessionToThreadSummary(session: ChatSessionItem): CalmonThreadSummary {
  const rawTitle = session.title || session.first_prompt || 'Conversa sem título';
  return {
    id: session.session_id,
    title: rawTitle.trim().slice(0, 80) || 'Conversa sem título',
    ...(session.last_activity ? { updatedAt: session.last_activity } : {}),
    messageCount: session.message_count ?? session.task_count * 2,
    pinned: Boolean(session.pinned),
  };
}

function timeOf(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Fixadas primeiro; depois atividade mais recente. */
export function sortThreadSummaries(
  threads: readonly CalmonThreadSummary[]
): CalmonThreadSummary[] {
  return [...threads].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return timeOf(b.updatedAt) - timeOf(a.updatedAt);
  });
}

const ROLE_MAP: Record<string, 'user' | 'assistant' | 'system'> = {
  user: 'user',
  assistant: 'assistant',
  calmon: 'assistant',
  system: 'system',
};

/**
 * Converte as mensagens persistidas pelo backend em mensagens do runtime.
 * Papéis desconhecidos (ex.: tool) são descartados nesta fatia.
 */
export function mapSessionMessagesToThreadMessages(
  messages: readonly CalmonThreadMessageRecord[]
): ThreadMessageLike[] {
  const result: ThreadMessageLike[] = [];
  messages.forEach((message, index) => {
    const role = ROLE_MAP[message.role];
    const text = message.content.trim();
    if (!role || !text) return;
    const createdAt = message.created_at ? new Date(message.created_at) : null;
    result.push({
      role,
      content: [{ type: 'text', text }],
      id: message.id != null ? String(message.id) : `calmon-history-${index}`,
      ...(createdAt && !Number.isNaN(createdAt.getTime()) ? { createdAt } : {}),
    });
  });
  return result;
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (isRecord(data)) {
      const detail = data.detail ?? data.error ?? data.message;
      if (typeof detail === 'string' && detail.trim()) return detail;
    }
  } catch {
    // Corpo não-JSON: mantém a mensagem padrão.
  }
  return fallback;
}

export function createCalmonThreadsClient(
  options: CalmonThreadsClientOptions = {}
): CalmonThreadsClient {
  const { apiBase = API_BASE, fetchImpl = apiFetch } = options;

  return {
    async listThreads(): Promise<CalmonThreadSummary[]> {
      const response = await fetchImpl(`${apiBase}/chat/sessions`);
      if (!response.ok) {
        throw new CalmonThreadApiError(
          await readApiError(response, 'Falha ao carregar conversas salvas.'),
          response.status
        );
      }
      const data: unknown = await response.json();
      if (!Array.isArray(data)) return [];
      return sortThreadSummaries(
        data
          .map(toSessionItem)
          .filter((item): item is ChatSessionItem => item !== null)
          .map(mapSessionToThreadSummary)
      );
    },

    async loadThread(sessionId: string): Promise<CalmonThreadDetails> {
      const response = await fetchImpl(
        `${apiBase}/chat/sessions/${encodeURIComponent(sessionId)}`
      );
      if (!response.ok) {
        throw new CalmonThreadApiError(
          await readApiError(response, 'Falha ao carregar a conversa.'),
          response.status
        );
      }
      const data: unknown = await response.json();
      const record = isRecord(data) ? data : {};
      const messages = Array.isArray(record.messages)
        ? record.messages
            .map(toMessageRecord)
            .filter((message): message is CalmonThreadMessageRecord => message !== null)
        : [];
      return {
        sessionId: readString(record, 'session_id') || sessionId,
        ...(readString(record, 'title') ? { title: readString(record, 'title') } : {}),
        messages,
      };
    },
  };
}

export interface CalmonThreadHistoryOptions {
  sessionId: string;
  client: CalmonThreadsClient;
  /** Notifica falha de carga sem derrubar a thread (o chat segue disponível). */
  onError?: (message: string) => void;
}

/**
 * `ThreadHistoryAdapter` de leitura. `append` é intencionalmente vazio: o
 * backend grava o turno quando o stream termina, e regravar no cliente
 * duplicaria a mensagem.
 */
export function createCalmonThreadHistoryAdapter({
  sessionId,
  client,
  onError,
}: CalmonThreadHistoryOptions): ThreadHistoryAdapter {
  return {
    scopeId: `calmon-chat:${sessionId}`,
    async load() {
      let details: CalmonThreadDetails | null = null;
      try {
        details = await client.loadThread(sessionId);
      } catch (cause) {
        // Sessão nova ainda não existe no backend (criada no primeiro stream).
        const isNewSession = cause instanceof CalmonThreadApiError && cause.status === 404;
        if (!isNewSession) {
          onError?.(
            cause instanceof Error ? cause.message : 'Falha ao carregar o histórico da conversa.'
          );
        }
        details = null;
      }
      const messages = details ? mapSessionMessagesToThreadMessages(details.messages) : [];
      return ExportedMessageRepository.fromArray(messages);
    },
    async append(): Promise<void> {
      // Persistência é do backend; nada a fazer no cliente.
    },
  };
}
