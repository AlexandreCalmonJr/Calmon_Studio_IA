/** Contratos de conversas do backend para a coluna de contexto do AI Studio. */
import { apiJson } from './api';

export interface ChatSessionItem {
  session_id: string;
  title?: string;
  first_prompt?: string;
  last_activity?: string;
  task_count?: number;
  pinned?: boolean;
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

/** Data curta determinística para listas. */
export function formatSessionDate(value?: string): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : '';
}
