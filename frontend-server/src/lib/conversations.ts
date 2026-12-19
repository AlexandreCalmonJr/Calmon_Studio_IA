/** Contratos de conversas do backend para a coluna de contexto do AI Studio. */
import { apiFetch, apiJson } from './api';

export interface ChatSessionItem {
  session_id: string;
  title?: string;
  first_prompt?: string;
  last_activity?: string;
  task_count?: number;
  pinned?: boolean;
  folder_id?: string | null;
}

export interface ChatSessionMessage {
  id?: string;
  role?: string;
  content?: string;
  created_at?: string;
}

export interface ChatSessionDetails {
  session_id?: string;
  title?: string;
  messages?: ChatSessionMessage[];
}

export const fetchChatSessions = (): Promise<ChatSessionItem[]> =>
  apiJson<ChatSessionItem[]>('/chat/sessions');

export const fetchChatSessionDetails = (sessionId: string): Promise<ChatSessionDetails> =>
  apiJson<ChatSessionDetails>(`/chat/sessions/${encodeURIComponent(sessionId)}`);

/** Renomeia a conversa (PATCH aceita título, fixar, pasta e projeto). */
export const renameChatSession = (sessionId: string, title: string): Promise<unknown> =>
  apiJson(`/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });

export const deleteChatSession = (sessionId: string): Promise<unknown> =>
  apiJson(`/chat/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });

/** Fixa/desafixa a conversa (PATCH aceita `pinned`). */
export const pinChatSession = (sessionId: string, pinned: boolean): Promise<unknown> =>
  apiJson(`/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ pinned }),
  });

/** Resultado de `GET /chat/search`: procura também dentro das mensagens. */
export interface ChatSearchHit {
  session_id: string;
  title?: string;
  role?: string;
  snippet?: string;
  created_at?: string;
}

export const searchChatSessions = (query: string): Promise<ChatSearchHit[]> =>
  apiJson<ChatSearchHit[]>(`/chat/search?query=${encodeURIComponent(query)}`);

// --- Pastas de conversas (/chat/folders) ---

export interface ChatFolder {
  id: string;
  name: string;
  color?: string | null;
  position?: number;
  created_at?: string;
}

export const fetchChatFolders = (): Promise<ChatFolder[]> =>
  apiJson<{ folders?: ChatFolder[] }>('/chat/folders').then((data) => data.folders ?? []);

export const createChatFolder = (name: string): Promise<ChatFolder> =>
  apiJson<{ folder: ChatFolder }>('/chat/folders', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }).then((data) => data.folder);

export const deleteChatFolder = (folderId: string): Promise<unknown> =>
  apiJson(`/chat/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });

/** Move a conversa para uma pasta (null remove da pasta). */
export const setChatSessionFolder = (
  sessionId: string,
  folderId: string | null
): Promise<unknown> =>
  apiJson(`/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ folder_id: folderId }),
  });

/** Exporta a conversa em markdown (mesmo formato da rota do backend). */
export async function exportChatSession(sessionId: string): Promise<Blob> {
  const res = await apiFetch(`/chat/sessions/${encodeURIComponent(sessionId)}/export`);
  return res.blob();
}

export interface ForkChatSessionResult {
  session: { session_id: string; title: string; copied_messages: number };
}

/**
 * Ramifica a conversa até uma mensagem (inclusiva) em uma nova sessão.
 * Usado pelo "Tentar de novo" para reexecutar um turno sem duplicar histórico.
 */
export const forkChatSession = (
  sessionId: string,
  upToMessageId: string | null,
  title?: string
): Promise<ForkChatSessionResult> =>
  apiJson<ForkChatSessionResult>(`/chat/sessions/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    body: JSON.stringify({
      up_to_message_id: upToMessageId,
      ...(title ? { title } : {}),
    }),
  });

/** Data curta determinística para listas. */
export function formatSessionDate(value?: string): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : '';
}
