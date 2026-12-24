/**
 * Credenciais pessoais do assistente (Google/Gmail, WhatsApp Cloud API e
 * Telegram), salvas criptografadas no backend pela interface — sem variáveis
 * de ambiente.
 */
import { apiJson } from './api';

export type PersonalChannelId = 'google' | 'whatsapp' | 'telegram';

export interface PersonalChannelFieldStatus {
  key: string;
  label: string;
  secret: boolean;
  hint?: string;
  configured: boolean;
  masked: string;
  source: 'interface' | 'env' | null;
}

export interface PersonalChannelStatus {
  id: PersonalChannelId;
  label: string;
  description: string;
  configured: boolean;
  stored: boolean;
  envConfigured: boolean;
  capabilities: string[];
  needs: string;
  docsUrl: string;
  fields: PersonalChannelFieldStatus[];
  updatedAt: string | null;
}

export interface PersonalChannelsResponse {
  channels: PersonalChannelStatus[];
}

export interface PersonalChannelTestResult {
  channel: PersonalChannelId;
  ok: boolean;
  message: string;
  latency_ms?: number;
}

export const fetchPersonalChannels = (): Promise<PersonalChannelsResponse> =>
  apiJson<PersonalChannelsResponse>('/assistant/channels');

export const savePersonalChannel = (
  channel: PersonalChannelId,
  values: Record<string, string>
): Promise<PersonalChannelsResponse> =>
  apiJson<PersonalChannelsResponse>(`/assistant/channels/${encodeURIComponent(channel)}`, {
    method: 'PUT',
    body: JSON.stringify(values),
  });

export const clearPersonalChannel = (
  channel: PersonalChannelId
): Promise<PersonalChannelsResponse> =>
  apiJson<PersonalChannelsResponse>(`/assistant/channels/${encodeURIComponent(channel)}`, {
    method: 'DELETE',
  });

export const testPersonalChannel = (
  channel: PersonalChannelId
): Promise<PersonalChannelTestResult> =>
  apiJson<PersonalChannelTestResult>(
    `/assistant/channels/${encodeURIComponent(channel)}/test`,
    { method: 'POST' }
  );
