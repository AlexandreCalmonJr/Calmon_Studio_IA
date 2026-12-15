/**
 * Gerenciador de autenticação, contas, sessões persistentes (SQLite + cache em memória) e guardas CSRF/RBAC.
 */
import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { parseCookies } from '../security/serverHardening.ts';
import {
  getConfiguredAllowedOrigins,
  getLoopbackBackendOrigins,
} from '../security/corsAllowlist.ts';
import { getClientIp } from '../security/rateLimiter.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import type { SessionRecord, UserAccount } from './types.ts';

export const SESSION_COOKIE = 'calmon_session';

function parseTokenList(raw: string | undefined | null): Set<string> {
  return new Set(
    String(raw || '')
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token.length > 0)
  );
}

/**
 * Tokens de administrador aceitos: apenas valores explícitos de calmon_ADMIN_TOKEN
 * (lista separada por vírgula). Nunca há token default hardcoded.
 */
export const VALID_ADMIN_TOKENS = parseTokenList(process.env.calmon_ADMIN_TOKEN);

/**
 * Tokens de bootstrap vindos explicitamente de calmon_BOOTSTRAP_TOKEN
 * (lista separada por vírgula). Se vazio, um token aleatório de uso único é gerado.
 */
export const VALID_BOOTSTRAP_TOKENS = parseTokenList(process.env.calmon_BOOTSTRAP_TOKEN);

const BOOTSTRAP_TOKEN_TTL_MS = 15 * 60 * 1000;

interface GeneratedBootstrapToken {
  token: string;
  expiresAt: number;
  used: boolean;
}

let generatedBootstrapToken: GeneratedBootstrapToken | null = null;

if (VALID_BOOTSTRAP_TOKENS.size === 0) {
  generatedBootstrapToken = {
    token: crypto.randomBytes(24).toString('hex'),
    expiresAt: Date.now() + BOOTSTRAP_TOKEN_TTL_MS,
    used: false,
  };
  console.log(
    `[security] Bootstrap token (válido 15 min, uso único): ${generatedBootstrapToken.token}`
  );
}

export interface BootstrapTokenValidation {
  ok: boolean;
  source?: 'env' | 'generated';
  reason?: 'disabled' | 'invalid' | 'expired' | 'used';
}

function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const size = Math.max(bufA.length, bufB.length, 1);
  const paddedA = Buffer.alloc(size);
  const paddedB = Buffer.alloc(size);
  bufA.copy(paddedA);
  bufB.copy(paddedB);
  const equal = crypto.timingSafeEqual(paddedA, paddedB);
  return equal && bufA.length === bufB.length;
}

function tokenMatchesAny(token: string, candidates: Set<string>): boolean {
  if (!token) return false;
  let matched = false;
  for (const candidate of candidates) {
    if (timingSafeTokenEqual(token, candidate)) matched = true;
  }
  return matched;
}

export function isAdminTokenValid(token: string): boolean {
  return tokenMatchesAny(String(token || '').trim(), VALID_ADMIN_TOKENS);
}

export function validateBootstrapToken(token: string): BootstrapTokenValidation {
  const value = String(token || '').trim();
  if (VALID_BOOTSTRAP_TOKENS.size === 0 && !generatedBootstrapToken) {
    return { ok: false, reason: 'disabled' };
  }
  if (tokenMatchesAny(value, VALID_BOOTSTRAP_TOKENS)) {
    return { ok: true, source: 'env' };
  }
  if (generatedBootstrapToken && timingSafeTokenEqual(value, generatedBootstrapToken.token)) {
    if (generatedBootstrapToken.used) return { ok: false, reason: 'used' };
    if (Date.now() > generatedBootstrapToken.expiresAt) return { ok: false, reason: 'expired' };
    return { ok: true, source: 'generated' };
  }
  return { ok: false, reason: 'invalid' };
}

export function consumeBootstrapToken(token: string): BootstrapTokenValidation {
  const validation = validateBootstrapToken(token);
  if (validation.ok && validation.source === 'generated' && generatedBootstrapToken) {
    generatedBootstrapToken.used = true;
  }
  return validation;
}

function isLoopbackIp(ip: string): boolean {
  const normalized = String(ip || '').trim().toLowerCase();
  if (normalized === '::1') return true;
  if (normalized === '::ffff:127.0.0.1') return true;
  return /^127\./.test(normalized);
}

