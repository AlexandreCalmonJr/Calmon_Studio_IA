/**
 * Tokens OAuth dos conectores da Loja (GitHub, Google, Slack, Notion e
 * Microsoft) persistidos de forma criptografada no cérebro SQLite.
 *
 * O access token continua disponível em memória no router; aqui fica a cópia
 * cifrada (AES-256-GCM no mesmo cofre dos provedores) junto com o refresh
 * token e a expiração, para sobreviver a reinícios e permitir renovação sob
 * demanda quando o provedor expira o access token (Google e Microsoft).
 *
 * Sem `KEYVAULT_MASTER_KEY`/`JWT_SECRET` estável o registro não é decifrável
 * depois de reiniciar; nesse caso o conector precisa ser reconectado.
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { decryptProviderSecret, encryptProviderSecret } from '../providers/providerEngine.ts';
import type { IntegrationProviderId } from '../../frontend-antigo/services/store/integrationsCatalog.ts';

export type StoreOAuthProvider = 'github' | 'google' | 'slack' | 'notion' | 'microsoft';

export const OAUTH_TOKENS_NAMESPACE = 'integration_oauth_tokens';

export interface OAuthTokenRecord {
  connectorId: IntegrationProviderId;
  provider: StoreOAuthProvider;
  accessToken: string;
  refreshToken?: string;
  /** Epoch em ms; `null` quando o provedor não informa validade. */
  expiresAt?: number | null;
  scopes?: string;
  updatedAt: string;
}

interface StoredOAuthToken {
  connectorId: IntegrationProviderId;
  provider: StoreOAuthProvider;
  accessTokenCipher: string;
  refreshTokenCipher?: string;
  expiresAt?: number | null;
  scopes?: string;
  updatedAt: string;
}

type StoredOAuthTokens = Record<string, StoredOAuthToken>;

const REFRESH_ENDPOINTS: Partial<Record<StoreOAuthProvider, string>> = {
  google: 'https://oauth2.googleapis.com/token',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
};

/** Provedores cujo access token expira e pode ser renovado com refresh token. */
export const REFRESHABLE_OAUTH_PROVIDERS: ReadonlyArray<StoreOAuthProvider> = ['google', 'microsoft'];

function nowIso(): string {
  return new Date().toISOString();
}

