/**
 * Contratos e agregações reais de uso/custo do Calmon Studio.
 *
 * Fontes: `GET /system/inference-telemetry` (janela das inferências mais
 * recentes), `GET /usage/quotas` (cota diária/mensal da conta) e
 * `GET /system/resources` (hardware do anfitrião). Campos ausentes viram `null`
 * e a UI mostra `—`; nenhum número é inventado.
 */
import { apiJson } from './api';
import { fetchSystemResources, type SystemResourcesResponse } from './monitoring';

// --- Telemetria de inferência ---

export interface InferenceTelemetryRecord {
  id: string;
  agent_role?: string | null;
  model_name?: string;
  provider?: string;
  status?: string;
  duration_ms?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  cost_usd?: number;
  created_at?: string;
}

export async function fetchInferenceTelemetry(limit = 500): Promise<InferenceTelemetryRecord[]> {
  const data = await apiJson<{ records?: InferenceTelemetryRecord[] }>(
    `/system/inference-telemetry?limit=${limit}`
  );
  return Array.isArray(data.records) ? data.records : [];
}

// --- Cotas de uso (`GET /usage/quotas`) ---

export interface UsageQuotaSnapshot {
  quota?: {
    daily_request_limit?: number;
    monthly_cost_limit_usd?: number;
    max_tokens_per_request?: number;
    enforcement_mode?: string;
  };
  usage?: { requests_today?: number; tokens_today?: number; cost_month_usd?: number };
  evaluation?: {
    allowed?: boolean;
    warning?: boolean;
    reason?: string | null;
    requests_remaining?: number;
    cost_remaining_usd?: number;
    requests_percent?: number;
    cost_percent?: number;
  };
}

export const fetchUsageQuotas = (): Promise<UsageQuotaSnapshot> =>
  apiJson<UsageQuotaSnapshot>('/usage/quotas');

// --- Carregamento agregado (uma fonte indisponível não derruba as demais) ---

export type UsageSource = 'telemetry' | 'quotas' | 'resources';

export interface UsageReportsData {
  telemetry?: InferenceTelemetryRecord[];
  quotas?: UsageQuotaSnapshot;
  resources?: SystemResourcesResponse;
}

export interface UsageReportsLoadResult {
  data: UsageReportsData;
  errors: Partial<Record<UsageSource, string>>;
}

export const USAGE_SOURCE_LABELS: Record<UsageSource, string> = {
  telemetry: 'telemetria de inferência',
  quotas: 'cotas de uso',
  resources: 'recursos do sistema',
};

const failureMessage = (reason: unknown): string =>
  reason instanceof Error ? reason.message : 'Falha ao carregar esta fonte.';

export async function loadUsageReports(): Promise<UsageReportsLoadResult> {
  const [telemetry, quotas, resources] = await Promise.allSettled([
    fetchInferenceTelemetry(500),
    fetchUsageQuotas(),
    fetchSystemResources(),
  ]);
  const data: UsageReportsData = {};
  const errors: UsageReportsLoadResult['errors'] = {};
  if (telemetry.status === 'fulfilled') data.telemetry = telemetry.value;
  else errors.telemetry = failureMessage(telemetry.reason);
  if (quotas.status === 'fulfilled') data.quotas = quotas.value;
  else errors.quotas = failureMessage(quotas.reason);
  if (resources.status === 'fulfilled') data.resources = resources.value;
  else errors.resources = failureMessage(resources.reason);
  return { data, errors };
}

// --- Agregações a partir dos registros reais ---

const toNumber = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const round1 = (value: number): number => Math.round(value * 10) / 10;

export interface UsageTotals {
  inferences: number;
  failed: number;
  successRate: number | null;
  promptTokens: number;
  completionTokens: number;
  tokens: number;
  costUsd: number;
  averageLatencyMs: number | null;
  tokensPerSecond: number | null;
}

/** Somatório real da janela de telemetria; médias só sobre sucessos medidos. */
export function summarizeTelemetry(records: InferenceTelemetryRecord[]): UsageTotals {
  let promptTokens = 0;
  let completionTokens = 0;
  let costUsd = 0;
  let successful = 0;
  let latencySum = 0;
  let latencyCount = 0;
  let generationTokens = 0;
  let generationMs = 0;

  for (const record of records) {
    const completion = toNumber(record.completion_tokens);
    const duration = toNumber(record.duration_ms);
    promptTokens += toNumber(record.prompt_tokens);
    completionTokens += completion;
    costUsd += toNumber(record.cost_usd);
    if (record.status !== 'success') continue;
    successful += 1;
    if (duration > 0) {
      latencySum += duration;
      latencyCount += 1;
    }
    if (duration > 0 && completion > 0) {
      generationTokens += completion;
      generationMs += duration;
    }
  }

  return {
    inferences: records.length,
    failed: records.length - successful,
    successRate: records.length ? round1((successful / records.length) * 100) : null,
    promptTokens,
    completionTokens,
    tokens: promptTokens + completionTokens,
    costUsd,
    averageLatencyMs: latencyCount ? Math.round(latencySum / latencyCount) : null,
    tokensPerSecond: generationMs > 0 ? round1(generationTokens / (generationMs / 1000)) : null,
  };
}