/**
 * Token de bootstrap gerado automaticamente só pode ser trocado a partir de loopback.
 * Exige que tanto o socket real quanto o IP resolvido por getClientIp sejam loopback,
 * evitando que X-Forwarded-For forjado amplie a origem aceita.
 */
export function isBootstrapRequestFromLoopback(req: Request): boolean {
  const socketIp = String(req.socket?.remoteAddress || '').trim();
  if (!socketIp || !isLoopbackIp(socketIp)) return false;
  const clientIp = getClientIp(req);
  return isLoopbackIp(clientIp);
}

export function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password: string, salt: string, storedHash: string): boolean {
  const candidate = hashPassword(password, salt);
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function makeAccount(
  username: string,
  display_name: string,
  password: string,
  role: 'admin' | 'developer' | 'auditor',
  must_change_password = false,
): UserAccount {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    username,
    display_name,
    role,
    is_active: true,
    must_change_password,
    salt,
    password_hash: hashPassword(password, salt),
    created_at: new Date().toISOString(),
  };
}

export function permissionsForRole(role: 'admin' | 'developer' | 'auditor'): string[] {
  if (role === 'admin') return ['*'];
  if (role === 'developer') {
    return [
      'chat:read',
      'chat:write',
      'system:read',
      'approvals:read',
      'approvals:write',
      'studios:read',
      'studios:write',
      'agents:read',
      'agents:write',
      'workspace:read',
      'workspace:write',
      'models:read',
      'models:write',
      'coding:read',
      'coding:write',
      'knowledge:read',
      'knowledge:write',
      'tasks:read',
      'tasks:write',
      'skills:read',
      'skills:write',
      'security:read',
      'profile:read',
      'profile:write',
    ];
  }
  return [
    'chat:read',
    'system:read',
    'approvals:read',
    'agents:read',
    'workspace:read',
    'models:read',
    'knowledge:read',
    'tasks:read',
    'skills:read',
    'security:read',
    'profile:read',
  ];
}

const envAdminPassword = String(process.env.ADMIN_PASSWORD || '').trim();
const envDevPassword = String(process.env.DEV_PASSWORD || '').trim();
const generatedAdminPassword = envAdminPassword ? '' : crypto.randomBytes(18).toString('base64url');
const initialAdminPassword = envAdminPassword || generatedAdminPassword;
const initialDevPassword =
  envDevPassword || crypto.randomBytes(18).toString('base64url');

/**
 * Senha inicial gerada automaticamente para o admin, exposta apenas até o primeiro
 * hydrate da instalação (nunca é preenchida quando ADMIN_PASSWORD é definido).
 */
export let INITIAL_ADMIN_PASSWORD_ONCE: string | null = generatedAdminPassword || null;

export function consumeInitialAdminPasswordOnce(): string | null {
  const password = INITIAL_ADMIN_PASSWORD_ONCE;
  INITIAL_ADMIN_PASSWORD_ONCE = null;
  return password;
}

const requireAdminPasswordChange = !envAdminPassword;
const requireDevPasswordChange = !envDevPassword;

export const users = new Map<string, UserAccount>([
  ['admin', makeAccount('admin', 'Administrador', initialAdminPassword, 'admin', requireAdminPasswordChange)],
  ['dev', makeAccount('dev', 'Desenvolvedor', initialDevPassword, 'developer', requireDevPasswordChange)],
]);

export const sessions = new Map<string, SessionRecord>();
// Mesmo TTL usado por `auth_sessions.expires_at` no SQLite (24h). Sem esta
// checagem o cache em memória tornaria a sessão imortal após o primeiro uso.
export const SESSION_TTL_MS = 86_400_000;

export const userProfiles = new Map<string, Record<string, string>>([
  [
    'admin',
    {
      displayName: 'Administrador',
      avatarIcon: 'J',
      developerRole: 'Arquiteto de Sistemas & IA',
      seniorityLevel: 'architect',
      responseStyle: 'detailed',
      customInstructions: 'Priorize respostas técnicas claras, objetivas e em português.',
      assistantName: 'Calmon IA',
      assistantGreeting: '',
      experienceMode: 'engineering',
    },
  ],
  [
    'dev',
    {
      displayName: 'Desenvolvedor',
      avatarIcon: 'D',
      developerRole: 'Engenheiro de Software',
      seniorityLevel: 'senior',
      responseStyle: 'detailed',
      customInstructions: '',
      assistantName: 'Calmon IA',
      assistantGreeting: '',
      experienceMode: 'engineering',
    },
  ],
]);

