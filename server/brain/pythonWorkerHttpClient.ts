/**
 * Cliente HTTP leve para o FastAPI Python Worker (porta 8001).
 * Degrada graciosamente (retorna null) quando o worker Python está offline,
 * mantendo o aplicativo Electron/Express 100% operacional sem Python.
 *
 * Toda falha é registrada (log + contador) para não virar erro silencioso.
 */

import { resolvePythonWorkerUrl } from '../python_sidecar/workerEndpoint.ts';
import { readWorkerToken } from '../python_sidecar/workerToken.ts';
import type {
  PythonWorkerMethod,
  PythonWorkerRequest,
  PythonWorkerResponse,
  PythonWorkerRoute,
} from '../../frontend-antigo/shared/contracts/pythonWorker.ts';

export interface PythonWorkerMetrics {
  calls: number;
  failures: number;
  lastError: string | null;
  lastFailureAt: number | null;
}

const metrics: PythonWorkerMetrics = {
  calls: 0,
  failures: 0,
  lastError: null,
  lastFailureAt: null,
};

export function getPythonWorkerMetrics(): PythonWorkerMetrics {
  return { ...metrics };
}

export function resetPythonWorkerMetrics(): void {
  metrics.calls = 0;
  metrics.failures = 0;
  metrics.lastError = null;
  metrics.lastFailureAt = null;
}

export function getPythonWorkerBaseUrl(): string {
  return resolvePythonWorkerUrl();
}

export interface PythonWorkerQueueStats {
  max_workers: number;
  max_records: number;
  tracked_jobs: number;
  queued: number;
  running: number;
  completed: number;
  failed: number;
  /** Epoch ms da última coleta bem-sucedida (0 quando o worker está offline). */
  measured_at: number;
}

let queueStatsCache: { expiresAt: number; value: PythonWorkerQueueStats | null } | null = null;

export function resetPythonWorkerQueueStatsCache(): void {
  queueStatsCache = null;
}

/**
 * Profundidade/estado da fila do worker, com cache curto para não transformar
 * o painel de diagnóstico em carga extra sobre o sidecar.
 */
export async function getPythonWorkerQueueStats(): Promise<PythonWorkerQueueStats | null> {
  const now = Date.now();
  if (queueStatsCache && now < queueStatsCache.expiresAt) {
    return queueStatsCache.value;
  }

  const stats = await callPythonWorkerRoute('/jobs/stats', { timeoutMs: 900 });
  const value = stats ? { ...stats, measured_at: Date.now() } : null;
  queueStatsCache = { expiresAt: now + 5_000, value };
  return value;
}

/**
 * Chamada tipada pelo contrato gerado (`src/shared/contracts/pythonWorker.ts`).
 * O compilador impede usar uma rota inexistente ou o corpo errado; se o worker
 * mudar o schema e o contrato não for regenerado, `npm run contract:check` falha.
 */
export async function callPythonWorkerRoute<R extends PythonWorkerRoute>(
  route: R,
  options: {
    method?: PythonWorkerMethod<R>;
    body?: PythonWorkerRequest<R>;
    timeoutMs?: number;
  } = {}
): Promise<PythonWorkerResponse<R> | null> {
  return callPythonWorkerJson<PythonWorkerResponse<R>>(route, {
    method: options.method as 'GET' | 'POST' | undefined,
    body: options.body,
    timeoutMs: options.timeoutMs,
  });
}

export async function callPythonWorkerJson<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<T | null> {  const baseUrl = getPythonWorkerBaseUrl();
  const method = options.method || 'GET';
  const timeoutMs = Math.max(400, options.timeoutMs ?? 2500);
  const headers: Record<string, string> = {};

  const token = readWorkerToken();
  if (token) {
    headers['X-Worker-Token'] = token;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const startedAt = Date.now();
  metrics.calls += 1;

  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      recordFailure(`${method} ${path} → HTTP ${resp.status} (${Date.now() - startedAt} ms)`);
      return null;
    }
    return (await resp.json()) as T;
  } catch (error) {
    const reason =
      error instanceof Error && error.name === 'TimeoutError'
        ? `timeout de ${timeoutMs} ms`
        : error instanceof Error
          ? error.message
          : 'erro desconhecido';
    recordFailure(`${method} ${path} falhou (${Date.now() - startedAt} ms): ${reason}`);
    return null;
  }
}

function recordFailure(message: string): void {
  metrics.failures += 1;
  metrics.lastError = message;
  metrics.lastFailureAt = Date.now();
  // Worker é opcional: falha é aviso, não erro fatal.
  console.warn(`[python-worker] ${message}`);
}
