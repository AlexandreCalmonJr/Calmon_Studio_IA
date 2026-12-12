/**
 * Métricas do Modo Assistente (§17.2 do plano).
 *
 * Contadores e duração ficam em memória (últimos 500 comandos). Nada aqui
 * escreve no disco nem guarda identidade: só rota, status e tempo. Falha de
 * medição nunca quebra a requisição.
 */

const MAX_SAMPLES = 500;

export interface AssistantMetricsSnapshot {
  commandTotal: Record<string, number>;
  commandDurationMs: { count: number; p50: number; p95: number };
  rateLimitedTotal: Record<string, number>;
  streamActive: number;
}

let commandTotal: Record<string, number> = {};
let rateLimitedTotal: Record<string, number> = {};
let durations: number[] = [];
let streamActive = 0;

function bump(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] || 0) + 1;
}

export function recordAssistantCommand(status: string, durationMs: number): void {
  const safeStatus = String(status || 'error');
  bump(commandTotal, safeStatus);
  const value = Number(durationMs);
  if (!Number.isFinite(value) || value < 0) return;
  durations.push(value);
  if (durations.length > MAX_SAMPLES) durations = durations.slice(-MAX_SAMPLES);
}

export function recordAssistantRateLimited(route: string): void {
  bump(rateLimitedTotal, String(route || 'assistant'));
}

export function assistantStreamStarted(): void {
  streamActive += 1;
}

export function assistantStreamEnded(): void {
  streamActive = Math.max(0, streamActive - 1);
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1));
  return Math.round(sorted[index]);
}

export function snapshotAssistantMetrics(): AssistantMetricsSnapshot {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    commandTotal: { ...commandTotal },
    commandDurationMs: {
      count: sorted.length,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
    },
    rateLimitedTotal: { ...rateLimitedTotal },
    streamActive,
  };
}

/** Formato Prometheus simples, pronto para raspagem ou colagem em log. */
export function renderAssistantMetricsPrometheus(): string {
  const snapshot = snapshotAssistantMetrics();
  const lines: string[] = [];
  const label = (value: string) => value.replace(/[^a-zA-Z0-9_.-]/g, '_');

  for (const [status, total] of Object.entries(snapshot.commandTotal)) {
    lines.push(`assistant_command_total{status="${label(status)}"} ${total}`);
  }
  lines.push(`assistant_command_duration_ms{quantile="0.5"} ${snapshot.commandDurationMs.p50}`);
  lines.push(`assistant_command_duration_ms{quantile="0.95"} ${snapshot.commandDurationMs.p95}`);
  for (const [route, total] of Object.entries(snapshot.rateLimitedTotal)) {
    lines.push(`assistant_rate_limited_total{route="${label(route)}"} ${total}`);
  }
  lines.push(`assistant_stream_active ${snapshot.streamActive}`);
  return `${lines.join('\n')}\n`;
}

/** Apenas para testes: zera o estado do processo. */
export function resetAssistantMetrics(): void {
  commandTotal = {};
  rateLimitedTotal = {};
  durations = [];
  streamActive = 0;
}

/** Middleware que mede a requisição inteira, sem tocar no corpo da resposta. */
export function createAssistantMetricsMiddleware(): (
  req: unknown,
  res: any,
  next: () => void
) => void {
  return (_req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      try {
        const status =
          res.statusCode === 429 ? 'rate_limited' : res.statusCode >= 400 ? 'error' : 'ok';
        recordAssistantCommand(status, Date.now() - start);
      } catch {
        // métrica é acessória
      }
    });
    next();
  };
}
