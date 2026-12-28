/**
 * Credenciais dos canais pessoais do assistente (Google/Gmail, WhatsApp Cloud
 * API e Telegram) persistidas de forma criptografada no cérebro SQLite.
 *
 * A configuração principal é pela interface (Loja & Integrações →
 * Integrações & MCP → “Google, WhatsApp & Telegram”). Variáveis de ambiente
 * continuam aceitas como fallback para instalações antigas, mas a interface
 * tem precedência.
 *
 * Valores nunca voltam em texto puro nas APIs: o status expõe apenas `masked`.
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  decryptProviderSecret,
  encryptProviderSecret,
  maskApiKey,
} from '../providers/providerEngine.ts';

export type PersonalChannelId = 'google' | 'whatsapp' | 'telegram';

export const PERSONAL_CHANNEL_IDS: PersonalChannelId[] = ['google', 'whatsapp', 'telegram'];
export const PERSONAL_CHANNELS_NAMESPACE = 'assistant_channel_credentials';

export interface GoogleChannelValues {
  accessToken?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}

export interface WhatsAppChannelValues {
  accessToken?: string;
  phoneNumberId?: string;
}

export interface TelegramChannelValues {
  botToken?: string;
  chatId?: string;
}

export interface PersonalChannelValues {
  google: GoogleChannelValues;
  whatsapp: WhatsAppChannelValues;
  telegram: TelegramChannelValues;
}

export interface PersonalChannelFieldSpec {
  key: string;
  label: string;
  secret: boolean;
  hint?: string;
  envVar?: string;
}

export const CHANNEL_FIELDS: Record<PersonalChannelId, PersonalChannelFieldSpec[]> = {
  google: [
    {
      key: 'accessToken',
      label: 'Access token (Gmail/Calendar)',
      secret: true,
      hint: 'Token OAuth2 com escopos gmail.send, gmail.readonly e/ou calendar.readonly.',
      envVar: 'GOOGLE_ACCESS_TOKEN',
    },
    {
      key: 'refreshToken',
      label: 'Refresh token',
      secret: true,
      hint: 'Com refresh token + client id/secret o access token é renovado automaticamente.',
      envVar: 'GOOGLE_REFRESH_TOKEN',
    },
    {
      key: 'clientId',
      label: 'Client ID OAuth (Desktop app)',
      secret: false,
      envVar: 'GOOGLE_CLIENT_ID',
    },
    {
      key: 'clientSecret',
      label: 'Client secret OAuth',
      secret: true,
      envVar: 'GOOGLE_CLIENT_SECRET',
    },
  ],
  whatsapp: [
    {
      key: 'accessToken',
      label: 'Access token (WhatsApp Cloud API)',
      secret: true,
      hint: 'Token do usuário de sistema no Meta Business com whatsapp_business_messaging.',
      envVar: 'WHATSAPP_ACCESS_TOKEN',
    },
    {
      key: 'phoneNumberId',
      label: 'Phone Number ID',
      secret: false,
      hint: 'ID do número no Meta App Dashboard (API Setup).',
      envVar: 'WHATSAPP_PHONE_NUMBER_ID',
    },
  ],
  telegram: [
    {
      key: 'botToken',
      label: 'Token do bot (@BotFather)',
      secret: true,
      hint: 'Ex.: 123456789:ABCdef... gerado pelo /newbot no @BotFather.',
      envVar: 'TELEGRAM_BOT_TOKEN',
    },
    {
      key: 'chatId',
      label: 'Chat ID padrão (opcional)',
      secret: false,
      hint: 'Usado quando o comando não informa o destinatário.',
      envVar: 'TELEGRAM_CHAT_ID',
    },
  ],
};

interface StoredField {
  cipher: string;
  mask: string;
  updated_at: string;
}

interface StoredChannel {
  fields?: Record<string, StoredField>;
  updated_at?: string;
}

type StoredChannels = Partial<Record<PersonalChannelId, StoredChannel>>;

function nowIso(): string {
  return new Date().toISOString();
}

function readStored(store?: LocalSqliteBrainStore | null): StoredChannels {
  if (!store) return {};
  try {
    const data = store.loadStateNamespace<StoredChannels>(PERSONAL_CHANNELS_NAMESPACE);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeStored(store: LocalSqliteBrainStore, data: StoredChannels): void {
  store.saveStateNamespace(PERSONAL_CHANNELS_NAMESPACE, data);
}

function decryptField(field?: StoredField | null): string {
  if (!field?.cipher) return '';
  try {
    return decryptProviderSecret(field.cipher);
  } catch {
    return '';
  }
}

/** Valores em texto puro (interface primeiro, ambiente como fallback). */
export function getChannelRuntime(store?: LocalSqliteBrainStore | null): PersonalChannelValues {
  const stored = readStored(store);
  const env = process.env;
  const read = (channel: PersonalChannelId, key: string): string => {
    const fromStore = decryptField(stored[channel]?.fields?.[key]);
    if (fromStore) return fromStore;
    const spec = CHANNEL_FIELDS[channel].find((item) => item.key === key);
    const envValue = spec?.envVar ? String(env[spec.envVar] || '').trim() : '';
    return envValue;
  };
  return {
    google: {
      accessToken: read('google', 'accessToken'),
      refreshToken: read('google', 'refreshToken'),
      clientId: read('google', 'clientId'),
      clientSecret: read('google', 'clientSecret'),
    },
    whatsapp: {
      accessToken: read('whatsapp', 'accessToken'),
      phoneNumberId: read('whatsapp', 'phoneNumberId'),
    },
    telegram: {
      botToken: read('telegram', 'botToken'),
      chatId: read('telegram', 'chatId'),
    },
  };
}

