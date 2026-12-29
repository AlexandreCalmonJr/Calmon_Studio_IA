/**
 * Capacidades de Backend & QA.
 *
 * Importado por `../capabilities.ts`; a ordem dos defines compõe o manifesto.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  serverState,
  nowIso,
  recordAgentVersion,
} from '../../state/serverState.ts';
import type { AgentServerRecord } from '../../state/types.ts';
import { STUDIO_MODULES, VALID_STUDIO_MODULE_IDS } from '../studioModules.ts';
import { generateAppBlueprint, packageProjectToZipBuffer } from '../../studios/appBuilderServer.ts';
import { parseWorkflowPromptToGraph } from '../../../frontend-antigo/services/agents/multiOrchestrator.ts';
import {
  controlPlaneState,
  getSessionMemory,
  getProactivityPreferences,
  pushArtifact,
  pushCreativeJob,
} from '../state.ts';
import {
  closeLiveSession,
  getLiveSession,
  interruptLiveSession,
  listLiveSessions,
  openLiveSession,
  setLiveMode,
  setLiveMuted,
} from '../liveSessionManager.ts';
import { describeContext, captureContext, redactPii } from '../contextService.ts';
import { configure as configureProactivity, snooze, status as proactivityStatus, suggest } from '../proactivityService.ts';
import {
  deleteSessionSummary,
  getSessionSummary,
  saveSessionSummary,
  summarizeSession,
} from '../memorySummarizer.ts';
import {
  detectLoops,
  readCostSummary,
  readTrace,
  summarizeMetrics,
} from '../observability.ts';
import {
  listAutonomyOverrides,
  recommendAutonomy,
  setAutonomyOverride,
} from '../autonomyGovernor.ts';
import { evaluatePolicy } from '../policyEngine.ts';
import { undoLatest } from '../undoLedger.ts';
import type { CapabilityDefinition, RiskLevel, ToolContext } from '../types.ts';
import { capabilities, deepClone, defineCapability, makeId } from '../capabilityRegistry.ts';

// ---------------------------------------------------------------------------
// Backend & QA
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.backend.list_mocks',
  namespace: 'studio.backend',
  title: 'Listar mocks de API',
  description: 'Lista endpoints mock do Backend Studio.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['backend'],
  handler: () => ({ endpoints: serverState.mockEndpoints }),
});

defineCapability({
  id: 'studio.backend.create_mock',
  namespace: 'studio.backend',
  title: 'Criar mock de API',
  description: 'Cria um endpoint mock com status e latência.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    name: z.string().min(1).max(120),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    path: z.string().min(1).max(200),
    status_code: z.number().int().min(100).max(599).optional(),
    latency_ms: z.number().int().min(0).max(60_000).optional(),
    response_body: z.unknown().optional(),
  }),
  tags: ['backend'],
  handler: (input, ctx) => {
    const record = {
      id: makeId('mock'),
      name: input.name,
      method: input.method || 'GET',
      path: input.path,
      status_code: input.status_code || 200,
      latency_ms: input.latency_ms || 45,
      response_body: input.response_body ?? { status: 'ok' },
      enabled: true,
      created_at: nowIso(),
    };
    serverState.mockEndpoints.push(record);
    ctx.registerUndo?.({
      label: `Excluir mock ${record.name}`,
      run: () => {
        serverState.mockEndpoints = serverState.mockEndpoints.filter((item) => item.id !== record.id);
      },
    });
    return { endpoint: record };
  },
});

defineCapability({
  id: 'studio.backend.delete_mock',
  namespace: 'studio.backend',
  title: 'Excluir mock de API',
  description: 'Remove um endpoint mock.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ id: z.string().min(1).max(120) }),
  tags: ['backend'],
  handler: (input, ctx) => {
    const record = serverState.mockEndpoints.find((item) => item.id === input.id);
    if (!record) throw new Error('Mock não encontrado.');
    serverState.mockEndpoints = serverState.mockEndpoints.filter((item) => item.id !== input.id);
    ctx.registerUndo?.({
      label: `Restaurar mock ${record.name}`,
      run: () => {
        serverState.mockEndpoints.push(record);
      },
    });
    return { deleted: true, id: input.id };
  },
});

function runReadOnlySql(ctx: ToolContext, sql: string): unknown {
  const trimmed = String(sql || '').trim();
  if (!/^(select|explain|pragma)\b/i.test(trimmed)) {
    throw new Error('Apenas SELECT/EXPLAIN/PRAGMA são permitidos nesta ferramenta.');
  }
  if (/;\s*\S/.test(trimmed)) {
    throw new Error('Múltiplas instruções não são permitidas.');
  }
  const db = ctx.store?.getDatabaseHandle();
  if (!db) throw new Error('Banco local indisponível.');
  const statement = db.prepare(trimmed);
  const rows = statement.all() as Record<string, unknown>[];
  return { rows: rows.slice(0, 200), row_count: rows.length, truncated: rows.length > 200 };
}

defineCapability({
  id: 'studio.backend.run_sql',
  namespace: 'studio.backend',
  title: 'Consultar SQL (somente leitura)',
  description: 'Executa SELECT/EXPLAIN/PRAGMA no banco local, limitado a 200 linhas.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => runReadOnlySql(ctx, input.sql),
});

defineCapability({
  id: 'studio.backend.execute_sql',
  namespace: 'studio.backend',
  title: 'Executar SQL de escrita',
  description: 'Executa INSERT/UPDATE/DELETE com aprovação explícita.',
  risk: 'destructive',
  undoable: false,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => {
    const trimmed = String(input.sql || '').trim();
    if (!/^(insert|update|delete)\b/i.test(trimmed)) {
      throw new Error('Apenas INSERT/UPDATE/DELETE são permitidos aqui.');
    }
    if (/;\s*\S/.test(trimmed)) throw new Error('Múltiplas instruções não são permitidas.');
    const db = ctx.store?.getDatabaseHandle();
    if (!db) throw new Error('Banco local indisponível.');
    const result = db.prepare(trimmed).run();
    return { changes: Number(result.changes || 0) };
  },
});

defineCapability({
  id: 'studio.backend.explain_plan',
  namespace: 'studio.backend',
  title: 'Explicar plano de consulta',
  description: 'Retorna o plano de execução (EXPLAIN QUERY PLAN) de um SELECT.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => {
    const sql = String(input.sql || '').trim();
    if (!/^select\b/i.test(sql)) throw new Error('Informe um SELECT.');
    return runReadOnlySql(ctx, `EXPLAIN QUERY PLAN ${sql}`);
  },
});

const QA_CHECKS: Array<{ name: string; run: () => { status: 'passed' | 'failed' | 'skipped'; detail: string } }> = [
  {
    name: 'capabilities_registered',
    run: () => {
      const total = capabilities.size;
      return total >= 30
        ? { status: 'passed', detail: `${total} capacidades declaradas.` }
        : { status: 'failed', detail: `Apenas ${total} capacidades declaradas.` };
    },
  },
  {
    name: 'policy_blocks_read_only',
    run: () => {
      const capability = capabilities.get('studio.design.apply_tokens');
      if (!capability) return { status: 'skipped', detail: 'Capacidade ausente.' };
      const decision = evaluatePolicy({
        capability,
        ctx: {
          requestId: 'qa',
          actor: 'qa',
          userId: 'qa',
          role: 'auditor',
          source: 'system',
          autonomy: 'read_only',
          scopes: ['studio:read'],
        },
        input: {},
      });
      return decision.outcome === 'deny'
        ? { status: 'passed', detail: 'Política bloqueia escrita de ator read_only.' }
        : { status: 'failed', detail: `Política retornou ${decision.outcome}.` };
    },
  },
  {
    name: 'agents_catalog_available',
    run: () =>
      serverState.agentsList.length > 0
        ? { status: 'passed', detail: `${serverState.agentsList.length} agentes no catálogo.` }
        : { status: 'failed', detail: 'Catálogo de agentes vazio.' },
  },
];

defineCapability({
  id: 'studio.qa.run_suite',
  namespace: 'studio.qa',
  title: 'Rodar suíte de qualidade',
  description: 'Executa verificações determinísticas de contrato, política e catálogo.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ project_id: z.string().max(120).optional(), suite: z.string().max(120).optional() }),
  tags: ['qa'],
  handler: (input) => {
    const checks = QA_CHECKS.map((check) => ({ name: check.name, ...check.run() }));
    const failed = checks.some((check) => check.status === 'failed');
    const record = {
      id: makeId('qa'),
      project_id: input.project_id || 'workspace',
      suite: input.suite || 'control-plane',
      status: (failed ? 'failed' : 'passed') as 'passed' | 'failed',
      checks,
      started_at: nowIso(),
      finished_at: nowIso(),
    };
    controlPlaneState.qaRuns.unshift(record);
    if (controlPlaneState.qaRuns.length > 50) controlPlaneState.qaRuns.length = 50;
    return { run_id: record.id, status: record.status, checks };
  },
});

defineCapability({
  id: 'studio.qa.compare_baseline',
  namespace: 'studio.qa',
  title: 'Comparar com a linha de base',
  description: 'Compara a última execução com a anterior e reporta regressões.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ project_id: z.string().max(120).optional() }),
  tags: ['qa'],
  handler: (input) => {
    const runs = controlPlaneState.qaRuns.filter((run) => !input.project_id || run.project_id === input.project_id);
    if (runs.length < 2) return { available: false, regressions: [], reason: 'Menos de duas execuções.' };
    const [current, baseline] = runs;
    const baselineMap = new Map(baseline.checks.map((check) => [check.name, check.status]));
    const regressions = current.checks
      .filter((check) => baselineMap.get(check.name) === 'passed' && check.status !== 'passed')
      .map((check) => ({ name: check.name, status: check.status, detail: check.detail }));
    return { available: true, current_run: current.id, baseline_run: baseline.id, regressions };
  },
});

defineCapability({
  id: 'studio.qa.list_runs',
  namespace: 'studio.qa',
  title: 'Listar execuções de QA',
  description: 'Lista as últimas execuções de qualidade.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
  tags: ['qa'],
  handler: (input) => ({ runs: controlPlaneState.qaRuns.slice(0, input.limit || 10) }),
});
