import crypto from 'node:crypto';
import {
  extractProviderHttpError,
  fetchWithTimeout,
  formatProviderNetworkError,
} from './providerHttpHelpers.ts';
import {
  ProviderRequestError,
  isRetryableStatus,
  parseRetryAfterMs,
  providerCircuits,
  withRetry,
} from '../security/resilience.ts';
import { redactSecrets } from '../security/redaction.ts';
import {
  markKeyRateLimited,
  recordKeyTokenUsage,
} from '../state/tokenQuotaManager.ts';
import type { ValidatedMultimodalAttachment } from '../studios/chatStudioLogic.ts';
import net from 'node:net';

export type ExternalProviderId =
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'nvidia'
  | 'groq'
  | 'openrouter'
  | 'xai'
  | 'custom';

export interface ExternalProviderMeta {
  id: ExternalProviderId;
  name: string;
  shortLabel: string;
  tier: 'primary' | 'secondary';
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  envVar: string;
  keyPrefixHint: string;
  protocol: 'anthropic' | 'openai_compatible';
  docsHint: string;
}

export const EXTERNAL_PROVIDERS: Record<ExternalProviderId, ExternalProviderMeta> = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    shortLabel: 'Anthropic',
    tier: 'primary',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    suggestedModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    envVar: 'ANTHROPIC_API_KEY',
    keyPrefixHint: 'sk-ant-...',
    protocol: 'anthropic',
    docsHint: 'Ideal para arquitetura de código, raciocínio longo e revisão técnica.',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI (GPT)',
    shortLabel: 'OpenAI',
    tier: 'primary',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    envVar: 'OPENAI_API_KEY',
    keyPrefixHint: 'sk-proj-... ou sk-...',
    protocol: 'openai_compatible',
    docsHint: 'Ecossistema amplo compatível com ferramentas, JSON estruturado e raciocínio rápido.',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortLabel: 'DeepSeek',
    tier: 'primary',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    envVar: 'DEEPSEEK_API_KEY',
    keyPrefixHint: 'sk-...',
    protocol: 'openai_compatible',
    docsHint: 'Excelente relação custo/desempenho para engenharia de software e raciocínio passo a passo.',
  },
  nvidia: {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    shortLabel: 'NVIDIA',
    tier: 'primary',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    suggestedModels: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'mistralai/mistral-large-4-1t-a52b',
      'moonshotai/kimi-k3.1-pro',
      'minimaxai/minimax-m3.1-flash',
    ],
    envVar: 'NVIDIA_API_KEY',
    keyPrefixHint: 'nvapi-...',
    protocol: 'openai_compatible',
    docsHint: 'Inferência acelerada NVIDIA NIM (Nemotron, MiniMax, Kimi, Mistral).',
  },
  groq: {
    id: 'groq',
    name: 'Groq Cloud',
    shortLabel: 'Groq',
    tier: 'secondary',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen-qwq-32b'],
    envVar: 'GROQ_API_KEY',
    keyPrefixHint: 'gsk_...',
    protocol: 'openai_compatible',
    docsHint: 'Inferência ultrarrápida em LPU para modelos abertos Llama e Qwen.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    shortLabel: 'OpenRouter',
    tier: 'secondary',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-3.5-sonnet',
    suggestedModels: ['anthropic/claude-3.5-sonnet', 'openai/gpt-4o-mini', 'deepseek/deepseek-r1'],
    envVar: 'OPENROUTER_API_KEY',
    keyPrefixHint: 'sk-or-v1-...',
    protocol: 'openai_compatible',
    docsHint: 'Roteador unificado com acesso a dezenas de modelos sob uma única chave.',
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    shortLabel: 'xAI Grok',
    tier: 'secondary',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-2-latest',
    suggestedModels: ['grok-2-latest', 'grok-beta'],
    envVar: 'XAI_API_KEY',
    keyPrefixHint: 'xai-...',
    protocol: 'openai_compatible',
    docsHint: 'Modelos Grok com protocolo compatível OpenAI.',
  },
  custom: {
    id: 'custom',
    name: 'Endpoint Compatível OpenAI',
    shortLabel: 'Custom API',
    tier: 'secondary',
    defaultBaseUrl: '',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: [],
    envVar: 'CUSTOM_LLM_API_KEY',
    keyPrefixHint: 'sk-...',
    protocol: 'openai_compatible',
    docsHint: 'Qualquer gateway HTTPS compatível com /v1/chat/completions (vLLM, LiteLLM, Together, Mistral).',
  },
};

export const EXTERNAL_PROVIDER_IDS: ExternalProviderId[] = [
  'anthropic',
  'openai',
  'deepseek',
  'nvidia',
  'groq',
  'openrouter',
  'xai',
  'custom',
];

export const VAULT_COOKIE_NAME = 'calmon_provider_vault';

export function isExternalProviderId(value: string): value is ExternalProviderId {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_PROVIDERS, String(value || '').toLowerCase());
}

export function normalizeProviderId(value: string): ExternalProviderId | null {
  const clean = String(value || '').trim().toLowerCase();
  if (isExternalProviderId(clean)) return clean;
  if (clean === 'claude') return 'anthropic';
  if (clean === 'grok') return 'xai';
  if (clean === 'nim' || clean === 'nvidia-nim') return 'nvidia';
  return null;
}

const EPHEMERAL_FALLBACK_SEED = crypto.randomBytes(32);

function deriveVaultKey(secretOverride?: string): Buffer {
  const raw = (secretOverride || process.env.KEYVAULT_MASTER_KEY || process.env.JWT_SECRET || '').trim();
  if (raw.length >= 16) {
    return crypto.createHash('sha256').update(`calmon-provider-vault-v1:${raw}`).digest();
  }
  return crypto.createHash('sha256').update(EPHEMERAL_FALLBACK_SEED).digest();
}