/** Overrides para o despachante de canais (`channelsAndScheduler.ts`). */
export function getChannelCredentialOverrides(store?: LocalSqliteBrainStore | null): {
  telegram?: { botToken?: string };
  whatsapp?: { accessToken?: string; phoneNumberId?: string };
} {
  const runtime = getChannelRuntime(store);
  return {
    telegram: { botToken: runtime.telegram.botToken },
    whatsapp: {
      accessToken: runtime.whatsapp.accessToken,
      phoneNumberId: runtime.whatsapp.phoneNumberId,
    },
  };
}

export function getTelegramBotToken(store?: LocalSqliteBrainStore | null): string {
  return getChannelRuntime(store).telegram.botToken || '';
}

const isGoogleConfigured = (values: GoogleChannelValues): boolean =>
  Boolean(
    values.accessToken ||
      (values.refreshToken && values.clientId && values.clientSecret)
  );

/**
 * Access token do Google: usa o salvo (interface/ambiente) e, se só houver
 * refresh token + client id/secret, troca no endpoint oficial de token.
 */
export async function resolveGoogleAccessToken(
  store?: LocalSqliteBrainStore | null
): Promise<string> {
  const values = getChannelRuntime(store).google;
  if (values.accessToken) return values.accessToken;
  if (!values.refreshToken || !values.clientId || !values.clientSecret) return '';
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: values.clientId,
        client_secret: values.clientSecret,
        refresh_token: values.refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return '';
    const data = (await response.json()) as { access_token?: string };
    const token = String(data?.access_token || '').trim();
    if (!token) return '';
    if (store) {
      try {
        const stored = readStored(store);
        const channel = stored.google || { fields: {} };
        channel.fields = channel.fields || {};
        channel.fields.accessToken = {
          cipher: encryptProviderSecret(token),
          mask: maskApiKey(token),
          updated_at: nowIso(),
        };
        channel.updated_at = nowIso();
        stored.google = channel;
        writeStored(store, stored);
      } catch {
        // Cache do access token é otimização; o token novo segue valendo neste turno.
      }
    }
    return token;
  } catch {
    return '';
  }
}

export interface ChannelFieldStatus {
  key: string;
  label: string;
  secret: boolean;
  hint?: string;
  configured: boolean;
  masked: string;
  source: 'interface' | 'env' | null;
}

export interface ChannelStatus {
  id: PersonalChannelId;
  label: string;
  description: string;
  configured: boolean;
  stored: boolean;
  envConfigured: boolean;
  capabilities: string[];
  needs: string;
  docsUrl: string;
  fields: ChannelFieldStatus[];
  updatedAt: string | null;
}

const CHANNEL_META: Record<
  PersonalChannelId,
  {
    label: string;
    description: string;
    capabilities: string[];
    needs: string;
    docsUrl: string;
    envConfigured: (runtime: PersonalChannelValues) => boolean;
  }
