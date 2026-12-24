/**
 * Centro de notificações do assistente (`/assistant/notifications`).
 *
 * Contrato real do backend: `{ notifications: [...] }` lendo
 * `assistant_intent_notifications` (kind, title, body, status, created_at,
 * delivered_at). A confirmação de leitura usa `ack`/`ack-all`.
 */
import { apiJson } from './api';

export interface AssistantNotification {
  id: string;
  user_id?: string;
  kind?: string | null;
  title?: string | null;
  body?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  status?: string | null;
  scheduled_for?: string | null;
  created_at?: string | null;
  delivered_at?: string | null;
  read_at?: string | null;
}

export type NotificationStatus = 'all' | 'unread' | 'read';

export const listAssistantNotifications = (
  status: NotificationStatus = 'all'
): Promise<{ notifications: AssistantNotification[] }> =>
  apiJson<{ notifications: AssistantNotification[] }>(
    `/assistant/notifications?status=${encodeURIComponent(status)}`
  );

export const ackAssistantNotification = (id: string): Promise<{ acked: boolean }> =>
  apiJson<{ acked: boolean }>('/assistant/notifications/ack', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });

export const ackAllAssistantNotifications = (): Promise<{ cleared: number }> =>
  apiJson<{ cleared: number }>('/assistant/notifications/ack-all', { method: 'POST' });