export function encryptProviderSecret(plaintext: string, secretOverride?: string): string {
  const clean = String(plaintext || '').trim();
  if (!clean) {
    throw new Error('A chave de API não pode estar vazia.');
  }
  const key = deriveVaultKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptProviderSecret(ciphertext: string, secretOverride?: string): string {
  const parts = String(ciphertext || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Formato de segredo criptografado inválido.');
  }
  const key = deriveVaultKey(secretOverride);
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const encrypted = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export interface CookieVaultEntry {
  provider: ExternalProviderId;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  isDefault: boolean;
  label?: string;
}

export interface CookieVaultEnvelope {
  ownerUserId: string;
  updatedAt: string;
  entries: Partial<Record<ExternalProviderId, CookieVaultEntry>>;
}

export function sealVaultCookieEnvelope(envelope: CookieVaultEnvelope, secretOverride?: string): string {
  const serialized = JSON.stringify(envelope);
  const sealed = encryptProviderSecret(serialized, secretOverride);
  return Buffer.from(sealed, 'utf8').toString('base64url');
}

export function unsealVaultCookieEnvelope(
  cookieValue: string | undefined | null,
  expectedOwnerUserId: string,
  secretOverride?: string
): CookieVaultEnvelope | null {
  if (!cookieValue) return null;
  try {
    const rawSealed = Buffer.from(String(cookieValue), 'base64url').toString('utf8');
    const jsonText = decryptProviderSecret(rawSealed, secretOverride);
    const parsed = JSON.parse(jsonText) as CookieVaultEnvelope;
    if (!parsed || parsed.ownerUserId !== expectedOwnerUserId || typeof parsed.entries !== 'object') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) out[name] = decodeURIComponent(val);
  }
  return out;
}

export function buildSecureVaultCookieHeader(value: string, isHttpsRequest: boolean, maxAgeSeconds = 60 * 60 * 24 * 30): string {
  const attrs = [
    `${VAULT_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/api/v1',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    isHttpsRequest ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttpsRequest) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function maskApiKey(apiKey: string): string {
  const clean = String(apiKey || '').trim();
  if (clean.length <= 8) {
    return '••••••';
  }
  const dashIdx = clean.indexOf('-');
  const prefixLen = dashIdx > 0 && dashIdx < 6 ? dashIdx + 2 : 4;
  const prefix = clean.slice(0, Math.min(6, Math.max(3, prefixLen)));
  const suffix = clean.slice(-4);
  return `${prefix}••••${suffix}`;
}

function isBlockedPrivateIp(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized === 'metadata.google.internal' ||
    normalized === 'metadata' ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(normalized);
  if (ipVersion === 4) {
    const octets = normalized.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:169.254.') ||
      normalized.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
  }
  return false;
}

export function validateProviderBaseUrl(
  provider: ExternalProviderId,
  rawUrl?: string
): { valid: boolean; normalizedUrl: string; error?: string } {
  const meta = EXTERNAL_PROVIDERS[provider];
  const candidate = String(rawUrl || '').trim() || meta.defaultBaseUrl;
  if (!candidate) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Informe uma URL HTTPS válida para o endpoint personalizado.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL de endpoint inválida. Utilize o formato https://api.exemplo.com/v1.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Por segurança, endpoints de provedores externos devem usar HTTPS.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Não inclua credenciais embutidas na URL do provedor.',
    };
  }

  if (isBlockedPrivateIp(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Endereços locais, privados ou de metadados de nuvem não são permitidos como provedor externo.',
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString().replace(/\/+$/, ''),
  };
}

export function inferExternalProviderFromModel(modelName?: string): ExternalProviderId | null {
  const m = String(modelName || '').trim().toLowerCase();
  if (!m) return null;
  if (m.startsWith('claude-') || m.startsWith('anthropic/')) return 'anthropic';
  if (
    m.startsWith('gpt-') ||
    m.startsWith('o1-') ||
    m.startsWith('o3-') ||
    m.startsWith('o4-') ||
    m === 'o1' ||
    m === 'o3-mini' ||
    m.startsWith('chatgpt-')
  ) {
    return 'openai';
  }
  if (m.startsWith('deepseek-chat') || m.startsWith('deepseek-reasoner') || m.startsWith('deepseek/')) {
    return 'deepseek';
  }
  if (m.startsWith('grok-')) return 'xai';
  if (
    m.startsWith('nvidia/') ||
    m.startsWith('minimaxai/') ||
    m.startsWith('moonshotai/') ||
    m.startsWith('mistralai/') ||
    m.startsWith('z-ai/') ||
    m.startsWith('stepfun-ai/') ||
    m.startsWith('poolside/')
  ) {
    return 'nvidia';
  }
  if (m.includes('/') && !m.startsWith('hf.co/')) return 'openrouter';
  return null;
}

export interface ResolvedExternalCredential {
  provider: ExternalProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  source: 'session_vault' | 'http_only_cookie' | 'env';
  keyId?: string;
  label?: string;
}

export function getEnvProviderCredential(provider: ExternalProviderId): ResolvedExternalCredential | null {
  const meta = EXTERNAL_PROVIDERS[provider];
  if (!meta) return null;
  const apiKey = (process.env[meta.envVar] || '').trim();
  if (!apiKey) return null;

  const customBase =
    provider === 'custom'
      ? (process.env.CUSTOM_LLM_BASE_URL || '').trim()
      : meta.defaultBaseUrl;
  const check = validateProviderBaseUrl(provider, customBase);
  if (!check.valid) return null;

  const model =
    provider === 'custom'
      ? (process.env.CUSTOM_LLM_MODEL || meta.defaultModel).trim()
      : meta.defaultModel;

  return {
    provider,
    apiKey,
    baseUrl: check.normalizedUrl,
    model,
    source: 'env',
    label: `${meta.name} (Variável de Ambiente)`,
  };
}

export interface ProviderTestResult {
  ok: boolean;
  provider: ExternalProviderId;
  status_code: number;
  latency_ms: number;
  endpoint_host: string;
  models_detected: string[];
  message: string;
}

export type ModelSupportVerdict = 'supported' | 'unsupported' | 'unknown';

export interface ProviderModelProbeResult {
  verdict: ModelSupportVerdict;
  status_code: number;
  latency_ms: number;
  message: string;
}

const MODEL_UNSUPPORTED_PATTERN =
  /model[^.]{0,60}(not found|not exist|does not exist|unavailable|decommissioned|deprecated|unsupported|invalid|unknown|no longer)|no such model|not a valid model|unsupported model|end[- ]of[- ]life|has been deprecated|has been decommissioned|was retired/i;

/**
 * Classifica a resposta de um smoke test de modelo.
 *
 * Só marcamos `unsupported` quando o provedor diz explicitamente que o modelo
 * não existe/foi descontinuado. Erros transitórios (timeout, 429, 5xx) e
 * problemas de credencial ficam como `unknown` para não bloquear o salvamento
 * de uma chave que está correta.
 */
export function classifyModelProbeOutcome(status: number, bodyText: string): ModelSupportVerdict {
  if (status >= 200 && status < 300) return 'supported';
  if (status === 404 || status === 410) return 'unsupported';
  if (MODEL_UNSUPPORTED_PATTERN.test(String(bodyText || ''))) return 'unsupported';
  return 'unknown';
}

/**
 * Faz uma completion mínima (`max_tokens: 1`) para confirmar que o modelo
 * escolhido responde. Usado no salvamento das chaves para evitar fixar um
 * modelo EOL como default.
 */
export async function probeProviderModelSupport(input: {
  provider: ExternalProviderId;
  apiKey: string;
  baseUrl?: string;
  model: string;
  timeoutMs?: number;
}): Promise<ProviderModelProbeResult> {
  const model = String(input.model || '').trim();
  const apiKey = String(input.apiKey || '').trim();
  const start = Date.now();
  if (!model) {
    return {
      verdict: 'unknown',
      status_code: 0,
      latency_ms: 0,
      message: 'Nenhum modelo informado para o teste rápido.',
    };
  }
  if (!apiKey) {
    return {
      verdict: 'unknown',
      status_code: 0,
      latency_ms: 0,
      message: 'Sem chave de API para testar o modelo.',
    };
  }

  const urlCheck = validateProviderBaseUrl(input.provider, input.baseUrl);
  if (!urlCheck.valid) {
    return {
      verdict: 'unknown',
      status_code: 0,
      latency_ms: 0,
      message: urlCheck.error || 'Endpoint inválido.',
    };
  }

  const meta = EXTERNAL_PROVIDERS[input.provider];
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 5000, 1000), 10000);
  const anthropic = meta.protocol === 'anthropic';

  try {
    const response = await fetchWithTimeout(
      anthropic
        ? `${urlCheck.normalizedUrl.replace(/\/v1$/i, '')}/v1/messages`
        : `${urlCheck.normalizedUrl}/chat/completions`,
      {
        method: 'POST',
        headers: anthropic
          ? {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
              'User-Agent': 'calmon-ai-hub',
            }
          : {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Authorization: `Bearer ${apiKey}`,
              'User-Agent': 'calmon-ai-hub',
            },
        body: JSON.stringify(
          anthropic
            ? {
                model,
                max_tokens: 1,
                messages: [{ role: 'user', content: 'ping' }],
              }
            : {
                model,
                max_tokens: 1,
                stream: false,
                messages: [{ role: 'user', content: 'ping' }],
              }
        ),
      },
      timeoutMs
    );

    const bodyText = await response.text().catch(() => '');
    const latency_ms = Date.now() - start;
    let detail = `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string }; message?: string };
      const raw = parsed?.error?.message || parsed?.message;
      if (raw) detail = `${detail}: ${String(raw).split(apiKey).join('[chave oculta]').slice(0, 180)}`;
    } catch {
      // corpo não-JSON
    }

    return {
      verdict: classifyModelProbeOutcome(response.status, bodyText),
      status_code: response.status,
      latency_ms,
      message: detail,
    };
  } catch (err) {
    return {
      verdict: 'unknown',
      status_code: 0,
      latency_ms: Date.now() - start,
      message: formatProviderNetworkError(err, meta.shortLabel),
    };
  }
}

