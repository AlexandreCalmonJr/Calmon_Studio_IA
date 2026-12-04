/**
 * Promoção de autonomia baseada em evidência (Fase 3).
 *
 * Nenhuma capacidade sobe para autônoma "porque o modelo pediu": a promoção
 * depende de volume mínimo, taxa de falha baixa e writes comprovadamente
 * reversíveis. O override é consultado pela política.
 */
import { controlPlaneState } from './state.ts';

export type AutonomyOverride = 'autonomous' | 'ask_approval';

const overrides = new Map<string, AutonomyOverride>();

export interface AutonomyRecommendation {
  capabilityId: string;
  executions: number;
  failures: number;
  failureRate: number;
  current: AutonomyOverride;
  recommended: AutonomyOverride;
  reason: string;
}

export function getAutonomyOverride(capabilityId: string): AutonomyOverride | undefined {
  return overrides.get(capabilityId);
}

export function setAutonomyOverride(capabilityId: string, value: AutonomyOverride): AutonomyOverride {
  overrides.set(capabilityId, value);
  return value;
}

export function listAutonomyOverrides(): Array<{ capabilityId: string; override: AutonomyOverride }> {
  return Array.from(overrides.entries()).map(([capabilityId, override]) => ({ capabilityId, override }));
}

export function recommendAutonomy(minExecutions = 20, maxFailureRate = 0.02): AutonomyRecommendation[] {
  const buckets = new Map<string, { executions: number; failures: number }>();

  for (const row of controlPlaneState.metrics) {
    if (row.status !== 'executed' && row.status !== 'failed') continue;
    const entry = buckets.get(row.capabilityId) || { executions: 0, failures: 0 };
    entry.executions += 1;
    if (row.status === 'failed') entry.failures += 1;
    buckets.set(row.capabilityId, entry);
  }

  return Array.from(buckets.entries())
    .map(([capabilityId, stats]) => {
      const failureRate = stats.executions > 0 ? stats.failures / stats.executions : 1;
      const current = overrides.get(capabilityId) || 'ask_approval';
      const recommended: AutonomyOverride =
        stats.executions >= minExecutions && failureRate <= maxFailureRate
          ? 'autonomous'
          : 'ask_approval';
      return {
        capabilityId,
        executions: stats.executions,
        failures: stats.failures,
        failureRate: Number(failureRate.toFixed(4)),
        current,
        recommended,
        reason:
          recommended === 'autonomous'
            ? `Evidência suficiente (${stats.executions} execuções, ${(failureRate * 100).toFixed(2)}% de falha).`
            : `Evidência insuficiente (${stats.executions} execuções, mínimo ${minExecutions}; falha ${(failureRate * 100).toFixed(2)}%).`,
      };
    })
    .sort((a, b) => b.executions - a.executions);
}
