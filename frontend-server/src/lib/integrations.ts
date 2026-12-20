/** Contratos de integrações (`/system/webhooks`). */
import { apiJson } from './api';

export interface WebhooksConfig {
  enabled?: boolean;
  discord_url?: string;
  slack_url?: string;
  custom_url?: string;
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  events?: string[];
}

export const fetchWebhooksConfig = (): Promise<WebhooksConfig> =>
  apiJson<WebhooksConfig>('/system/webhooks');

export const saveWebhooksConfig = (config: WebhooksConfig): Promise<WebhooksConfig> =>
  apiJson<WebhooksConfig>('/system/webhooks', {
    method: 'POST',
    body: JSON.stringify(config),
  });

export const testWebhooksNotification = (): Promise<{ status?: string; message?: string }> =>
  apiJson<{ status?: string; message?: string }>('/system/webhooks/test', { method: 'POST' });
