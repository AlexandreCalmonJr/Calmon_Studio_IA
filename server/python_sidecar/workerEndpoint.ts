/**
 * Fonte única da URL do worker Python.
 *
 * Histórico: o supervisor/rotas usavam `PYTHON_SIDECAR_URL` enquanto o cliente
 * HTTP usava `PYTHON_WORKER_URL`. Configurar apenas uma das duas fazia metade
 * das chamadas falhar em silêncio. Aqui aceitamos as duas (a primeira tem
 * precedência) para não quebrar instalações existentes.
 */

export const DEFAULT_PYTHON_WORKER_URL = 'http://127.0.0.1:8001';

/** Normaliza host/porta em URL HTTP completa e sem barra final. */
export function normalizeWorkerUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return DEFAULT_PYTHON_WORKER_URL;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

export function resolvePythonWorkerUrl(env: NodeJS.ProcessEnv = process.env): string {
  return normalizeWorkerUrl(
    env.PYTHON_SIDECAR_URL || env.PYTHON_WORKER_URL || DEFAULT_PYTHON_WORKER_URL
  );
}

/** Porta efetiva do worker (útil para o supervisor e para diagnósticos). */
export function resolvePythonWorkerPort(env: NodeJS.ProcessEnv = process.env): number {
  try {
    const parsed = new URL(resolvePythonWorkerUrl(env));
    const port = Number(parsed.port);
    if (Number.isInteger(port) && port > 0 && port < 65536) return port;
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return 8001;
  }
}
