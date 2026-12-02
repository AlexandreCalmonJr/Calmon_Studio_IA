/**
 * Resiliência de provedores de IA — Circuit Breaker, Retry com Full Jitter e
 * classificação de erros transitórios.
 *
 * Toda a lógica é determinística e injetável (relógio/aleatório/sleep) para
 * permitir testes sem timers reais. Nenhuma chamada de rede vive aqui.
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  openMs?: number;
  halfOpenMaxCalls?: number;
  now?: () => number;
}

export interface CircuitSnapshot {
  name: string;
  state: CircuitState;
  failures: number;
  openedAt: number;
  retryInMs: number;
}

/**
 * Circuit breaker leve por recurso (provedor/modelo/endpoint).
 * CLOSED → falhas acumulam; ao atingir o limiar abre (OPEN) e falha rápido.
 * Após `openMs`, uma chamada de sondagem (HALF_OPEN) decide entre fechar ou reabrir.
 */
export class CircuitBreaker {
  public readonly name: string;
  private readonly failureThreshold: number;
  private readonly openMs: number;
  private readonly halfOpenMaxCalls: number;
  private readonly now: () => number;
  private stateValue: CircuitState = 'CLOSED';
  private failures = 0;
  private openedAt = 0;
  private halfOpenCalls = 0;

  constructor(name: string, options: CircuitBreakerOptions = {}) {
    this.name = name;
    this.failureThreshold = Math.max(1, Number(options.failureThreshold ?? 4));
    this.openMs = Math.max(100, Number(options.openMs ?? 30_000));
    this.halfOpenMaxCalls = Math.max(1, Number(options.halfOpenMaxCalls ?? 1));
    this.now = options.now || Date.now;
  }

  public get state(): CircuitState {
    return this.stateValue;
  }

  /** Retorna true quando a chamada pode prosseguir (fechando ou sondando). */
  public canRequest(): boolean {
    if (this.stateValue === 'OPEN') {
      if (this.now() - this.openedAt >= this.openMs) {
        this.stateValue = 'HALF_OPEN';
        this.halfOpenCalls = 0;
      } else {
        return false;
      }
    }
    if (this.stateValue === 'HALF_OPEN') {
      if (this.halfOpenCalls >= this.halfOpenMaxCalls) return false;
      this.halfOpenCalls += 1;
    }
    return true;
  }

  public onSuccess(): void {
    this.stateValue = 'CLOSED';
    this.failures = 0;
    this.halfOpenCalls = 0;
    this.openedAt = 0;
  }

  public onFailure(): void {
    this.failures += 1;
    if (this.stateValue === 'HALF_OPEN' || this.failures >= this.failureThreshold) {
      this.stateValue = 'OPEN';
      this.openedAt = this.now();
      this.halfOpenCalls = 0;
    }
  }

  /** Só registra falhas que devem abrir o circuito (5xx, 429, rede). */
  public onTransientFailure(): void {
    this.onFailure();
  }

  public retryInMs(): number {
    if (this.stateValue !== 'OPEN') return 0;
    return Math.max(0, this.openMs - (this.now() - this.openedAt));
  }

  public snapshot(): CircuitSnapshot {
    return {
      name: this.name,
      state: this.stateValue,
      failures: this.failures,
      openedAt: this.openedAt,
      retryInMs: this.retryInMs(),
    };
  }

  public reset(): void {
    this.stateValue = 'CLOSED';
    this.failures = 0;
    this.openedAt = 0;
    this.halfOpenCalls = 0;
  }
}

/** Registro de circuitos por provedor (singleton do processo). */
export class ProviderCircuitRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly options: CircuitBreakerOptions;

  constructor(options: CircuitBreakerOptions = {}) {
    this.options = options;
  }

  public get(key: string): CircuitBreaker {
    const clean = String(key || 'unknown').trim() || 'unknown';
    let breaker = this.breakers.get(clean);
    if (!breaker) {
      breaker = new CircuitBreaker(clean, this.options);
      this.breakers.set(clean, breaker);
    }
    return breaker;
  }

  public snapshots(): CircuitSnapshot[] {
    return Array.from(this.breakers.values()).map((b) => b.snapshot());
  }

  public resetAll(): void {
    for (const breaker of this.breakers.values()) breaker.reset();
  }
}

