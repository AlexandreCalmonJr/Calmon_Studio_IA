/**
 * Cliente HTTP do backend Calmon.
 *
 * Em dev o Vite faz proxy de `/api` para o servidor (mesma origem), então o
 * cookie de sessão HttpOnly e o `calmon_csrf` funcionam como no app principal.
 */

/** Base atualizada no bootstrap pelo endpoint publicado pelo shell Tauri. */
export let API_BASE = '/api/v1';

const SESSION_STORAGE_KEY = 'calmon_client_session_token';

export function setApiBase(origin: string | null): void {
  API_BASE = origin ? `${origin.replace(/\/$/, '')}/api/v1` : '/api/v1';
}

function readSessionToken(): string {
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveSessionToken(token: unknown): void {
  if (typeof token !== 'string' || !token) return;
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, token);
  } catch {
    // O cookie HttpOnly continua sendo enviado quando o storage estiver indisponível.
  }
}

export interface ApiError extends Error {
  status?: number;
  code?: string;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  for (const part of document.cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

/** `fetch` autenticado: credenciais, CSRF em escrita e erro tipado com detalhe. */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('x-csrf-token', readCookie('calmon_csrf'));
  }
  const sessionToken = readSessionToken();
  if (sessionToken && !headers.has('X-calmon-Session')) {
    headers.set('X-calmon-Session', sessionToken);
  }

  const url = /^https?:\/\//i.test(path) ? path : `${API_BASE}${path}`;
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers,
  });

  if (!res.ok) {
    const data = (await res
      .json()
      .catch(() => null)) as { detail?: unknown; error?: unknown; code?: string } | null;
    const nestedError =
      data?.error && typeof data.error === 'object'
        ? (data.error as { message?: unknown; code?: unknown })
        : null;
    const message =
      (typeof data?.detail === 'string' && data.detail) ||
      (typeof data?.error === 'string' && data.error) ||
      (nestedError && typeof nestedError.message === 'string' && nestedError.message) ||
      (nestedError && typeof nestedError.code === 'string' && nestedError.code) ||
      `Falha na requisição (HTTP ${res.status}).`;
    const error = new Error(message) as ApiError;
    error.status = res.status;
    const code =
      data?.code || (nestedError && typeof nestedError.code === 'string' ? nestedError.code : '');
    if (code) error.code = code;
    throw error;
  }
  return res;
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init);
  return (await res.json()) as T;
}

/** Acrescenta contexto quando uma rota de autenticação não existe no backend ativo. */
function authWrite<T>(request: Promise<T>): Promise<T> {
  return request.catch((reason: unknown) => {
    if ((reason as ApiError | null)?.status === 404) {
      throw new Error(
        'A rota de autenticação solicitada não está disponível nesta versão do backend Rust. Verifique a versão do aplicativo e os logs locais.'
      );
    }
    throw reason;
  });
}

export interface Principal {
  user_id?: string;
  username?: string;
  display_name?: string;
  role: string;
  kind?: string;
  permissions?: string[];
  must_change_password?: boolean;
}

export function login(username: string, password: string): Promise<Principal> {
  return authWrite(
    apiJson<Principal & { session_token?: string }>('/auth/password-login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
  ).then((principal) => {
    saveSessionToken(principal.session_token);
    return principal;
  });
}

export interface RegisterPersonalInput {
  username: string;
  display_name: string;
  password: string;
}

export function registerPersonal(input: RegisterPersonalInput): Promise<Principal> {
  return authWrite(
    apiJson<Principal & { session_token?: string }>('/auth/register-personal', {
      method: 'POST',
      body: JSON.stringify({ ...input, experience_mode: 'simple' }),
    })
  ).then((principal) => {
    saveSessionToken(principal.session_token);
    return principal;
  });
}

/** Sessão atual; lança ApiError 401 quando não autenticado. */
export function fetchMe(): Promise<Principal> {
  return apiJson<Principal>('/auth/me');
}

export interface AuthModeInfo {
  mode?: 'local' | 'server' | string;
  local_login_available?: boolean;
}

export function fetchAuthMode(): Promise<AuthModeInfo> {
  return apiJson<AuthModeInfo>('/auth/mode');
}

/** Entrada local-first em 1 clique (loopback, sem segurança local ativa). */
export function localLogin(): Promise<Principal> {
  return authWrite(
    apiJson<Principal & { session_token?: string }>('/auth/local', { method: 'POST' })
  ).then((principal) => {
    saveSessionToken(principal.session_token);
    return principal;
  });
}

/** Desbloqueio quando a segurança local está ativa (senha/PIN como fallback). */
export function unlockLocalSecurity(password: string): Promise<Principal> {
  return authWrite(
    apiJson<Principal & { session_token?: string }>('/auth/local-security/unlock', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
  ).then((principal) => {
    saveSessionToken(principal.session_token);
    return principal;
  });
}

export function logout(): Promise<Response> {
  return apiFetch('/auth/logout', { method: 'POST' }).finally(() => {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Sem storage: o cookie de sessão será invalidado pelo backend.
    }
  });
}

/** Troca a senha obrigatória/atual mantendo a sessão do dispositivo. */
export function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ status: string }> {
  return apiJson<{ status: string }>('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
}
