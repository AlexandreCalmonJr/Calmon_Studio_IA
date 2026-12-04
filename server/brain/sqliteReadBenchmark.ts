/**
 * Benchmark reprodutível de leituras do Cérebro SQLite (pendência P-03).
 *
 * Mede cenários representativos de leitura usados pelo Control Plane e pelo
 * painel de diagnóstico. O mesmo helper alimenta o script versionado
 * (`npm run bench:sqlite`) e a amostra rápida publicada em `/system/metrics`.
 */

export interface ReadScenario {
  name: string;
  run: () => unknown;
}

export interface ReadScenarioResult {
  name: string;
  samples: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface ReadBenchmarkResult {
  measuredAt: string;
  iterations: number;
  overallP95Ms: number;
  scenarios: ReadScenarioResult[];
}

/**
 * Superfície mínima do store exercitada pelo benchmark. Mantida estrutural para
 * evitar acoplamento ao driver concreto e facilitar fakes em testes.
 */
export interface SqliteReadTarget {
  listWorkspaces(): unknown;
  listChatSessionsRelational(limit?: number): unknown;
  listAuditLogs(limit?: number, offset?: number): unknown;
  listTaskRecords(limit?: number): unknown;
  getChatSessionMessagesRelational?(sessionId: string, limit?: number): unknown;
  searchChatForUser?(ownerUserId: string, query: string, limit?: number): unknown;
}

const roundMs = (value: number): number => Math.round(value * 1000) / 1000;

/** Percentil por posto mais próximo (nearest-rank) sobre uma lista ordenada. */
export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const rank = Math.ceil(clamped * sortedValues.length);
  const index = Math.min(sortedValues.length - 1, Math.max(0, rank - 1));
  return sortedValues[index];
}

export function runReadBenchmark(scenarios: ReadScenario[], iterations = 50): ReadBenchmarkResult {
  const safeIterations = Math.max(1, Math.floor(iterations));
  const allDurations: number[] = [];

  const results = scenarios.map((scenario) => {
    // Aquecimento: descarta a primeira execução para não medir cache frio.
    scenario.run();

    const durations: number[] = [];
    for (let i = 0; i < safeIterations; i += 1) {
      const startedAt = performance.now();
      scenario.run();
      durations.push(performance.now() - startedAt);
    }

    durations.sort((a, b) => a - b);
    allDurations.push(...durations);

    return {
      name: scenario.name,
      samples: safeIterations,
      p50Ms: roundMs(percentile(durations, 0.5)),
      p95Ms: roundMs(percentile(durations, 0.95)),
      p99Ms: roundMs(percentile(durations, 0.99)),
      maxMs: roundMs(durations[durations.length - 1] ?? 0),
    };
  });

  allDurations.sort((a, b) => a - b);

  return {
    measuredAt: new Date().toISOString(),
    iterations: safeIterations,
    overallP95Ms: roundMs(percentile(allDurations, 0.95)),
    scenarios: results,
  };
}

/** Cenários baratos e estáveis para a amostra contínua do painel de saúde. */
export function createCoreReadScenarios(store: SqliteReadTarget): ReadScenario[] {
  return [
    { name: 'workspaces', run: () => store.listWorkspaces() },
    { name: 'chat_sessions', run: () => store.listChatSessionsRelational(50) },
    { name: 'audit_logs', run: () => store.listAuditLogs(30) },
    { name: 'tasks', run: () => store.listTaskRecords(100) },
  ];
}
