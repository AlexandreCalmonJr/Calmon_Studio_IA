/**
 * HTTP do harness: prontidão (/readyz), sessão local autenticada e medição de
 * latência com warmup. Usa o fetch nativo do Node (keep-alive do undici).
 */
import { summarizeLatency } from './metrics.mjs';
import { sleep } from './platform.mjs';

export function getSetCookies(response) {
  if (!response?.headers) return [];
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const raw = response.headers.get('set-cookie');
  return raw ? [raw] : [];
}

export function cookieHeaderFrom(setCookies) {
  return (setCookies || [])
    .map((cookie) => String(cookie).split(';')[0])
    .filter((pair) => pair && !pair.endsWith('='))
    .join('; ');
}

export function cookieValue(setCookies, name) {
  const prefix = `${name}=`;
  for (const cookie of setCookies || []) {
    const pair = String(cookie).split(';')[0];
    if (pair.startsWith(prefix)) return pair.slice(prefix.length);
  }
  return null;
}

/**
 * Aguarda `/readyz` responder 200. `isAlive` permite abortar cedo se o processo
 * sob teste morrer (nunca mata nada, só observa).
 */
export async function waitForReady(baseUrl, { timeoutMs = 120_000, intervalMs = 100, isAlive } = {}) {
  const started = performance.now();
  let attempts = 0;
  let lastStatus = null;
  let lastError = null;
  while (performance.now() - started < timeoutMs) {
    if (typeof isAlive === 'function' && !isAlive()) {
      throw new Error(`processo encerrou antes de /readyz responder (último status: ${lastStatus ?? 'nenhum'})`);
    }
    attempts += 1;
    try {
      const response = await fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(5_000) });
      lastStatus = response.status;
      await response.arrayBuffer();
      if (response.ok) return { readyMs: performance.now() - started, attempts, lastStatus };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `/readyz não respondeu 200 em ${timeoutMs} ms (tentativas=${attempts}, último status=${lastStatus ?? 'nenhum'}, último erro=${lastError ?? 'nenhum'})`,
  );
}

export async function requestJson(baseUrl, routePath, { method = 'GET', headers = {}, body, timeoutMs = 30_000 } = {}) {
  const requestHeaders = { ...headers };
  const init = { method, headers: requestHeaders, signal: AbortSignal.timeout(timeoutMs) };
  if (body !== undefined) {
    requestHeaders['content-type'] = requestHeaders['content-type'] || 'application/json';
    init.body = JSON.stringify(body);
  }
  const started = performance.now();
  const response = await fetch(baseUrl + routePath, init);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, ok: response.ok, ms: performance.now() - started, json, text: text.slice(0, 800) };
}

/**
 * Abre a sessão local de benchmark:
 *  1. POST /api/v1/auth/local (loopback, sem senha) ou /auth/password-login;
 *  2. POST /api/v1/auth/change-password para concluir a troca inicial obrigatória.
 * A senha inicial vem de ADMIN_PASSWORD no ambiente do processo sob teste.
 */