> = {
  google: {
    label: 'Google (Gmail & Agenda)',
    description: 'Ler e enviar e-mails pelo Gmail e consultar eventos da agenda.',
    capabilities: ['Enviar e-mail (Gmail API)', 'Ler/resumir e-mails recentes', 'Agenda no briefing'],
    needs:
      'Access token OAuth2 ou refresh token + client id/secret. Crie um OAuth client “Desktop app” no Google Cloud Console e habilite a Gmail API (escopos gmail.send, gmail.readonly, calendar.readonly).',
    docsUrl: 'https://developers.google.com/identity/protocols/oauth2/native-app',
    envConfigured: (runtime) => isGoogleConfigured(runtime.google),
  },
  whatsapp: {
    label: 'WhatsApp (Cloud API)',
    description: 'Envio de mensagens pela API oficial do WhatsApp Business.',
    capabilities: [
      'Enviar mensagens (WhatsApp Cloud API)',
      'Leitura de conversas: não suportada pela API atual do app',
    ],
    needs:
      'Access token do sistema (Meta Business) e Phone Number ID do número no WhatsApp Cloud API. O envio fora da janela de 24h exige templates aprovados pela Meta.',
    docsUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/get-started',
    envConfigured: (runtime) =>
      Boolean(runtime.whatsapp.accessToken && runtime.whatsapp.phoneNumberId),
  },
  telegram: {
    label: 'Telegram',
    description: 'Receber e responder mensagens pelo bot do Telegram.',
    capabilities: ['Enviar mensagens', 'Ler mensagens recentes (getUpdates)'],
    needs:
      'Token do bot criado no @BotFather. Para ler as mensagens recentes o bot precisa ter conversas recebidas.',
    docsUrl: 'https://core.telegram.org/bots/api',
    envConfigured: (runtime) => Boolean(runtime.telegram.botToken),
  },
};

/** Status mascarado para a interface (nunca devolve segredo em texto puro). */
export function describePersonalChannels(
  store?: LocalSqliteBrainStore | null
): { channels: ChannelStatus[] } {
  const stored = readStored(store);
  const runtime = getChannelRuntime(store);
  const env = process.env;

  const channels = PERSONAL_CHANNEL_IDS.map((id): ChannelStatus => {
    const meta = CHANNEL_META[id];
    const values = runtime[id] as Record<string, string | undefined>;
    const storedChannel = stored[id];
    const fields = CHANNEL_FIELDS[id].map((spec): ChannelFieldStatus => {
      const storedField = storedChannel?.fields?.[spec.key];
      const storedValue = decryptField(storedField);
      const envValue = spec.envVar ? String(env[spec.envVar] || '').trim() : '';
      const value = values[spec.key] || '';
      const source: ChannelFieldStatus['source'] = storedValue
        ? 'interface'
        : envValue
          ? 'env'
          : null;
      return {
        key: spec.key,
        label: spec.label,
        secret: spec.secret,
        hint: spec.hint,
        configured: Boolean(value),
        masked: storedField?.mask || (value ? maskApiKey(value) : ''),
        source,
      };
    });
    const configured =
      id === 'google'
        ? isGoogleConfigured(runtime.google)
        : id === 'whatsapp'
          ? Boolean(runtime.whatsapp.accessToken && runtime.whatsapp.phoneNumberId)
          : Boolean(runtime.telegram.botToken);
    return {
      id,
      label: meta.label,
      description: meta.description,
      configured,
      stored: Boolean(
        storedChannel?.fields && Object.keys(storedChannel.fields).length > 0
      ),
      envConfigured: meta.envConfigured(runtime),
      capabilities: meta.capabilities,
      needs: meta.needs,
      docsUrl: meta.docsUrl,
      fields,
      updatedAt: storedChannel?.updated_at || null,
    };
  });

  return { channels };
}

/** Salva/atualiza campos de um canal na interface (criptografados). */
export function savePersonalChannel(
  store: LocalSqliteBrainStore,
  channel: PersonalChannelId,
  patch: Record<string, unknown>
): { channels: ChannelStatus[] } {
  const stored = readStored(store);
  const current = stored[channel] || { fields: {} };
  current.fields = current.fields || {};
  for (const spec of CHANNEL_FIELDS[channel]) {
    if (!(spec.key in patch)) continue;
    const raw = patch[spec.key];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) {
      delete current.fields[spec.key];
      continue;
    }
    if (value.length > 4096) {
      throw new Error(`Campo "${spec.label}" é longo demais.`);
    }
    current.fields[spec.key] = {
      cipher: encryptProviderSecret(value),
      mask: maskApiKey(value),
      updated_at: nowIso(),
    };
  }
  current.updated_at = nowIso();
  if (Object.keys(current.fields).length === 0) {
    delete stored[channel];
  } else {
    stored[channel] = current;
  }
  writeStored(store, stored);
  return describePersonalChannels(store);
}