export async function testExternalProviderConnection(input: {
  provider: ExternalProviderId;
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<ProviderTestResult> {
  const urlCheck = validateProviderBaseUrl(input.provider, input.baseUrl);
  if (!urlCheck.valid) {
    return {
      ok: false,
      provider: input.provider,
      status_code: 400,
      latency_ms: 0,
      endpoint_host: '',
      models_detected: [],
      message: urlCheck.error || 'Endpoint inválido.',
    };
  }

  let endpointHost = '';
  try {
    endpointHost = new URL(urlCheck.normalizedUrl).host;
  } catch {
    endpointHost = '';
  }

  const apiKey = String(input.apiKey || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      provider: input.provider,
      status_code: 400,
      latency_ms: 0,
      endpoint_host: endpointHost,
      models_detected: [],
      message: 'Informe uma chave de API válida antes de testar a conexão.',
    };
  }

  const meta = EXTERNAL_PROVIDERS[input.provider];
  const start = Date.now();

  try {
    const endpoint =
      meta.protocol === 'anthropic'
        ? `${urlCheck.normalizedUrl.replace(/\/v1$/i, '')}/v1/models`
        : `${urlCheck.normalizedUrl}/models`;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'calmon-ai-hub',
    };

    if (meta.protocol === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
      if (input.provider === 'openrouter') {
        headers['X-Title'] = 'Calmon Studio';
      }
    }

    const response = await fetchWithTimeout(
      endpoint,
      { method: 'GET', headers },
      input.timeoutMs || 8000
    );

    const latency_ms = Date.now() - start;
    if (!response.ok) {
      const detail = await extractProviderHttpError(response, apiKey);
      const friendly =
        response.status === 401 || response.status === 403
          ? `Credencial recusada por ${meta.shortLabel} (${detail}). Verifique se a chave está ativa e sem espaços extras.`
          : `Falha ao validar ${meta.shortLabel} (${detail}).`;
      return {
        ok: false,
        provider: input.provider,
        status_code: response.status,
        latency_ms,
        endpoint_host: endpointHost,
        models_detected: [],
        message: friendly,
      };
    }

    const payload = (await response.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
    const detected = Array.isArray(payload?.data)
      ? Array.from(
          new Set(
            payload.data
              .map((item) => String(item?.id || '').trim())
              .filter(Boolean)
          )
        )
          .sort((a, b) => a.localeCompare(b))
          .slice(0, 250)
      : [];

    return {
      ok: true,
      provider: input.provider,
      status_code: response.status,
      latency_ms,
      endpoint_host: endpointHost,
      models_detected: detected,
      message:
        detected.length > 0
          ? `Conexão autenticada com ${meta.shortLabel} em ${latency_ms} ms (${detected.length}+ modelos disponíveis).`
          : `Conexão autenticada com ${meta.shortLabel} em ${latency_ms} ms.`,
    };
  } catch (err: any) {
    return {
      ok: false,
      provider: input.provider,
      status_code: 0,
      latency_ms: Date.now() - start,
      endpoint_host: endpointHost,
      models_detected: [],
      message: formatProviderNetworkError(err, meta.shortLabel),
    };
  }
}

export interface GeminiServerHealthResult {
  configured: boolean;
  ok: boolean;
  status_code: number;
  latency_ms: number;
  endpoint_host: string;
  model: string;
  checked_at: string;
  message: string;
}

export async function testGeminiServerConnection(timeoutMs = 8000): Promise<GeminiServerHealthResult> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const checked_at = new Date().toISOString();
  const endpoint_host = 'generativelanguage.googleapis.com';
  const model = 'gemini-4-hydrogen';

  if (!apiKey) {
    return {
      configured: false,
      ok: false,
      status_code: 0,
      latency_ms: 0,
      endpoint_host,
      model,
      checked_at,
      message: 'GEMINI_API_KEY não configurada no ambiente do servidor.',
    };
  }

  const start = Date.now();

  try {
    const response = await fetchWithTimeout(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': apiKey,
          'User-Agent': 'calmon-ai-hub',
        },
      },
      timeoutMs
    );

    const latency_ms = Date.now() - start;
    if (!response.ok) {
      return {
        configured: true,
        ok: false,
        status_code: response.status,
        latency_ms,
        endpoint_host,
        model,
        checked_at,
        message: `Google Gemini respondeu HTTP ${response.status} em ${latency_ms} ms.`,
      };
    }

    return {
      configured: true,
      ok: true,
      status_code: response.status,
      latency_ms,
      endpoint_host,
      model,
      checked_at,
      message: `Google Gemini operacional em ${latency_ms} ms.`,
    };
  } catch (err: any) {
    return {
      configured: true,
      ok: false,
      status_code: 0,
      latency_ms: Date.now() - start,
      endpoint_host,
      model,
      checked_at,
      message: formatProviderNetworkError(err, 'Google Gemini'),
    };
  }
}

