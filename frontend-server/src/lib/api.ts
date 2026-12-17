/**
 * Cliente HTTP do backend Calmon.
 *
 * Em dev o Vite faz proxy de `/api` para o servidor (mesma origem), então o
 * cookie de sessão HttpOnly e o `calmon_csrf` funcionam como no app principal.
 */

export const API_BASE = '/api/v1';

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

  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...init,
    headers,
  });

  if (!res.ok) {
    const data = (await res
      .json()
      .catch(() => null)) as { detail?: string; error?: string; code?: string } | null;
    const error = new Error(
      data?.detail || data?.error || `Falha na requisição (HTTP ${res.status}).`
    ) as ApiError;
    error.status = res.status;
    if (data?.code) error.code = data.code;
    throw error;
  }
  return res;
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init);
  return (await res.json()) as T;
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
  return apiJson<Principal>('/auth/password-login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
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
  return apiJson<Principal>('/auth/local', { method: 'POST' });
}

/** Desbloqueio quando a segurança local está ativa (senha/PIN como fallback). */
export function unlockLocalSecurity(password: string): Promise<Principal> {
  return apiJson<Principal>('/auth/local-security/unlock', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function logout(): Promise<Response> {
  return apiFetch('/auth/logout', { method: 'POST' });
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
