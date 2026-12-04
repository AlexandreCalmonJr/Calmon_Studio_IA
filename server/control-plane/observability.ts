/**
 * Observabilidade e custo do Control Plane.
 *
 * Read-only por contrato: agrega métricas por capacidade, sessão e ator,
 * detecta loops e estima custo a partir da telemetria já existente.
 */
import { serverState } from '../state/serverState.ts';
import { controlPlaneState, pushMetric, type MetricRecord } from './state.ts';
import { persistMetric } from './metricsStore.ts';
import type { ExecutionStatus } from './types.ts';

export interface MetricsSummary {
  total: number;
  byStatus: Record<string, number>;
  byRisk: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  slowest: Array<{ capabilityId: string; durationMs: number; status: string; timestamp: string }>;
  failures: number;
  pendingApprovals: number;
  /** Execuções que estouraram o orçamento de latência da capacidade. */
  budgetExceeded: number;
  /** Percentual de execuções dentro do orçamento (0–1). */
  budgetCompliance: number;
  budgetBreaches: Array<{
    capabilityId: string;
    durationMs: number;
    budgetMs: number;
    overByMs: number;
    timestamp: string;
  }>;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function recordMetric(input: {
  capabilityId: string;
  status: ExecutionStatus;
  risk: string;
  durationMs: number;
  actor: string;
  source: string;
  sessionId?: string;
  budgetMs?: number;
}): MetricRecord {
  const budgetMs = Number(input.budgetMs) > 0 ? Number(input.budgetMs) : undefined;
  const record: MetricRecord = {
    ...input,
    budgetMs,
    budgetExceeded: budgetMs ? input.durationMs > budgetMs : undefined,
    timestamp: new Date().toISOString(),
  };
  pushMetric(record);
  persistMetric(record);
  return record;
}

export function summarizeMetrics(filter?: { capabilityId?: string; sessionId?: string; since?: string }): MetricsSummary {
  const sinceMs = filter?.since ? Date.parse(filter.since) : 0;
  const rows = controlPlaneState.metrics.filter((row) => {
    if (filter?.capabilityId && row.capabilityId !== filter.capabilityId) return false;
    if (filter?.sessionId && row.sessionId !== filter.sessionId) return false;
    if (sinceMs && Date.parse(row.timestamp) < sinceMs) return false;
    return true;
  });

  const byStatus: Record<string, number> = {};
  const byRisk: Record<string, number> = {};
  const durations: number[] = [];
  let failures = 0;
  let budgetChecks = 0;
  let budgetBreachesCount = 0;

  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] || 0) + 1;
    byRisk[row.risk] = (byRisk[row.risk] || 0) + 1;
    durations.push(row.durationMs);
    if (row.status === 'failed' || row.status === 'denied') failures += 1;
    if (row.budgetMs && row.budgetMs > 0) {
      budgetChecks += 1;
      if (row.budgetExceeded || row.durationMs > row.budgetMs) budgetBreachesCount += 1;
    }
  }

  durations.sort((a, b) => a - b);

  const slowest = [...rows]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5)
    .map((row) => ({
      capabilityId: row.capabilityId,
      durationMs: row.durationMs,
      status: row.status,
      timestamp: row.timestamp,
    }));

  const budgetBreaches = rows
    .filter((row) => row.budgetMs && row.budgetMs > 0 && (row.budgetExceeded || row.durationMs > row.budgetMs))
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5)
    .map((row) => ({
      capabilityId: row.capabilityId,
      durationMs: row.durationMs,
      budgetMs: Number(row.budgetMs),
      overByMs: row.durationMs - Number(row.budgetMs),
      timestamp: row.timestamp,
    }));

  return {
    total: rows.length,
    byStatus,
    byRisk,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    slowest,
    failures,
    pendingApprovals: serverState.approvals.filter((item) => item.status === 'pending').length,
    budgetExceeded: budgetBreachesCount,
    budgetCompliance: budgetChecks > 0 ? Number(((budgetChecks - budgetBreachesCount) / budgetChecks).toFixed(4)) : 1,
    budgetBreaches,
  };
}

export function detectLoops(windowMs = 60_000, threshold = 12): Array<{
  key: string;
  count: number;
  capabilityId: string;
  sessionId?: string;
  actor: string;
}> {
  const since = Date.now() - windowMs;
  const buckets = new Map<string, { count: number; capabilityId: string; sessionId?: string; actor: string }>();

  for (const row of controlPlaneState.metrics) {
    if (Date.parse(row.timestamp) < since) continue;
    if (row.status !== 'executed' && row.status !== 'failed') continue;
    const key = `${row.sessionId || 'no-session'}|${row.actor}|${row.capabilityId}`;
    const entry = buckets.get(key) || {
      count: 0,
      capabilityId: row.capabilityId,
      sessionId: row.sessionId,
      actor: row.actor,
    };
    entry.count += 1;
    buckets.set(key, entry);
  }

  return Array.from(buckets.entries())
    .filter(([, value]) => value.count >= threshold)
    .map(([key, value]) => ({ key, ...value }));
}

export function readCostSummary(): {
  estimatedUsd: number;
  tokens: number;
  records: number;
  maxBudgetUsd: number;
  spendUsd: number;
  remainingUsd: number;
} {
  const records = serverState.telemetryRecords.slice(0, 500);
  const tokens = records.reduce(
    (sum, row) => sum + Number(row.prompt_tokens || 0) + Number(row.completion_tokens || 0),
    0
  );
  const estimatedUsd = records.reduce((sum, row) => sum + Number(row.cost_usd || 0), 0);
  const maxBudgetUsd = Number(serverState.hybridConfig.max_budget_usd || 0);
  const spendUsd = Number(serverState.hybridConfig.current_spend_usd || 0);
  return {
    estimatedUsd: Number(estimatedUsd.toFixed(6)),
    tokens,
    records: records.length,
    maxBudgetUsd,
    spendUsd,
    remainingUsd: Number(Math.max(0, maxBudgetUsd - spendUsd).toFixed(6)),
  };
}

export function readTrace(input?: { capabilityId?: string; sessionId?: string; limit?: number }): MetricRecord[] {
  const limit = Math.max(1, Math.min(100, Number(input?.limit) || 20));
  return controlPlaneState.metrics
    .filter((row) => {
      if (input?.capabilityId && row.capabilityId !== input.capabilityId) return false;
      if (input?.sessionId && row.sessionId !== input.sessionId) return false;
      return true;
    })
    .slice(0, limit);
}