const REASONING_MODEL_PATTERN = /(reasoner|deepseek-r|o1|o3|o4|thinking|minimax-m|kimi-k|qwq|grok-3|claude-3-7|claude-opus)/i;

/**
 * Modelos de raciocínio podem levar mais tempo até o primeiro token.
 * O timeout de conexão/TTFT é maior nesses casos; o restante do fluxo usa
 * limites menores no chamador quando aplicável.
 */
export function resolveProviderTtftTimeoutMs(model?: string, explicitTimeoutMs?: number): number {
  if (Number.isFinite(Number(explicitTimeoutMs)) && Number(explicitTimeoutMs) > 0) {
    return Number(explicitTimeoutMs);
  }
  return REASONING_MODEL_PATTERN.test(String(model || '')) ? 60_000 : 45_000;
}

interface ResilientJsonRequestInput {
  provider: ExternalProviderId;
  label: string;
  url: string;
  init: RequestInit;
  timeoutMs: number;
  signal?: AbortSignal | null;
  maxRetries?: number;
  secretToMask?: string;
  keyId?: string;
  correlationId?: string;
}

/**
 * Executa um POST idempotente com Circuit Breaker + Retry (Full Jitter) e
 * AbortController encadeado. Retorna apenas respostas 2xx; erros transitórios
 * são repetidos, erros de credencial/payload são propagados de imediato.
 */
async function resilientProviderRequest(input: ResilientJsonRequestInput): Promise<Response> {
  const breaker = providerCircuits.get(input.provider);
  return withRetry(
    async () => {
      if (!breaker.canRequest()) {
        throw new ProviderRequestError(
          `${input.label} está temporariamente indisponível (circuit breaker aberto; nova tentativa em ~${Math.max(
            1,
            Math.ceil(breaker.retryInMs() / 1000)
          )}s).`,
          { retryable: false, code: 'circuit_open' }
        );
      }

      let response: Response;
      try {
        response = await fetchWithTimeout(input.url, input.init, input.timeoutMs, input.signal);
      } catch (err) {
        if (input.signal?.aborted) {
          throw new ProviderRequestError(formatProviderNetworkError(err, input.label), {
            retryable: false,
            code: 'client_aborted',
            cause: err,
          });
        }
        breaker.onFailure();
        throw new ProviderRequestError(formatProviderNetworkError(err, input.label), {
          retryable: true,
          code: 'network_error',
          cause: err,
        });
      }

      if (!response.ok) {
        if (response.status === 429 && input.keyId) {
          markKeyRateLimited(input.keyId);
        }
        const detail = redactSecrets(await extractProviderHttpError(response, input.secretToMask, 220));
        const retryable = isRetryableStatus(response.status);
        if (retryable) {
          breaker.onFailure();
        } else {
          breaker.onSuccess();
        }
        throw new ProviderRequestError(`${input.label} retornou erro: ${detail}`, {
          status: response.status,
          retryable,
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')) ?? undefined,
          code: retryable ? 'transient_provider_error' : 'provider_rejected_request',
        });
      }

      breaker.onSuccess();
      return response;
    },
    {
      maxRetries: input.maxRetries ?? 2,
      signal: input.signal || undefined,
      onRetry: ({ attempt, delayMs, error }) => {
        const status = error instanceof ProviderRequestError ? error.status : undefined;
        console.warn(
          JSON.stringify({
            event: 'gen_ai.provider_retry',
            correlation_id: input.correlationId || null,
            provider: input.provider,
            label: input.label,
            attempt: attempt + 1,
            status: status ?? null,
            delay_ms: delayMs,
            error_code: error instanceof ProviderRequestError ? error.code : 'unknown',
          })
        );
      },
    }
  );
}

/**
 * Telemetria GenAI estruturada (formato JSON de linha única) com correlação.
 * Nunca inclui prompts, credenciais ou conteúdo do usuário.
 */
function logProviderSuccess(input: {
  correlationId?: string;
  provider: ExternalProviderId;
  requestedModel: string;
  modelUsed: string;
  latencyMs: number;
  promptChars: number;
  outputChars: number;
}): void {
  console.info(
    JSON.stringify({
      event: 'gen_ai.provider_call',
      correlation_id: input.correlationId || null,
      provider: input.provider,
      model_requested: input.requestedModel,
      model_effective: input.modelUsed,
      latency_ms: input.latencyMs,
      prompt_tokens_est: Math.max(1, Math.ceil(input.promptChars / 4)),
      completion_tokens_est: Math.max(1, Math.ceil(input.outputChars / 4)),
      status: 'success',
    })
  );
}