function readStored(store?: LocalSqliteBrainStore | null): StoredOAuthTokens {
  if (!store) return {};
  try {
    const data = store.loadStateNamespace<StoredOAuthTokens>(OAUTH_TOKENS_NAMESPACE);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeStored(store: LocalSqliteBrainStore, data: StoredOAuthTokens): void {
  store.saveStateNamespace(OAUTH_TOKENS_NAMESPACE, data);
}

function tryDecrypt(cipher?: string): string {
  if (!cipher) return '';
  try {
    return decryptProviderSecret(cipher);
  } catch {
    return '';
  }
}

/** Grava (ou atualiza) o token do conector cifrado no SQLite. */
export function saveOAuthToken(
  store: LocalSqliteBrainStore | null | undefined,
  input: Omit<OAuthTokenRecord, 'updatedAt'> & { updatedAt?: string }
): void {
  if (!store) return;
  const key = String(input.connectorId);
  const current = readStored(store);
  const previous = current[key];
  // Um novo consentimento pode não devolver refresh_token (Google só envia na
  // primeira vez sem prompt=consent): preserva o anterior em vez de apagar.
  const refreshToken =
    (input.refreshToken || '').trim() || tryDecrypt(previous?.refreshTokenCipher);
  const stored: StoredOAuthToken = {
    connectorId: input.connectorId,
    provider: input.provider,
    accessTokenCipher: encryptProviderSecret(input.accessToken),
    expiresAt: input.expiresAt ?? null,
    scopes: input.scopes,
    updatedAt: input.updatedAt || nowIso(),
  };
  if (refreshToken) {
    stored.refreshTokenCipher = encryptProviderSecret(refreshToken);
  }
  current[key] = stored;
  writeStored(store, current);
}

/** Lê e decifra o token do conector; `null` se não existir ou não decifrar. */
export function loadOAuthToken(
  store: LocalSqliteBrainStore | null | undefined,
  connectorId: IntegrationProviderId
): OAuthTokenRecord | null {
  if (!store) return null;
  const stored = readStored(store)[String(connectorId)];
  if (!stored) return null;
  const accessToken = tryDecrypt(stored.accessTokenCipher);
  const refreshToken = tryDecrypt(stored.refreshTokenCipher);
  if (!accessToken && !refreshToken) return null;
  return {
    connectorId: stored.connectorId,
    provider: stored.provider,
    accessToken,
    refreshToken: refreshToken || undefined,
    expiresAt: stored.expiresAt ?? null,
    scopes: stored.scopes,
    updatedAt: stored.updatedAt,
  };
}

export function clearOAuthToken(
  store: LocalSqliteBrainStore | null | undefined,
  connectorId: IntegrationProviderId
): void {
  if (!store) return;
  const current = readStored(store);
  const key = String(connectorId);
  if (!(key in current)) return;
  delete current[key];
  writeStored(store, current);
}

/** Considera expirado com 60 s de margem para evitar usar token no limite. */
export function isOAuthTokenExpired(
  record: Pick<OAuthTokenRecord, 'expiresAt'>,
  now = Date.now(),
  skewMs = 60_000
): boolean {
  if (typeof record.expiresAt !== 'number' || !Number.isFinite(record.expiresAt)) {
    return false;
  }
  return record.expiresAt <= now + skewMs;
}

export interface RefreshOAuthTokenArgs {
  store?: LocalSqliteBrainStore | null;
  connectorId: IntegrationProviderId;
  provider: StoreOAuthProvider;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  now?: number;
}

/** Troca o refresh token por um novo access token e persiste o resultado. */
export async function refreshOAuthToken(
  args: RefreshOAuthTokenArgs
): Promise<OAuthTokenRecord | null> {
  const endpoint = REFRESH_ENDPOINTS[args.provider];
  if (!endpoint || !args.store || !args.clientId || !args.clientSecret) return null;
  const current = loadOAuthToken(args.store, args.connectorId);
  if (!current?.refreshToken) return null;

  const body = new URLSearchParams({
    client_id: args.clientId,
    client_secret: args.clientSecret,
    refresh_token: current.refreshToken,
    grant_type: 'refresh_token',
  });
  if (args.provider === 'microsoft' && current.scopes) {
    body.set('scope', current.scopes);
  }

  const fetchImpl = args.fetchImpl || fetch;
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    const accessToken = String(json.access_token || '').trim();
    if (!accessToken) return null;
    const now = args.now ?? Date.now();
    const expiresIn = Number(json.expires_in);
    const updated: OAuthTokenRecord = {
      ...current,
      accessToken,
      refreshToken: String(json.refresh_token || '').trim() || current.refreshToken,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : null,
      updatedAt: new Date(now).toISOString(),
    };
    saveOAuthToken(args.store, updated);
    return updated;
  } catch {
    return null;
  }
}

export interface ResolveOAuthAccessTokenArgs {
  store?: LocalSqliteBrainStore | null;
  connectorId: IntegrationProviderId;
  provider: StoreOAuthProvider;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  now?: number;
}

/**
 * Devolve um access token válido para o conector, renovando pelo refresh token
 * quando o atual expirou (Google/Microsoft). Vazio se não houver token.
 */
export async function resolveOAuthAccessToken(
  args: ResolveOAuthAccessTokenArgs
): Promise<string> {
  const current = loadOAuthToken(args.store, args.connectorId);
  if (!current) return '';
  if (current.accessToken && !isOAuthTokenExpired(current, args.now)) {
    return current.accessToken;
  }
  const refreshed = await refreshOAuthToken({
    store: args.store,
    connectorId: args.connectorId,
    provider: args.provider,
    clientId: args.clientId,
    clientSecret: args.clientSecret,
    fetchImpl: args.fetchImpl,
    now: args.now,
  });
  return refreshed?.accessToken || current.accessToken || '';
}