export async function establishBenchSession(baseUrl, { adminPassword, newPassword }) {
  const steps = [];
  const warnings = [];
  let setCookies = [];
  let sessionToken = null;

  const started = performance.now();
  let login = null;
  try {
    login = await fetch(`${baseUrl}/api/v1/auth/local`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
    steps.push({ name: 'auth/local', status: login.status, ms: performance.now() - started });
    setCookies = getSetCookies(login);
    if (login.ok) {
      try {
        sessionToken = (await login.json())?.session_token ?? null;
      } catch {
        sessionToken = null;
      }
    }
  } catch (error) {
    steps.push({ name: 'auth/local', status: null, ms: performance.now() - started, error: String(error) });
  }

  if (!login?.ok) {
    const fallbackStarted = performance.now();
    const fallback = await fetch(`${baseUrl}/api/v1/auth/password-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: adminPassword }),
      signal: AbortSignal.timeout(15_000),
    });
    const fallbackText = await fallback.text();
    steps.push({ name: 'auth/password-login (fallback)', status: fallback.status, ms: performance.now() - fallbackStarted });
    if (!fallback.ok) {
      throw new Error(`não foi possível abrir sessão local (${fallback.status}): ${fallbackText.slice(0, 500)}`);
    }
    setCookies = getSetCookies(fallback);
    try {
      sessionToken = JSON.parse(fallbackText)?.session_token ?? null;
    } catch {
      sessionToken = null;
    }
  }

  const cookie = cookieHeaderFrom(setCookies);
  const csrf = cookieValue(setCookies, 'calmon_csrf');
  if (!cookie) throw new Error('a sessão local não retornou cookie calmon_session');

  const verify = async (label) => {
    const verifyStarted = performance.now();
    const result = await requestJson(baseUrl, '/api/v1/system/health/details', { headers: { cookie } });
    steps.push({ name: label, status: result.status, ms: performance.now() - verifyStarted });
    return result;
  };

  let probe = await verify('auth/verify');
  if (!probe.ok && probe.status === 403 && probe.json?.code === 'password_change_required') {
    if (!csrf) throw new Error('troca de senha inicial necessária, mas o cookie calmon_csrf está ausente');
    const changeStarted = performance.now();
    const change = await requestJson(baseUrl, '/api/v1/auth/change-password', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, origin: baseUrl },
      body: { current_password: adminPassword, new_password: newPassword },
    });
    steps.push({ name: 'auth/change-password', status: change.status, ms: performance.now() - changeStarted });
    if (!change.ok) throw new Error(`troca de senha inicial falhou: HTTP ${change.status} ${change.text}`);
    probe = await verify('auth/verify (após troca)');
  }
  if (!probe.ok) {
    throw new Error(`sessão local não autorizou o endpoint autenticado: HTTP ${probe.status} ${probe.text}`);
  }

  return {
    cookie,
    csrf,
    sessionToken,
    steps,
    warnings,
    headers: {
      cookie,
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      origin: baseUrl,
    },
  };
}

/**
 * Mede a latência de um endpoint por N iterações sequenciais (após warmup).
 * Só respostas 2xx entram na estatística; falhas são contabilizadas à parte.
 */
export async function measureEndpoint({
  baseUrl,
  path: routePath,
  label,
  method = 'GET',
  headers = {},
  body,
  bodyFactory,
  iterations = 25,
  warmup = 3,
  timeoutMs = 30_000,
}) {
  const samples = [];
  const statuses = [];
  const errors = [];
  const doRequest = async (index) => {
    const requestHeaders = { ...headers };
    const init = { method, headers: requestHeaders, signal: AbortSignal.timeout(timeoutMs) };
    const payload = typeof bodyFactory === 'function' ? bodyFactory(index) : body;
    if (payload !== undefined && method !== 'GET') {
      requestHeaders['content-type'] = requestHeaders['content-type'] || 'application/json';
      init.body = JSON.stringify(payload);
    }
    const started = performance.now();
    const response = await fetch(baseUrl + routePath, init);
    const elapsed = performance.now() - started;
    await response.arrayBuffer();
    return { elapsed, status: response.status, ok: response.ok };
  };

  for (let index = 0; index < warmup; index += 1) {
    try {
      await doRequest(-1 - index);
    } catch {
      // warmup é best-effort
    }
  }
  for (let index = 0; index < iterations; index += 1) {
    try {
      const result = await doRequest(index);
      statuses.push(result.status);
      if (result.ok) samples.push(result.elapsed);
      else errors.push(`HTTP ${result.status}`);
    } catch (error) {
      statuses.push(null);
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const okCount = statuses.filter((status) => typeof status === 'number' && status >= 200 && status < 300).length;
  return {
    label: label || `${method} ${routePath}`,
    path: routePath,
    method,
    iterations,
    warmup,
    samples,
    statuses,
    okCount,
    errorCount: errors.length,
    errors: [...new Set(errors)].slice(0, 5),
    summary: samples.length ? summarizeLatency(samples) : null,
  };
}
