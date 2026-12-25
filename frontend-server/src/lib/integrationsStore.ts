/**
 * Loja de extensões: conectores de integração e context sets do backend.
 *
 * Fontes (`server/routes/integrationsRouter.ts`):
 * - GET    /integrations                         → { connectors, context_sets }
 * - PUT    /integrations/:id                     → conecta/configura um conector
 * - POST   /integrations/context-sets            → cria um context set
 * - PUT    /integrations/context-sets/:id/agents → agentes autorizados
 * - DELETE /integrations/context-sets/:id        → remove um context set
 */
import { API_BASE, apiJson } from './api';

export interface IntegrationConnector {
  id: string;
  name: string;
  tagline: string;
  connected: boolean;
  masked_token: string;
  target_ref: string;
  allowed_agents: string[];
  last_synced_at?: string | null;
  last_sync_summary?: string | null;
  metadata?: Record<string, unknown>;
}

export type ContextSetSourceType = 'markdown' | 'pdf' | 'github' | 'figma' | 'docs';

export interface ContextSet {
  id: string;
  name: string;
  description: string;
  source_type: ContextSetSourceType;
  source_ref: string;
  content?: string;
  token_estimate: number;
  allowed_agents: string[];
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface IntegrationsStorePayload {
  connectors: IntegrationConnector[];
  context_sets?: ContextSet[];
}

export interface IntegrationPatch {
  connected?: boolean;
  token?: string;
  target_ref?: string;
  allowed_agents?: string[];
}

export interface ContextSetInput {
  name: string;
  content: string;
  description?: string;
  source_type?: ContextSetSourceType;
  source_ref?: string;
  allowed_agents?: string[];
}

/** Categoria de apresentação por conector (o backend não tem esse campo). */
const CONNECTOR_CATEGORY: Record<string, string> = {
  github: 'Desenvolvimento',
  figma: 'Design',
  huggingface: 'Modelos de IA',
  google: 'Apps',
  gmail: 'E-mail e mensagens',
  google_drive: 'Arquivos',
  google_calendar: 'Agenda',
  slack: 'Comunicação',
  notion: 'Documentos',
  outlook: 'E-mail e mensagens',
};

export const categoryOf = (connector: IntegrationConnector): string =>
  CONNECTOR_CATEGORY[connector.id] ?? 'Conectores';

/** Provedor OAuth de cada conector; `null` quando a conexão é por token. */
const CONNECTOR_OAUTH_PROVIDER: Record<string, string> = {
  github: 'github',
  google: 'google',
  gmail: 'google',
  google_drive: 'google',
  google_calendar: 'google',
  slack: 'slack',
  notion: 'notion',
  outlook: 'microsoft',
};

export const oauthProviderOfConnector = (connector: IntegrationConnector): string | null =>
  CONNECTOR_OAUTH_PROVIDER[connector.id] ?? null;

export const fetchIntegrationsStore = (): Promise<IntegrationsStorePayload> =>
  apiJson<IntegrationsStorePayload>('/integrations');

export const saveIntegration = (
  id: string,
  patch: IntegrationPatch
): Promise<IntegrationConnector> =>
  apiJson<IntegrationConnector>(`/integrations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });

export const createContextSet = (input: ContextSetInput): Promise<ContextSet> =>
  apiJson<ContextSet>('/integrations/context-sets', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateContextSetAgents = (
  id: string,
  agentRoles: string[]
): Promise<ContextSet> =>
  apiJson<ContextSet>(
    `/integrations/context-sets/${encodeURIComponent(id)}/agents`,
    { method: 'PUT', body: JSON.stringify({ allowed_agents: agentRoles }) }
  );

export const deleteContextSet = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/integrations/context-sets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

// --- OAuth com credenciais do próprio usuário -----------------------------

export interface OAuthCredentialStatus {
  provider: string;
  configured: boolean;
  source: 'user' | 'env' | null;
  client_id_masked: string;
}

export const fetchOAuthStatus = (provider: string): Promise<OAuthCredentialStatus> =>
  apiJson<OAuthCredentialStatus>(`/integrations/oauth/${provider}/status`);

/** Guarda as credenciais só na memória do servidor desta instalação. */
export const saveOAuthCredentials = (
  provider: string,
  clientId: string,
  clientSecret: string
): Promise<OAuthCredentialStatus> =>
  apiJson<OAuthCredentialStatus>(`/integrations/oauth/${provider}/credentials`, {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
  });

export const clearOAuthCredentials = (provider: string): Promise<OAuthCredentialStatus> =>
  apiJson<OAuthCredentialStatus>(`/integrations/oauth/${provider}/credentials`, {
    method: 'DELETE',
  });

/** Início do fluxo OAuth (redireciona para o provedor pedir o login da conta). */
export const oauthStartUrl = (provider: string, connectorId?: string): string =>
  `${API_BASE}/integrations/oauth/${provider}/start${
    connectorId ? `?connector=${encodeURIComponent(connectorId)}` : ''
  }`;

/** URI de callback que o usuário registra no console do provedor. */
export const oauthRedirectUri = (provider: string): string =>
  `${window.location.origin}${API_BASE}/integrations/oauth/${provider}/callback`;

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Data curta em pt-BR (`18 Dez, 14:32`) ou `fallback` quando ausente. */
export function formatSyncDate(value?: string | null, fallback = 'Nunca sincronizado'): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  return `${String(date.getDate()).padStart(2, '0')} ${MONTHS[date.getMonth()]}, ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Busca por nome, tagline, categoria, destino ou agente autorizado. */
export function matchesConnectorQuery(connector: IntegrationConnector, query: string): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return [
    connector.name,
    connector.tagline,
    categoryOf(connector),
    connector.target_ref,
    ...(connector.allowed_agents ?? []),
  ].some((value) => typeof value === 'string' && value.toLowerCase().includes(term));
}