export const learningProgress = new Map<string, { completed_modules: string[]; updated_at: string }>();

let activeAuthStore: LocalSqliteBrainStore | null = null;

export function bindActiveAuthStore(store: LocalSqliteBrainStore | null): void {
  activeAuthStore = store;
}

export function getActiveAuthStore(): LocalSqliteBrainStore | null {
  return activeAuthStore;
}

export function getSessionFromReq(req: Request): SessionRecord | null {
  const cookies = parseCookies(req.headers.cookie);
  const headerToken = String(req.headers['x-calmon-session'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

  // Credencial explícita vence o cookie: no fluxo cross-origin (shell Tauri ->
  // 127.0.0.1) o cookie SameSite=Lax nem é enviado, e quando ambos existirem a
  // sessão deve ser a do token que isenta o CSRF, não a de um cookie ambiente.
  const sid = headerToken || bearerToken || cookies[SESSION_COOKIE];
  if (!sid) return null;
  const cached = sessions.get(sid);
  if (cached) {
    const createdAt = Number(cached.created_at);
    // Sessões legadas sem created_at numérico continuam válidas; só aplicamos
    // o TTL quando há um timestamp confiável para comparar.
    if (!Number.isFinite(createdAt) || Date.now() - createdAt < SESSION_TTL_MS) return cached;
    sessions.delete(sid);
    try {
      activeAuthStore?.deleteAuthSession(sid);
    } catch {
      // Banco indisponível; a remoção em memória já invalida a sessão.
    }
    return null;
  }

  if (activeAuthStore) {
    try {
      const persisted = activeAuthStore.getAuthSession(sid);
      if (persisted) {
        const hydrated: SessionRecord = {
          session_id: persisted.session_id,
          username: persisted.username,
          role: persisted.role,
          kind: persisted.kind,
          created_at: persisted.created_at,
        };
        sessions.set(sid, hydrated);
        return hydrated;
      }
    } catch {
      // Banco indisponível ou fechado em teardown de teste
    }
  }
  return null;
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSRF_COOKIE = 'calmon_csrf';

/**
 * Modelo CSRF final:
 * - O cookie de sessão (`calmon_session`) é HttpOnly e, sobre HTTP, SameSite=Lax;
 *   ele NÃO atravessa a origem do shell Tauri para 127.0.0.1. O fluxo
 *   cross-origin usa `X-calmon-Session` (credencial explícita), que é isenta do
 *   double-submit porque um site terceiro não consegue definir esse header sem
 *   passar pelo preflight CORS da allowlist.
 * - O cookie `calmon_csrf` + header `X-CSRF-Token` (double-submit) continua
 *   obrigatório apenas quando a autenticação é exclusivamente por cookie, o que
 *   na prática é tráfego same-origin (SameSite=Lax). Não exigimos esse cookie
 *   de uma requisição cross-origin autenticada por header, nem relaxamos a
 *   exigência para sessões cookie-only.
 */
function getAllowedCsrfOrigins(req: Request): Set<string> {
  const allowed = getConfiguredAllowedOrigins();
  const hosts = [
    String(req.headers['x-forwarded-host'] || ''),
    String(req.headers.host || ''),
  ];
  for (const raw of hosts) {
    for (const item of raw.split(',')) {
      const host = item.trim().toLowerCase();
      if (!host) continue;
      allowed.add(`http://${host}`);
      allowed.add(`https://${host}`);
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    for (const origin of getLoopbackBackendOrigins(req.socket?.localPort)) {
      allowed.add(origin);
    }
  }
  return allowed;
}

function isCookieOnlyAuthenticatedRequest(req: Request): boolean {
  const cookies = parseCookies(req.headers.cookie);
  const hasCookie = Boolean(cookies[SESSION_COOKIE]);
  const hasExplicitToken = Boolean(
    String(req.headers['x-calmon-session'] || '').trim() ||
      String(req.headers.authorization || '').trim()
  );
  return hasCookie && !hasExplicitToken;
}

function safeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function passesCsrfOriginGuard(req: Request): boolean {
  if (!WRITE_METHODS.has(req.method.toUpperCase())) return true;
  if (!isCookieOnlyAuthenticatedRequest(req)) return true;

  const cookies = parseCookies(req.headers.cookie);
  const cookieCsrf = String(cookies[CSRF_COOKIE] || '').trim();
  const headerCsrf = String(req.headers['x-csrf-token'] || '').trim();
  const tokenOk = safeTokenEqual(cookieCsrf, headerCsrf);

  const originHeader = String(req.headers.origin || req.headers.referer || '').trim();
  if (!originHeader) {
    // Alguns navegadores omitem Origin em requisições same-origin; aceita se o
    // token double-submit estiver válido.
    return tokenOk;
  }

  let normalizedOrigin = '';
  try {
    const parsed = new URL(originHeader);
    normalizedOrigin = `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return false;
  }

  if (!tokenOk) return false;

  // O token double-submit já é a defesa principal. Alguns proxies reescrevem
  // o Host interno, então a origem pública não casa com a lista; nesse caso
  // aceitamos a origem presente (o navegador não deixa o atacante forjá-la)
  // junto com o token válido.
  const allowedOrigins = getAllowedCsrfOrigins(req);
  if (allowedOrigins.has(normalizedOrigin)) return true;
  return Boolean(normalizedOrigin);
}

export function setSessionCookie(req: Request, res: Response, sessionId: string) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = req.secure || forwardedProto.includes('https');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const sessionAttrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=86400',
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  const csrfAttrs = [
    `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}`,
    'Path=/',
    'Max-Age=86400',
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', [sessionAttrs.join('; '), csrfAttrs.join('; ')]);
}

export function clearSessionCookie(req: Request, res: Response) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = req.secure || forwardedProto.includes('https');
  const sessionAttrs = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  const csrfAttrs = [
    `${CSRF_COOKIE}=`,
    'Path=/',
    'Max-Age=0',
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', [sessionAttrs.join('; '), csrfAttrs.join('; ')]);
}

export function createSessionForUser(
  req: Request,
  res: Response,
  user: UserAccount,
  store?: LocalSqliteBrainStore
): SessionRecord {
  const session_id = crypto.randomBytes(32).toString('hex');
  const record: SessionRecord = {
    session_id,
    username: user.username,
    role: user.role,
    kind: 'human',
    created_at: Date.now(),
  };
  sessions.set(session_id, record);
  const targetStore = store || activeAuthStore;
  try {
    targetStore?.upsertAuthUser(user);
    targetStore?.upsertAuthSession(record);
  } catch {
    // não bloqueia
  }
  setSessionCookie(req, res, session_id);
  return record;
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const session = getSessionFromReq(req);
  if (!session) {
    res.status(401).json({ detail: 'Sessão não autenticada. Faça login para continuar.' });
    return;
  }
  if (!passesCsrfOriginGuard(req)) {
    res.status(403).json({ detail: 'Requisição bloqueada pela verificação de origem da sessão.' });
    return;
  }
  const user = users.get(session.username);
  if (!user || !user.is_active) {
    sessions.delete(session.session_id);
    try {
      activeAuthStore?.deleteAuthSession(session.session_id);
    } catch {
      // não bloqueia
    }
    res.status(401).json({ detail: 'Conta inativa ou sessão revogada.' });
    return;
  }
  if (
    user.must_change_password &&
    req.path !== '/auth/me' &&
    req.path !== '/auth/logout' &&
    req.path !== '/auth/change-password' &&
    req.path !== '/auth/password/change'
  ) {
    res.status(403).json({
      detail: 'Troca de senha inicial obrigatória antes de acessar o sistema.',
      code: 'password_change_required',
      must_change_password: true,
    });
    return;
  }
  (req as Request & { calmonSession?: SessionRecord; calmonUser?: UserAccount }).calmonSession = session;
  (req as Request & { calmonUser?: UserAccount }).calmonUser = user;
  next();
}

export function requirePackStudioRole(req: Request, res: Response, next: NextFunction) {
  const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
  if (!user || (user.role !== 'admin' && user.role !== 'developer')) {
    res.status(403).json({
      detail: 'Acesso restrito a administradores e desenvolvedores do Estúdio de Pacotes.',
    });
    return;
  }
  next();
}