export const providerCircuits = new ProviderCircuitRegistry();

/** Erro de provedor com metadados usados pelo retry e pela telemetria. */
export class ProviderRequestError extends Error {
  public readonly status?: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly code: string;

  constructor(
    message: string,
    options: {
      status?: number;
      retryable?: boolean;
      retryAfterMs?: number;
      code?: string;
      cause?: unknown;
    } = {}
  ) {
    super(message);
    this.name = 'ProviderRequestError';
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
    this.retryAfterMs = options.retryAfterMs;
    this.code = options.code || (this.retryable ? 'transient_provider_error' : 'provider_error');
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isRetryableStatus(status?: number): boolean {
  if (!Number.isFinite(Number(status))) return false;
  const code = Number(status);
  return code === 408 || code === 425 || code === 429 || (code >= 500 && code <= 599);
}

export function isAbortError(err: unknown): boolean {
  const rec = err as { name?: string; code?: string } | null;
  return rec?.name === 'AbortError' || rec?.code === 'ABORT_ERR';
}

/** Erros de rede/timeout são transitórios; cancelamentos do usuário não são. */
export function isRetryableError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return false;
  if (err instanceof ProviderRequestError) return err.retryable;
  if (isAbortError(err)) {
    const rec = err as { name?: string };
    // TimeoutError do AbortController é transitório; AbortError manual não.
    return rec?.name === 'TimeoutError';
  }
  const rec = err as { code?: string; message?: string } | null;
  const code = String(rec?.code || '').toUpperCase();
  if (
    ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EPIPE', 'UND_ERR_SOCKET'].includes(code)
  ) {
    return true;
  }
  const message = String(rec?.message || '').toLowerCase();
  return /network|socket|fetch failed|timeout|timed out|temporar/.test(message);
}

/**
 * Interpreta `Retry-After` tanto em segundos quanto em data HTTP.
 * Retorna `null` quando ausente/ inválido.
 */
export function parseRetryAfterMs(value: string | null | undefined, nowMs: number = Date.now()): number | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    return Math.max(0, Number(raw) * 1000);
  }
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, parsed - nowMs);
}

/**
 * Exponential backoff com Full Jitter:
 * `random() * min(capMs, baseMs * 2^attempt)`.
 */
export function computeFullJitterBackoff(
  attempt: number,
  baseMs = 350,
  capMs = 8_000,
  random: () => number = Math.random
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const ceiling = Math.min(Math.max(0, capMs), Math.max(0, baseMs) * 2 ** safeAttempt);
  return Math.floor(random() * ceiling);
}

export interface RetryOptions {
  maxRetries?: number;
  baseMs?: number;
  capMs?: number;
  signal?: AbortSignal;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Executa `fn` com retries limitados apenas para erros transitórios.
 * Nunca repete 400/401/403 nem cancelamentos explícitos do cliente.
 */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxRetries = Math.max(0, Number(options.maxRetries ?? 2));
  const sleep = options.sleep || defaultSleep;
  const random = options.random || Math.random;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      throw new ProviderRequestError('Requisição cancelada pelo cliente.', {
        retryable: false,
        code: 'client_aborted',
      });
    }
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      const canRetry = isRetryableError(err, options.signal);
      if (!canRetry || attempt >= maxRetries) {
        throw err;
      }
      const retryAfter =
        err instanceof ProviderRequestError && typeof err.retryAfterMs === 'number' ? err.retryAfterMs : null;
      const delayMs =
        retryAfter !== null
          ? Math.max(0, retryAfter)
          : computeFullJitterBackoff(attempt, options.baseMs ?? 350, options.capMs ?? 8_000, random);
      options.onRetry?.({ attempt, delayMs, error: err });
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  throw lastError;
}
