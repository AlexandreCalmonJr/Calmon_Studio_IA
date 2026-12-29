import { getBackendOrigin } from '../api/client';

const SESSION_STORAGE_KEY = 'calmon_client_session_token';

let memorySessionToken: string | null = null;
let transportInstalled = false;

// Cache curto de /auth/me: evita refetch ao alternar sub-abas embutidas.
const AUTH_ME_CACHE_TTL_MS = 10_000;
let authMeCache: { at: number; response: Response } | null = null;
let authMeInFlight: Promise<Response> | null = null;

function isAuthMeRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = String(
    init?.method || (input instanceof Request ? input.method : 'GET')
  ).toUpperCase();
  if (method !== 'GET') return false;
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.pathname === '/api/v1/auth/me' || parsed.pathname.endsWith('/auth/me');
  } catch {
    return false;
  }
}

export function getClientSessionToken(): string | null {
  if (memorySessionToken) return memorySessionToken;
  try {
    const stored = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (stored) {
      memorySessionToken = stored;
      return stored;
    }
  } catch {
    // Storage may be unavailable inside restricted iframes; rely on memory token.
  }
  return null;
}

export function setClientSessionToken(token: string | null | undefined): void {
  const clean = (token || '').trim();
  memorySessionToken = clean || null;
  authMeCache = null;
  authMeInFlight = null;
  try {
    if (clean) {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, clean);
    } else {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction in cross-origin iframe.
  }
}

export function clearClientSessionToken(): void {
  setClientSessionToken(null);
}

/**
 * No Tauri o backend fica em 127.0.0.1:<porta>, então URLs relativas de API
 * precisam receber a origem descoberta antes de sair pela rede.
 */
function resolveApiInput(input: RequestInfo | URL): RequestInfo | URL {
  const origin = getBackendOrigin();
  if (!origin) return input;
  if (typeof input === 'string') {
    return input.startsWith('/api/') ? `${origin}${input}` : input;
  }
  if (input instanceof URL) {
    const raw = input.toString();
    return raw.startsWith('/api/') ? `${origin}${raw}` : input;
  }
  return input;
}

function isSameOriginApiRequest(input: RequestInfo | URL): boolean {
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (rawUrl.startsWith('/api/')) return true;
    const parsed = new URL(rawUrl, window.location.origin);
    if (!parsed.pathname.startsWith('/api/')) return false;
    const backendOrigin = getBackendOrigin();
    return (
      parsed.origin === window.location.origin ||
      (backendOrigin !== '' && parsed.origin === backendOrigin)
    );
  } catch {
    return false;
  }
}

async function withSessionHeaders(
  nativeFetch: typeof window.fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (!isSameOriginApiRequest(input)) {
    return nativeFetch(input, init);
  }

  const token = getClientSessionToken();
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  if (token && !headers.has('X-calmon-Session')) {
    headers.set('X-calmon-Session', token);
  }
  if (typeof document !== 'undefined' && !headers.has('X-CSRF-Token')) {
    const csrfMatch = document.cookie.match(/(?:^|;\s*)calmon_csrf=([^;]+)/);
    if (csrfMatch?.[1]) {
      try {
        headers.set('X-CSRF-Token', decodeURIComponent(csrfMatch[1]));
      } catch {
        headers.set('X-CSRF-Token', csrfMatch[1]);
      }
    }
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }

  const nextInit: RequestInit = {
    ...init,
    credentials: init?.credentials ?? 'include',
    headers,
  };

  const response = await nativeFetch(input, nextInit);
  // O protocolo de assets do shell Tauri devolve index.html (200) para paths
  // desconhecidos; em rotas de auth isso mascara a falha do backend local.
  const contentType = response.headers?.get?.('content-type') || '';
  if (contentType.includes('text/html')) {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (raw.includes('/api/') && raw.includes('/auth/')) {
      throw new Error(
        'Serviço local indisponível ou não iniciado. Aguarde alguns segundos e tente novamente.'
      );
    }
  }
  return response;
}

const rawNativeFetch: typeof window.fetch | null =
  typeof window !== 'undefined' && typeof window.fetch === 'function'
    ? window.fetch.bind(window)
    : null;

/**
 * Direct fetch helper that attaches the session header and credentials
 * without relying on mutating window.fetch.
 */
export function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: { timeoutMs?: number } = {}
): Promise<Response> {
  const baseFetch = rawNativeFetch ?? window.fetch.bind(window);
  const controller = new AbortController();
  const callerSignal = init.signal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  const timeoutMs =
    Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : 15_000;
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  };
  const nextInit: RequestInit = {
    ...init,
    signal: controller.signal,
  };
  const resolvedInput = resolveApiInput(input);

  if (isAuthMeRequest(resolvedInput, nextInit)) {
    const headers = new Headers(
      nextInit.headers ?? (resolvedInput instanceof Request ? resolvedInput.headers : undefined)
    );
    const force = headers.get('x-force-refresh') === '1';
    if (!force && authMeCache && Date.now() - authMeCache.at < AUTH_ME_CACHE_TTL_MS) {
      cleanup();
      return Promise.resolve(authMeCache.response.clone());
    }
    if (!force && authMeInFlight) {
      cleanup();
      return authMeInFlight.then((res) => res.clone());
    }
    const task = (async () => {
      const res = await withSessionHeaders(baseFetch, resolvedInput, nextInit).finally(cleanup);
      if (res.ok) authMeCache = { at: Date.now(), response: res.clone() };
      return res;
    })();
    authMeInFlight = task;
    task.then(
      () => {
        authMeInFlight = null;
      },
      () => {
        authMeInFlight = null;
      }
    );
    return task.then((res) => res.clone());
  }
  return withSessionHeaders(baseFetch, resolvedInput, nextInit).finally(cleanup);
}

/**
 * Safely wraps window.fetch when the host environment allows redefining it.
 * Never throws when window.fetch is getter-only or non-configurable.
 */
export function installSessionTransport(): void {
  if (transportInstalled || typeof window === 'undefined' || !rawNativeFetch) {
    return;
  }
  transportInstalled = true;

  const wrappedFetch: typeof window.fetch = (input, init) => apiFetch(input, init);

  try {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (!descriptor || descriptor.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: descriptor ? descriptor.enumerable : true,
      });
    } else if (descriptor.writable) {
      window.fetch = wrappedFetch;
    }
  } catch {
    // Host runtime prevents overriding window.fetch; Partitioned HttpOnly cookies
    // and direct apiFetch calls continue working without interruption.
  }
}