const MONTHS_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

export interface DailyUsagePoint {
  day: string;
  label: string;
  tokens: number;
  averageLatencyMs: number | null;
}

interface DailyBucket {
  tokens: number;
  latencySum: number;
  latencyCount: number;
}

const dayKey = (createdAt?: string): string | null => {
  const timestamp = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10);
};

const dayLabel = (day: string): string => {
  const [, month, date] = day.split('-');
  return `${date} ${MONTHS_SHORT[Number(month) - 1] ?? month}`;
};

/** Série diária derivada dos registros (o backend não devolve série pronta). */
export function buildDailyUsageSeries(records: InferenceTelemetryRecord[]): DailyUsagePoint[] {
  const buckets = new Map<string, DailyBucket>();
  for (const record of records) {
    const day = dayKey(record.created_at);
    if (!day) continue;
    const bucket = buckets.get(day) ?? { tokens: 0, latencySum: 0, latencyCount: 0 };
    const duration = toNumber(record.duration_ms);
    bucket.tokens += toNumber(record.prompt_tokens) + toNumber(record.completion_tokens);
    if (record.status === 'success' && duration > 0) {
      bucket.latencySum += duration;
      bucket.latencyCount += 1;
    }
    buckets.set(day, bucket);
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, bucket]) => ({
      day,
      label: dayLabel(day),
      tokens: bucket.tokens,
      averageLatencyMs: bucket.latencyCount
        ? Math.round(bucket.latencySum / bucket.latencyCount)
        : null,
    }));
}

export interface AgentUsageEntry {
  role: string;
  label: string;
  runs: number;
  share: number;
}

const humanizeRole = (role: string): string =>
  role
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

/** Agrupa execuções por agente; `share` é a fatia no total de execuções. */
export function groupAgentUsage(records: InferenceTelemetryRecord[]): AgentUsageEntry[] {
  const groups = new Map<string, number>();
  for (const record of records) {
    const role = record.agent_role?.trim() || 'Não atribuído';
    groups.set(role, (groups.get(role) ?? 0) + 1);
  }
  const total = records.length;
  return Array.from(groups.entries())
    .map(([role, runs]) => ({
      role,
      label: humanizeRole(role),
      runs,
      share: total ? round1((runs / total) * 100) : 0,
    }))
    .sort((a, b) => b.runs - a.runs);
}

// --- Geometria dos gráficos SVG existentes ---

export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Coordenadas SVG de uma série. `zeroBased` ancora o mínimo em 0 (área de
 * tokens); sem ele a série usa o próprio intervalo (tendência de latência).
 */
export function scaleChartPoints(
  values: number[],
  width: number,
  top: number,
  bottom: number,
  zeroBased = true
): ChartPoint[] {
  if (values.length === 0) return [];
  const max = Math.max(...values);
  const min = zeroBased ? 0 : Math.min(...values);
  const span = max - min;
  return values.map((value, index) => ({
    x: values.length === 1 ? 0 : round1((index / (values.length - 1)) * width),
    y: span > 0 ? round1(bottom - ((value - min) / span) * (bottom - top)) : round1((top + bottom) / 2),
  }));
}

/** Caminho suave (Catmull-Rom → Bézier cúbica) no formato de `<path d>`. */
export function buildSmoothPath(points: ChartPoint[]): string {
  if (points.length === 0) return '';
  let path = `M${points[0].x},${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[index - 1] ?? points[index];
    const current = points[index];
    const next = points[index + 1];
    const after = points[index + 2] ?? next;
    const c1x = round1(current.x + (next.x - previous.x) / 6);
    const c1y = round1(current.y + (next.y - previous.y) / 6);
    const c2x = round1(next.x - (after.x - current.x) / 6);
    const c2y = round1(next.y - (after.y - current.y) / 6);
    path += ` C${c1x},${c1y} ${c2x},${c2y} ${next.x},${next.y}`;
  }
  return path;
}

export function buildAreaPath(points: ChartPoint[], baseline: number): string {
  const line = buildSmoothPath(points);
  if (!line) return '';
  return `${line} L${points[points.length - 1].x},${baseline} L${points[0].x},${baseline} Z`;
}

// --- Formatação pt-BR ---

export function formatCompact(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${round1(value / 1_000_000)}M`;
  if (abs >= 1_000) return `${round1(value / 1_000)}k`;
  return String(Math.round(value));
}

export const formatCount = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value).toLocaleString('pt-BR')
    : '—';

export function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value >= 1 ? `US$ ${value.toFixed(2)}` : `US$ ${value.toFixed(4)}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}