/** Declaração neutra de ferramenta (JSON Schema) para provedores externos. */
export interface ExternalToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Executor de ferramentas: mesmo gateway/política do caminho Gemini. */
export interface ExternalToolRunner {
  declarations: ExternalToolSpec[];
  execute: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ summary: string; data: Record<string, unknown> }>;
  onToolStep?: (event: { tool: string; phase: 'start' | 'done'; summary: string }) => void;
  /** Rodadas máximas; a última é sempre sem ferramentas para forçar texto. */
  maxRounds?: number;
}

const MAX_TOOL_ROUNDS = 4;
const MAX_TOOL_RESULT_CHARS = 8_000;

interface AnthropicBlock {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

function toolRounds(tools?: ExternalToolRunner): number {
  if (!tools || tools.declarations.length === 0) return 1;
  const requested = Number(tools.maxRounds) || MAX_TOOL_ROUNDS;
  return Math.max(1, Math.min(MAX_TOOL_ROUNDS, Math.trunc(requested)));
}

interface OpenAiStreamToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAiStreamDelta {
  content?: unknown;
  reasoning_content?: unknown;
  /** OpenRouter e alguns gateways usam `reasoning` em vez de `reasoning_content`. */
  reasoning?: unknown;
  tool_calls?: OpenAiStreamToolCallDelta[];
}

export interface OpenAiStreamResult {
  content: string;
  reasoning: string;
  toolCalls: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
  contentEvents: number;
  reasoningEvents: number;
  /** `[DONE]` recebido ou `finish_reason` presente. */
  done: boolean;
}

function openAiContentToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        const rec = part as { text?: unknown } | null;
        return typeof rec?.text === 'string' ? rec.text : '';
      })
      .join('');
  }
  return '';
}

/**
 * Consome um stream SSE no formato OpenAI (`data: {...}` / `data: [DONE]`).
 *
 * - Linhas são bufferizadas: um chunk de rede pode cortar uma linha JSON ao meio.
 * - `delta.content` é repassado incrementalmente via `onToken`.
 * - `delta.reasoning_content` (e `delta.reasoning`) é acumulado em `reasoning`
 *   e NÃO é emitido como token: o contrato SSE público da UI só possui o evento
 *   `token` (texto). O raciocínio continua disponível no payload final
 *   (`done.reasoning`) e o chamador registra atividade em log.
 * - `delta.tool_calls` é agregado por `index` (id/nome/argumentos fragmentados).
 * - Erros no meio do stream, abort do cliente e inatividade viram
 *   `ProviderRequestError`; conteúdo já emitido não é repetido.
 */
export async function consumeOpenAiSseStream(
  response: Response,
  options: {
    onToken?: (chunk: string) => void;
    signal?: AbortSignal | null;
    /** Tempo máximo sem bytes no stream (após os headers). 0 desativa. */
    idleTimeoutMs?: number;
    label?: string;
  } = {}
): Promise<OpenAiStreamResult> {
  const label = options.label || 'Provedor';
  const signal = options.signal || null;
  const idleTimeoutMs = Math.max(0, Number(options.idleTimeoutMs) || 0);
  if (!response.body) {
    throw new ProviderRequestError(`${label} retornou um stream sem corpo legível.`, {
      retryable: false,
      code: 'stream_error',
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let pendingData: string[] = [];
  let pendingEvent = '';
  let content = '';
  let reasoning = '';
  let contentEvents = 0;
  let reasoningEvents = 0;
  let done = false;
  let finishReason: string | null = null;
  const toolCallParts = new Map<number, { id: string; type: string; name: string; args: string }>();

  const abortError = (): ProviderRequestError =>
    new ProviderRequestError(`Requisição para ${label} cancelada pelo cliente.`, {
      retryable: false,
      code: 'client_aborted',
    });

  const pushReasoning = (piece: string): void => {
    if (!piece) return;
    reasoning += piece;
    reasoningEvents += 1;
  };
  const pushContent = (piece: string): void => {
    if (!piece) return;
    content += piece;
    contentEvents += 1;
    options.onToken?.(piece);
  };
  const mergeToolCalls = (calls: OpenAiStreamToolCallDelta[]): void => {
    for (let pos = 0; pos < calls.length; pos += 1) {
      const call = calls[pos];
      if (!call || typeof call !== 'object') continue;
      const index = Number.isInteger(call.index) ? Number(call.index) : pos;
      const entry = toolCallParts.get(index) || { id: '', type: 'function', name: '', args: '' };
      if (call.id) entry.id = String(call.id);
      if (call.type) entry.type = String(call.type);
      if (call.function?.name) entry.name += String(call.function.name);
      if (call.function?.arguments) entry.args += String(call.function.arguments);
      toolCallParts.set(index, entry);
    }
  };

  const handlePayload = (raw: string, eventName = ''): void => {
    const payload = raw.trim();
    if (!payload) return;
    if (payload === '[DONE]') {
      done = true;
      return;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(payload);
    } catch {
      // Linha parcial/keep-alive não-JSON: o frame completo é processado depois.
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    if (eventName === 'error' || parsed.error || parsed.type === 'error' || parsed.object === 'error') {
      const rawDetail =
        parsed?.error?.message || parsed?.error?.type || parsed?.message || parsed?.error || 'erro no stream';
      throw new ProviderRequestError(
        `${label} interrompeu o stream: ${String(rawDetail).slice(0, 180)}`,
        { retryable: false, code: 'stream_error' }
      );
    }
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
    if (!choice) return;
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
    if (choice.delta && typeof choice.delta === 'object') {
      const delta = choice.delta as OpenAiStreamDelta;
      pushReasoning(
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : ''
      );
      pushContent(openAiContentToText(delta.content));
      if (Array.isArray(delta.tool_calls)) mergeToolCalls(delta.tool_calls);
    }
    if (choice.message && typeof choice.message === 'object') {
      // Alguns gateways devolvem a mensagem completa dentro de um frame SSE.
      const message = choice.message as {
        content?: unknown;
        reasoning_content?: unknown;
        tool_calls?: unknown;
      };
      pushReasoning(typeof message.reasoning_content === 'string' ? message.reasoning_content : '');
      pushContent(openAiContentToText(message.content));
      if (Array.isArray(message.tool_calls)) {
        mergeToolCalls(
          message.tool_calls.map((call: OpenAiStreamToolCallDelta, index: number) => ({
            ...call,
            index: Number.isInteger(call?.index) ? call.index : index,
          }))
        );
      }
    }
  };

  const dispatchPending = (): void => {
    if (pendingData.length === 0) return;
    const payload = pendingData.join('\n');
    const eventName = pendingEvent;
    pendingData = [];
    pendingEvent = '';
    handlePayload(payload, eventName);
  };

  const processLine = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line) {
      dispatchPending();
      return;
    }
    if (line.startsWith(':')) return; // comentário/keep-alive
    if (line.startsWith('event:')) {
      pendingEvent = line.slice(6).trim();
      return;
    }
    if (!line.startsWith('data:')) return; // id:, retry: não carregam o delta
    const data = line.slice(5).replace(/^ /, '');
    pendingData.push(data);
    if (data.trim() === '[DONE]') {
      dispatchPending();
      return;
    }
    // OpenAI envia um JSON completo por linha `data:`; despacha já para não
    // esperar o próximo frame. JSON multi-linha fica pendente até a linha vazia.
    let completeJson = false;
    try {
      JSON.parse(data);
      completeJson = true;
    } catch {
      // aguarda o restante do frame
    }
    if (completeJson) dispatchPending();
  };

  const readWithGuards = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
    if (signal?.aborted) throw abortError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let removeAbort: (() => void) | undefined;
    const guards: Array<Promise<never>> = [];
    if (idleTimeoutMs > 0) {
      guards.push(
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new ProviderRequestError(
                `Tempo limite de inatividade (${idleTimeoutMs}ms) no stream de ${label}.`,
                { retryable: false, code: 'stream_timeout' }
              )
            );
          }, idleTimeoutMs);
          (timer as { unref?: () => void }).unref?.();
        })
      );
    }
    if (signal) {
      guards.push(
        new Promise<never>((_resolve, reject) => {
          const onAbort = () => reject(abortError());
          signal.addEventListener('abort', onAbort, { once: true });
          removeAbort = () => signal.removeEventListener('abort', onAbort);
        })
      );
    }
    try {
      return guards.length > 0 ? await Promise.race([reader.read(), ...guards]) : await reader.read();
    } finally {
      if (timer) clearTimeout(timer);
      removeAbort?.();
    }
  };

  try {
    while (!done) {
      const { done: streamDone, value } = await readWithGuards();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
        if (done) break;
      }
    }
    if (!done) {
      buffer += decoder.decode();
      if (buffer) processLine(buffer);
      dispatchPending();
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // lock já liberado
    }
  }

  if (!done && !finishReason && contentEvents === 0 && reasoningEvents === 0 && toolCallParts.size === 0) {
    throw new ProviderRequestError(
      `${label} encerrou o stream antes de enviar qualquer conteúdo.`,
      { retryable: false, code: 'stream_interrupted' }
    );
  }

  return {
    content,
    reasoning,
    toolCalls: Array.from(toolCallParts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, entry]) => ({
        id: entry.id || undefined,
        type: entry.type || 'function',
        function: { name: entry.name, arguments: entry.args },
      })),
    contentEvents,
    reasoningEvents,
    done: done || Boolean(finishReason),
  };
}