/** Remove todas as credenciais salvas de um canal. */
export function clearPersonalChannel(
  store: LocalSqliteBrainStore,
  channel: PersonalChannelId
): { channels: ChannelStatus[] } {
  const stored = readStored(store);
  delete stored[channel];
  writeStored(store, stored);
  return describePersonalChannels(store);
}

export interface PersonalChannelTestResult {
  ok: boolean;
  message: string;
  latency_ms?: number;
}

/** Testa de verdade as credenciais configuradas no serviço externo do canal. */
export async function testPersonalChannel(
  store: LocalSqliteBrainStore | null | undefined,
  channel: PersonalChannelId
): Promise<PersonalChannelTestResult> {
  const started = Date.now();
  if (channel === 'google') {
    const token = await resolveGoogleAccessToken(store);
    if (!token) {
      return {
        ok: false,
        message:
          'Google não configurado: informe um access token ou refresh token + client id/secret.',
      };
    }
    try {
      const response = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(8000) }
      );
      const data = (await response.json().catch(() => ({}))) as {
        email?: string;
        scope?: string;
        error_description?: string;
      };
      if (!response.ok) {
        return {
          ok: false,
          message: `Google recusou o token (HTTP ${response.status}): ${data.error_description || 'token inválido ou expirado'}.`,
          latency_ms: Date.now() - started,
        };
      }
      const scopes = String(data.scope || '').split(/\s+/).filter(Boolean);
      return {
        ok: true,
        message: `Token Google válido${data.email ? ` (${data.email})` : ''}${scopes.length ? ` · ${scopes.length} escopo(s)` : ''}.`,
        latency_ms: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        message: `Não foi possível validar o token Google: ${error instanceof Error ? error.message : 'falha de rede'}.`,
        latency_ms: Date.now() - started,
      };
    }
  }

  if (channel === 'telegram') {
    const token = getTelegramBotToken(store);
    if (!token) {
      return { ok: false, message: 'Telegram não configurado: informe o token do bot.' };
    }
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`,
        { signal: AbortSignal.timeout(8000) }
      );
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: { username?: string; first_name?: string };
      };
      if (!response.ok || data.ok !== true) {
        return {
          ok: false,
          message: `Telegram recusou o token (HTTP ${response.status}): ${data.description || 'token inválido'}.`,
          latency_ms: Date.now() - started,
        };
      }
      return {
        ok: true,
        message: `Bot @${data.result?.username || data.result?.first_name || 'telegram'} autenticado.`,
        latency_ms: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        message: `Não foi possível falar com o Telegram: ${error instanceof Error ? error.message : 'falha de rede'}.`,
        latency_ms: Date.now() - started,
      };
    }
  }

  const whatsapp = getChannelRuntime(store).whatsapp;
  if (!whatsapp.accessToken || !whatsapp.phoneNumberId) {
    return {
      ok: false,
      message: 'WhatsApp não configurado: informe access token e Phone Number ID.',
    };
  }
  try {
    const response = await fetch(
      `https://graph.facebook.com/v20.0/${encodeURIComponent(whatsapp.phoneNumberId)}?fields=display_phone_number,verified_name`,
      {
        headers: { Authorization: `Bearer ${whatsapp.accessToken}` },
        signal: AbortSignal.timeout(8000),
      }
    );
    const data = (await response.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      error?: { message?: string };
    };
    if (!response.ok) {
      return {
        ok: false,
        message: `WhatsApp Cloud API recusou as credenciais (HTTP ${response.status}): ${data.error?.message || 'credenciais inválidas'}.`,
        latency_ms: Date.now() - started,
      };
    }
    return {
      ok: true,
      message: `WhatsApp conectado${data.display_phone_number ? ` (${data.display_phone_number}${data.verified_name ? ` · ${data.verified_name}` : ''})` : ''}.`,
      latency_ms: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      message: `Não foi possível falar com o WhatsApp Cloud API: ${error instanceof Error ? error.message : 'falha de rede'}.`,
      latency_ms: Date.now() - started,
    };
  }
}
