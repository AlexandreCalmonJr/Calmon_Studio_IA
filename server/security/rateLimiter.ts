/**
 * Rate Limiter leve em memória para o servidor backend.
 *
 * Protege rotas sensíveis sem dependências externas.
 * Usa janela deslizante simples por chave (IP + rota).
 *
 * Uso:
 *   const { allowed, remaining, retryAfterMs } = serverRateLimit('login', clientIp, 10, 60_000);
 *   if (!allowed) res.status(429).json({ detail: '...' });
 */
import { recordAssistantRateLimited } from './assistantMetrics.ts';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

// Mapa em memória: `${route}::${key}` → bucket
const _buckets = new Map<string, RateLimitBucket>();

// Limpeza periódica de buckets expirados (a cada 5 min)
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _buckets) {
    if (now > v.resetAt) _buckets.delete(k);
  }
}, 5 * 60_000).unref();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Verifica e incrementa o contador de taxa para uma rota + chave específica.
 *
 * @param route     Identificador da rota (ex: 'auth/login', 'chat', 'voice/transcribe')
 * @param clientKey IP ou user_id do cliente
 * @param limit     Número máximo de requisições permitidas na janela
 * @param windowMs  Tamanho da janela em milissegundos (padrão: 60s)
 */
export function serverRateLimit(
  route: string,
  clientKey: string,
  limit: number,
  windowMs = 60_000,
): RateLimitResult {
  const mapKey = `${route}::${clientKey}`;
  const now = Date.now();
  const bucket = _buckets.get(mapKey);

  if (!bucket || now > bucket.resetAt) {
    _buckets.set(mapKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
  }

  if (bucket.count >= limit) {
    return { allowed: false, remaining: 0, retryAfterMs: bucket.resetAt - now };
  }

  bucket.count += 1;
  return { allowed: true, remaining: Math.max(0, limit - bucket.count), retryAfterMs: 0 };
}

/** Limites pré-configurados por rota sensível */
export const RATE_LIMITS = {
  /** Login por senha: 10 tentativas/minuto por IP */
  authLogin: { limit: 10, windowMs: 60_000 },
  /** Troca de senha: 5 tentativas/minuto por IP */
  authPassword: { limit: 5, windowMs: 60_000 },
  /** Registro de conta: 5 por hora por IP */
  authRegister: { limit: 5, windowMs: 60 * 60_000 },
  /** Chat / Inferência: 60 mensagens/minuto por usuário */
  chat: { limit: 60, windowMs: 60_000 },
  /** Transcrição de voz: 20 por minuto por usuário */
  voiceTranscribe: { limit: 20, windowMs: 60_000 },
  /** TTS: 30 por minuto por usuário */
  voiceTts: { limit: 30, windowMs: 60_000 },
} as const;

const TRUSTED_PROXY_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isTrustedProxyIp(remoteAddress: string): boolean {
  if (TRUSTED_PROXY_IPS.has(remoteAddress)) return true;
  const extra = String(process.env.calmon_TRUSTED_PROXIES || '').trim();
  if (!extra) return false;
  return extra
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean)
    .includes(remoteAddress);
}

/** Helper: extrai IP do cliente confiando em X-Forwarded-For apenas quando vindo de proxy conhecido */
export function getClientIp(req: {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}): string {
  const remoteAddress = String(req.socket?.remoteAddress || '').trim();
  if (remoteAddress && isTrustedProxyIp(remoteAddress)) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      const candidate = forwarded.split(',')[0]?.trim();
      if (candidate) return candidate;
    }
    if (Array.isArray(forwarded)) {
      const candidate = forwarded[0]?.trim();
      if (candidate) return candidate;
    }
  }
  if (req.ip && typeof req.ip === 'string') return req.ip;
  return remoteAddress || 'unknown';
}

export const DEFAULT_RATE_DETAIL =
  'Muitos comandos em pouco tempo. Aguarde alguns segundos e tente de novo.';

export interface RateLimitOptions {
  detail?: string;
  /** Evento estruturado emitido quando o limite é atingido. */
  event?: string;
  /** Evento adicional (ex.: `assistant.stream_rejected`) com motivo `rate`. */
  extraEvent?: string;
}

export function rateKeyType(key: string): 'user' | 'companion' | 'ip' {
  if (key.startsWith('user:')) return 'user';
  if (key.startsWith('companion:')) return 'companion';
  return 'ip';
}

function logRateLimit(event: string | undefined, fields: Record<string, unknown>): void {
  if (!event) return;
  console.warn(JSON.stringify({ event, ...fields }));
}

/**
 * Middleware com resolvedor de chave customizado (usuário, companion ou IP).
 * Resposta 429 inclui `Retry-After` e `code`, no envelope padrão da API.
 * O token do companion nunca é logado: só o tipo da chave.
 */
export function expressRateLimitWithKey(
  route: string,
  resolveKey: (req: any) => string,
  limit: number,
  windowMs = 60_000,
  options: RateLimitOptions = {}
) {
  return (req: any, res: any, next: () => void) => {
    const key = resolveKey(req) || getClientIp(req);
    const result = serverRateLimit(route, key, limit, windowMs);
    if (!result.allowed) {
      const retryAfterS = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      const keyType = rateKeyType(key);
      logRateLimit(options.event, {
        route,
        key_type: keyType,
        retry_after_ms: result.retryAfterMs,
      });
      if (options.extraEvent) {
        logRateLimit(options.extraEvent, { route, key_type: keyType, reason: 'rate' });
      }
      try {
        recordAssistantRateLimited(route);
      } catch {
        // métrica é acessória
      }
      res.setHeader('Retry-After', String(retryAfterS));
      res.status(429).json({
        detail: options.detail || DEFAULT_RATE_DETAIL,
        code: 'RATE_LIMITED',
        retryAfterMs: result.retryAfterMs,
      });
      return;
    }
    next();
  };
}

export function expressRateLimit(route: string, limit: number, windowMs = 60_000) {
  return (req: any, res: any, next: () => void) => {
    const sessionId = typeof req?.calmonSession?.session_id === 'string' ? req.calmonSession.session_id : '';
    const key = sessionId ? `session:${sessionId}` : getClientIp(req);
    const result = serverRateLimit(route, key, limit, windowMs);
    if (!result.allowed) {
      res.status(429).json({
        detail: `Limite de requisições atingido em ${route}. Tente novamente em ${Math.ceil(result.retryAfterMs / 1000)}s.`,
      });
      return;
    }
    next();
  };
}