export async function runExternalProviderChat(input: {
  credential: ResolvedExternalCredential;
  systemInstruction: string;
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string; reasoning_content?: string }>;
  attachments?: ValidatedMultimodalAttachment[];
  requestedModel?: string;
  timeoutMs?: number;
  signal?: AbortSignal | null;
  maxRetries?: number;
  correlationId?: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
  temperature?: number;
  responseFormat?: Record<string, unknown>;
  /** F6-B: ferramentas nativas (tool_use/tool_calls) quando a flag libera. */
  tools?: ExternalToolRunner;
  /**
   * Quando presente, provedores OpenAI-compatible recebem `stream: true` e os
   * tokens de texto são repassados incrementalmente. Sem callback, o caminho
   * não-streaming permanece intacto.
   */
  onToken?: (chunk: string) => void;
}): Promise<{
  text: string;
  reasoning: string;
  latencyMs: number;
  modelUsed: string;
  provider: ExternalProviderId;
  toolCallsExecuted: Array<{ tool: string; summary: string }>;
  /** Tempo até o primeiro token repassado (quando houve streaming). */
  ttftMs?: number;
}> {
  const { credential } = input;
  const meta = EXTERNAL_PROVIDERS[credential.provider];
  const urlCheck = validateProviderBaseUrl(credential.provider, credential.baseUrl);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error || `Endpoint inválido para ${meta.name}.`);
  }

  const modelUsed = (input.requestedModel || credential.model || meta.defaultModel).trim();
  const start = Date.now();
  const timeoutMs = resolveProviderTtftTimeoutMs(modelUsed, input.timeoutMs);
  const historyTurns = Array.isArray(input.history)
    ? input.history
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && String(h.content || '').trim())
        .map((h) => {
          const turn: Record<string, unknown> = { role: h.role, content: String(h.content) };
          if (h.role === 'assistant' && h.reasoning_content) {
            turn.reasoning_content = String(h.reasoning_content);
          }
          return turn;
        })
    : [];

  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  const textAttachmentsNote = attachments
    .filter((a) => a.kind === 'text' && a.textContent)
    .map((a) => `\n\n[Anexo: ${a.name}]\n${a.textContent}`)
    .join('');
  const promptWithTextAttachments = `${input.prompt}${textAttachmentsNote}`;

  if (meta.protocol === 'anthropic') {
    const mediaAttachments = attachments.filter((a) => (a.kind === 'image' || a.kind === 'pdf') && a.dataBase64);
    const anthropicUserContent: unknown =
      mediaAttachments.length > 0
        ? [
            ...mediaAttachments.map((att) =>
              att.kind === 'pdf'
                ? {
                    type: 'document',
                    source: { type: 'base64', media_type: 'application/pdf', data: att.dataBase64 },
                  }
                : {
                    type: 'image',
                    source: { type: 'base64', media_type: att.mimeType, data: att.dataBase64 },
                  }
            ),
            { type: 'text', text: promptWithTextAttachments },
          ]
        : promptWithTextAttachments;

    const anthropicMessages: Array<Record<string, unknown>> = [
      ...historyTurns.map((h) => ({ role: h.role, content: h.content })),
      { role: 'user', content: anthropicUserContent },
    ];
    const anthropicTools = input.tools?.declarations.length
      ? input.tools.declarations.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }))
      : null;
    const rounds = toolRounds(input.tools);
    const toolCallsExecuted: Array<{ tool: string; summary: string }> = [];
    let blocks: AnthropicBlock[] = [];

    for (let round = 0; round < rounds; round += 1) {
      const isLastRound = round === rounds - 1;
      const anthropicBody: Record<string, unknown> = {
        model: modelUsed,
        max_tokens: 2048,
        system: input.systemInstruction,
        messages: anthropicMessages,
      };
      if (typeof input.temperature === 'number' && Number.isFinite(input.temperature)) {
        anthropicBody.temperature = Math.min(1, Math.max(0, input.temperature));
      }
      // Sem ferramentas na última rodada: o modelo é obrigado a responder em texto.
      if (anthropicTools && !isLastRound) anthropicBody.tools = anthropicTools;

      const response = await resilientProviderRequest({
        provider: credential.provider,
        label: 'Anthropic',
        url: `${urlCheck.normalizedUrl}/v1/messages`,
        timeoutMs,
        signal: input.signal,
        maxRetries: input.maxRetries,
        secretToMask: credential.apiKey,
        keyId: credential.keyId,
        correlationId: input.correlationId,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': credential.apiKey,
            'anthropic-version': '2023-06-01',
            'User-Agent': 'calmon-ai-hub',
          },
          body: JSON.stringify(anthropicBody),
        },
      });

      const data = (await response.json()) as { content?: AnthropicBlock[] };
      blocks = Array.isArray(data?.content) ? data.content : [];
      const toolUses = blocks.filter((block) => block.type === 'tool_use' && block.name);
      if (toolUses.length === 0 || isLastRound || !input.tools) break;

      anthropicMessages.push({ role: 'assistant', content: blocks });
      const toolResults: Array<Record<string, unknown>> = [];
      for (const use of toolUses) {
        const toolName = String(use.name);
        const args = (use.input && typeof use.input === 'object' ? use.input : {}) as Record<
          string,
          unknown
        >;
        input.tools.onToolStep?.({
          tool: toolName,
          phase: 'start',
          summary: `Executando ${toolName}...`,
        });
        const execOut = await input.tools.execute(toolName, args);
        toolCallsExecuted.push({ tool: toolName, summary: execOut.summary });
        input.tools.onToolStep?.({ tool: toolName, phase: 'done', summary: execOut.summary });
        toolResults.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: JSON.stringify(execOut.data).slice(0, MAX_TOOL_RESULT_CHARS),
        });
      }
      anthropicMessages.push({ role: 'user', content: toolResults });
    }

    const thinking = blocks
      .filter((b) => b.type === 'thinking' && b.thinking)
      .map((b) => String(b.thinking))
      .join('\n\n')
      .trim();
    const text = blocks
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => String(b.text))
      .join('\n')
      .trim();

    const outText = text || 'O modelo Anthropic concluiu sem conteúdo textual.';
    if (credential.keyId) {
      recordKeyTokenUsage(
        credential.keyId,
        Math.ceil((input.prompt.length + input.systemInstruction.length + outText.length) / 4)
      );
    }

    logProviderSuccess({
      correlationId: input.correlationId,
      provider: credential.provider,
      requestedModel: input.requestedModel || modelUsed,
      modelUsed,
      latencyMs: Date.now() - start,
      promptChars: input.prompt.length + input.systemInstruction.length,
      outputChars: outText.length,
    });

    return {
      text: outText,
      reasoning: thinking || `Roteamento concluído em ${meta.name} (${modelUsed}).`,
      latencyMs: Date.now() - start,
      modelUsed,
      provider: credential.provider,
      toolCallsExecuted,
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${credential.apiKey}`,
    'User-Agent': 'calmon-ai-hub',
  };
  if (credential.provider === 'openrouter') {
    headers['X-Title'] = 'Calmon Studio';
  }

  const imageAttachments = attachments.filter((a) => a.kind === 'image' && a.dataBase64);
  const pdfNote = attachments.some((a) => a.kind === 'pdf')
    ? '\n\n[Nota: PDF anexado — para análise nativa completa de PDFs, use Gemini ou Claude.]'
    : '';
  const openAiUserContent: unknown =
    imageAttachments.length > 0
      ? [
          { type: 'text', text: `${promptWithTextAttachments}${pdfNote}` },
          ...imageAttachments.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
          })),
        ]
      : `${promptWithTextAttachments}${pdfNote}`;

  const openAiMessages: Array<Record<string, unknown>> = [
    { role: 'system', content: input.systemInstruction },
    ...historyTurns,
    { role: 'user', content: openAiUserContent },
  ];
  const openAiTools = input.tools?.declarations.length
    ? input.tools.declarations.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }))
    : null;
  const rounds = toolRounds(input.tools);
  const toolCallsExecuted: Array<{ tool: string; summary: string }> = [];
  let msg: { content?: string; reasoning_content?: string; tool_calls?: unknown[] } | undefined;
  const wantsStream = typeof input.onToken === 'function';
  let ttftMs: number | undefined;
  let reasoningActivityLogged = false;

  for (let round = 0; round < rounds; round += 1) {
    const isLastRound = round === rounds - 1;
    // Rodadas intermediárias (com tools) podem conter texto "Vou chamar a
    // ferramenta...". Só transmitimos ao vivo na rodada final (ou sem tools);
    // nas demais o texto fica em buffer e é descartado se houver tool_calls.
    const canEmitLive = isLastRound || rounds === 1;
    let bufferedContent = '';
    const openAiBody: Record<string, unknown> = { model: modelUsed, messages: openAiMessages };
    if (input.reasoningEffort && REASONING_MODEL_PATTERN.test(modelUsed)) {
      openAiBody.reasoning_effort = input.reasoningEffort;
    }
    if (typeof input.temperature === 'number' && Number.isFinite(input.temperature)) {
      openAiBody.temperature = Math.min(2, Math.max(0, input.temperature));
    }
    if (input.responseFormat && typeof input.responseFormat === 'object') {
      openAiBody.response_format = input.responseFormat;
    }
    // Sem ferramentas na última rodada: o modelo é obrigado a responder em texto.
    if (openAiTools && !isLastRound) {
      openAiBody.tools = openAiTools;
      openAiBody.tool_choice = 'auto';
    }
    if (wantsStream) openAiBody.stream = true;

    const requestCompletion = () =>
      resilientProviderRequest({
        provider: credential.provider,
        label: meta.shortLabel,
        url: `${urlCheck.normalizedUrl}/chat/completions`,
        timeoutMs,
        signal: input.signal,
        maxRetries: input.maxRetries,
        secretToMask: credential.apiKey,
        keyId: credential.keyId,
        correlationId: input.correlationId,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify(openAiBody),
        },
      });

    let response: Response;
    try {
      response = await requestCompletion();
    } catch (err) {
      // Fallback: gateway que rejeita `stream: true` (400/422 citando stream).
      if (
        wantsStream &&
        err instanceof ProviderRequestError &&
        (err.status === 400 || err.status === 422) &&
        /stream/i.test(err.message)
      ) {
        delete openAiBody.stream;
        response = await requestCompletion();
      } else {
        throw err;
      }
    }

    const emit = (piece: string): void => {
      if (!piece) return;
      if (canEmitLive) {
        if (ttftMs === undefined) ttftMs = Date.now() - start;
        input.onToken?.(piece);
      } else {
        bufferedContent += piece;
      }
    };

    if (wantsStream) {
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        // Provedor ignorou `stream: true` e devolveu a resposta completa.
        const data = (await response.json()) as {
          choices?: Array<{
            message?: { content?: string; reasoning_content?: string; tool_calls?: unknown[] };
          }>;
        };
        msg = data?.choices?.[0]?.message;
        emit(String(msg?.content || ''));
      } else {
        const streamed = await consumeOpenAiSseStream(response, {
          onToken: emit,
          signal: input.signal,
          idleTimeoutMs: timeoutMs,
          label: meta.shortLabel,
        });
        msg = {
          content: streamed.content,
          reasoning_content: streamed.reasoning,
          tool_calls: streamed.toolCalls,
        };
        // Sem evento SSE público de raciocínio: o conteúdo fica interno
        // (`reasoning` no payload final) e registramos apenas atividade.
        if (streamed.reasoning && !reasoningActivityLogged) {
          reasoningActivityLogged = true;
          console.info(
            JSON.stringify({
              event: 'gen_ai.provider_reasoning',
              correlation_id: input.correlationId || null,
              provider: credential.provider,
              model: modelUsed,
              reasoning_events: streamed.reasoningEvents,
              reasoning_chars: streamed.reasoning.length,
            })
          );
        }
      }
    } else {
      const data = (await response.json()) as {
        choices?: Array<{
          message?: { content?: string; reasoning_content?: string; tool_calls?: unknown[] };
        }>;
      };
      msg = data?.choices?.[0]?.message;
    }

    const pendingCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
    const willFinish = pendingCalls.length === 0 || isLastRound || !input.tools;
    if (willFinish) {
      // Rodada intermediária sem tool_calls: o buffer é a resposta final.
      if (bufferedContent && input.onToken) {
        if (ttftMs === undefined) ttftMs = Date.now() - start;
        input.onToken(bufferedContent);
      }
      break;
    }

    openAiMessages.push({
      role: 'assistant',
      content: msg?.content ?? null,
      tool_calls: pendingCalls,
    });
    for (const rawCall of pendingCalls) {
      const call = rawCall as {
        id?: string;
        function?: { name?: string; arguments?: string };
      };
      const toolName = String(call?.function?.name || '');
      let args: Record<string, unknown> = {};
      try {
        const parsedArgs = JSON.parse(String(call?.function?.arguments || '{}'));
        if (parsedArgs && typeof parsedArgs === 'object') args = parsedArgs as Record<string, unknown>;
      } catch {
        args = {};
      }
      if (!toolName) continue;
      input.tools.onToolStep?.({
        tool: toolName,
        phase: 'start',
        summary: `Executando ${toolName}...`,
      });
      const execOut = await input.tools.execute(toolName, args);
      toolCallsExecuted.push({ tool: toolName, summary: execOut.summary });
      input.tools.onToolStep?.({ tool: toolName, phase: 'done', summary: execOut.summary });
      openAiMessages.push({
        role: 'tool',
        tool_call_id: String(call?.id || ''),
        content: JSON.stringify(execOut.data).slice(0, MAX_TOOL_RESULT_CHARS),
      });
    }
  }

  const rawContent = String(msg?.content || '').trim();
  // Separação function_call vs texto: nunca vaza JSON bruto de ferramenta no
  // stream exibido ao usuário (padrão Gemini CLI / OpenAI tool_calls).
  const sanitizedContent = rawContent
    .replace(/```(?:json)?\s*\{[\s\S]*?"(?:tool_calls|function_call|tool_use)"[\s\S]*?\}\s*```/gi, '')
    .replace(/^\s*\{\s*"(?:tool_calls|function_call)"\s*:[\s\S]*\}\s*$/i, '')
    .trim();
  const thinkMatch = rawContent.match(/<think>([\s\S]*?)<\/think>/i);
  const toolCallNote =
    toolCallsExecuted.length > 0
      ? `O modelo executou ${toolCallsExecuted.length} ferramenta(s) antes de responder.`
      : '';
  const reasoning =
    String(msg?.reasoning_content || '').trim() ||
    (thinkMatch?.[1] || '').trim() ||
    toolCallNote ||
    `Roteamento concluído em ${meta.name} (${modelUsed}).`;
  const text = sanitizedContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const outText = text || `O modelo ${meta.shortLabel} concluiu sem conteúdo textual.`;
  if (credential.keyId) {
    recordKeyTokenUsage(
      credential.keyId,
      Math.ceil((input.prompt.length + input.systemInstruction.length + outText.length) / 4)
    );
  }

  logProviderSuccess({
    correlationId: input.correlationId,
    provider: credential.provider,
    requestedModel: input.requestedModel || modelUsed,
    modelUsed,
    latencyMs: Date.now() - start,
    promptChars: input.prompt.length + input.systemInstruction.length,
    outputChars: outText.length,
  });

  return {
    text: outText,
    reasoning,
    latencyMs: Date.now() - start,
    modelUsed,
    provider: credential.provider,
    toolCallsExecuted,
    ttftMs,
  };
}
