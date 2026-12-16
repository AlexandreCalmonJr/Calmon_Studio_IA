/**
 * Rotas HTTP do Control Plane.
 *
 * Prefixo: `/control-plane`. O assistente, a UI e clientes MCP consomem o mesmo
 * manifest e o mesmo gateway.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { getOwnerUserId, requireAuth, serverState } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { parseBody } from '../security/validateRequest.ts';
import { requireRole } from '../security/serverHardening.ts';
import { capabilityManifest, getCapability, listCapabilities } from './capabilities.ts';
import { commandHelp, listCommands, matchCommands } from './commandRegistry.ts';
import { invokeCapability, decideApproval } from './toolGateway.ts';
import { listUndo, performUndo, undoLatest } from './undoLedger.ts';
import { normalizeScopes } from './policyEngine.ts';
import {
  openLiveSession,
  getLiveSession,
  listLiveSessions,
  closeLiveSession,
  interruptLiveSession,
  setLiveMuted,
  setLiveMode,
} from './liveSessionManager.ts';
import { captureContext, describeContext, redactPii } from './contextService.ts';
import { configure as configureProactivity, snooze, status as proactivityStatus, suggest } from './proactivityService.ts';
import {
  listProactiveCandidates,
  previewProactivity,
  queueProactiveCandidate,
  runProactivityTick,
} from './proactivityScheduler.ts';
import {
  getSessionSummary,
  listSessionSummaries,
  summarizeSession,
} from './memorySummarizer.ts';
import {
  detectLoops,
  readCostSummary,
  readTrace,
  summarizeMetrics,
} from './observability.ts';
import { handleMcpRequest } from './mcpServer.ts';
import { listAutonomyOverrides, recommendAutonomy, setAutonomyOverride } from './autonomyGovernor.ts';
import {
  countPersistedMetrics,
  isMetricsPersistenceEnabled,
  loadPersistedMetrics,
} from './metricsStore.ts';
import { controlPlaneState } from './state.ts';
import type { ActorRole, AutonomyLevel, ToolContext, ToolSource } from './types.ts';

const ResolveCommandSchema = z.object({ text: z.string().trim().min(1).max(4_000) }).strict();

const ExecuteCommandSchema = z
  .object({
    text: z.string().trim().min(1).max(4_000),
    session_id: z.string().max(120).optional(),
    source: z.enum(['voice', 'chat', 'ui', 'agent', 'api', 'workflow', 'system']).optional(),
    approval_id: z.string().max(120).optional(),
  })
  .strict();

const InvokeSchema = z
  .object({
    capability_id: z.string().trim().min(1).max(160),
    input: z.unknown().optional(),
    session_id: z.string().max(120).optional(),
    source: z.enum(['voice', 'chat', 'ui', 'agent', 'api', 'workflow', 'system']).optional(),
    approval_id: z.string().max(120).optional(),
  })
  .strict();

const ApprovalDecisionSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    reason: z.string().max(500).optional(),
  })
  .strict();

const LiveOpenSchema = z
  .object({
    mode: z.enum(['live', 'discreet', 'focus']).optional(),
    transport: z.enum(['webrtc', 'websocket', 'fallback']).optional(),
    resume_session_id: z.string().max(120).optional(),
  })
  .strict();

const LiveMuteSchema = z.object({ muted: z.boolean() }).strict();
const LiveModeSchema = z.object({ mode: z.enum(['live', 'discreet', 'focus']) }).strict();

const ContextSnapshotSchema = z
  .object({
    app: z.string().max(120).optional(),
    window_title: z.string().max(240).optional(),
    text: z.string().max(40_000).optional(),
  })
  .strict();

const ContextRedactSchema = z.object({ text: z.string().min(1).max(60_000) }).strict();

const ProactivitySuggestSchema = z
  .object({ title: z.string().min(1).max(200), body: z.string().max(800).optional() })
  .strict();
const ProactivitySnoozeSchema = z.object({ minutes: z.number().int().min(1).max(1_440) }).strict();
const ProactivityConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    min_interval_minutes: z.number().int().min(1).max(1_440).optional(),
    quiet_hours_start: z.number().int().min(0).max(23).optional(),
    quiet_hours_end: z.number().int().min(0).max(23).optional(),
  })
  .strict();

const AutonomySchema = z
  .object({
    capability_id: z.string().min(1).max(160),
    override: z.enum(['autonomous', 'ask_approval']),
  })
  .strict();

export interface ControlPlaneRouterDeps {
  store?: LocalSqliteBrainStore;
}

function requestRole(req: Request): ActorRole {
  const user = (req as Request & { calmonUser?: { role?: string } }).calmonUser;
  const role = user?.role;
  if (role === 'admin' || role === 'developer' || role === 'auditor') return role;
  // Sem papel explícito na sessão, aplica menor privilégio (somente leitura).
  return 'auditor';
}

export function buildToolContext(
  req: Request,
  options: {
    store?: LocalSqliteBrainStore;
    source?: ToolSource;
    sessionId?: string;
    approvalId?: string;
    role?: ActorRole;
    autonomy?: AutonomyLevel;
  } = {}
): ToolContext {
  const user = (req as Request & { calmonUser?: { username?: string; role?: string } }).calmonUser;
  const session = (req as Request & { calmonSession?: { session_id?: string } }).calmonSession;
  const role = options.role || requestRole(req);
  const autonomy: AutonomyLevel =
    options.autonomy || (role === 'admin' ? 'autonomous' : role === 'developer' ? 'ask_approval' : 'read_only');

  return {
    requestId: `req_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    actor: user?.username || getOwnerUserId(req) || 'admin',
    userId: getOwnerUserId(req) || 'admin',
    role,
    source: options.source || 'api',
    autonomy,
    scopes: normalizeScopes(role),
    sessionId: options.sessionId || session?.session_id,
    approvalId: options.approvalId,
    store: options.store,
  };
}

function resolveLatestRefs(args: Record<string, unknown>): Record<string, unknown> {
  const resolved = { ...args };

  if (resolved.session_id === 'latest') {
    const sessions = listLiveSessions();
    resolved.session_id = sessions[sessions.length - 1]?.id || '';
  }
  if (resolved.id === 'latest') {
    const first: any = serverState.savedWorkflows[0];
    resolved.id = first?.id || '';
  }
  if (resolved.memory_id === 'latest') {
    const first: any = controlPlaneState.knowledge[0];
    resolved.memory_id = first?.id || '';
  }
  if (resolved.app_id === 'latest') {
    const first = Array.from(serverState.appProjectStore.values())[0];
    resolved.app_id = first?.blueprint.id || '';
  }
  return resolved;
}

export function createControlPlaneRouter(deps?: ControlPlaneRouterDeps): Router {
  const router = Router();
  const store = deps?.store;

  router.get('/control-plane/health', requireAuth, (_req: Request, res: Response) => {
    res.json({
      ok: true,
      capabilities: listCapabilities().length,
      commands: listCommands().length,
      kill_switch_active: serverState.killSwitchActive,
    });
  });

  router.get('/control-plane/capabilities', requireAuth, (req: Request, res: Response) => {
    const namespace = typeof req.query.namespace === 'string' ? req.query.namespace : undefined;
    const risk = typeof req.query.risk === 'string' ? (req.query.risk as any) : undefined;
    const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
    const capabilities = capabilityManifest({ namespace, risk, tag });
    res.json({
      total: capabilities.length,
      namespaces: Array.from(new Set(listCapabilities().map((capability) => capability.namespace))).sort(),
      capabilities,
    });
  });

  router.get('/control-plane/commands', requireAuth, (_req: Request, res: Response) => {
    res.json({
      total: listCommands().length,
      commands: listCommands().map((command) => ({
        id: command.id,
        title: command.title,
        description: command.description,
        capabilityId: command.capabilityId,
        examples: command.examples,
        universal: command.universal === true,
      })),
    });
  });

  router.get('/control-plane/commands/help', requireAuth, (_req: Request, res: Response) => {
    res.json({ groups: commandHelp() });
  });

  router.post('/control-plane/commands/resolve', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ResolveCommandSchema, req, res);
    if (!parsed) return;
    const matches = matchCommands(parsed.text);
    res.json({
      text: parsed.text,
      match: matches[0] || null,
      alternatives: matches.slice(1, 3),
    });
  });

  router.post('/control-plane/commands/execute', requireAuth, async (req: Request, res: Response) => {
    const parsed = parseBody(ExecuteCommandSchema, req, res);
    if (!parsed) return;

    const match = matchCommands(parsed.text)[0];
    if (!match) {
      res.status(404).json({ error: 'command_not_found', text: parsed.text });
      return;
    }
    if (match.needsDisambiguation) {
      res.json({
        status: 'disambiguation',
        match: {
          commandId: match.command.id,
          title: match.command.title,
          confidence: match.confidence,
        },
        disambiguation: match.disambiguation,
      });
      return;
    }
    if (!match.command.capabilityId) {
      res.json({
        status: 'handled_locally',
        commandId: match.command.id,
        title: match.command.title,
        reply: `Comando "${match.command.title}" tratado pelo assistente.`,
      });
      return;
    }

    const args = resolveLatestRefs(match.args);
    const result = await invokeCapability({
      capabilityId: match.command.capabilityId,
      input: args,
      ctx: buildToolContext(req, {
        store,
        source: parsed.source || 'api',
        sessionId: parsed.session_id,
        approvalId: parsed.approval_id,
      }),
      approvalId: parsed.approval_id,
    });

    res.json({
      status: result.status,
      commandId: match.command.id,
      confidence: match.confidence,
      result,
    });
  });

  router.post('/control-plane/invoke', requireAuth, async (req: Request, res: Response) => {
    const parsed = parseBody(InvokeSchema, req, res);
    if (!parsed) return;

    const result = await invokeCapability({
      capabilityId: parsed.capability_id,
      input: parsed.input,
      ctx: buildToolContext(req, {
        store,
        source: parsed.source || 'api',
        sessionId: parsed.session_id,
        approvalId: parsed.approval_id,
      }),
      approvalId: parsed.approval_id,
    });

    const statusCode = result.status === 'executed' ? 200 : result.status === 'pending_approval' ? 202 : 400;
    res.status(statusCode).json(result);
  });

  router.get('/control-plane/undo', requireAuth, (req: Request, res: Response) => {
    const limit = Number(req.query.limit) || 20;
    res.json({ entries: listUndo(limit) });
  });

  router.post('/control-plane/undo/latest', requireAuth, async (req: Request, res: Response) => {
    const outcome = await undoLatest();
    const ctx = buildToolContext(req, { store });
    if (outcome.ok) {
      const { recordAuditEntry } = await import('../state/serverState.ts');
      recordAuditEntry(
        {
          actor: ctx.actor,
          action: 'undo.latest',
          resource: 'control-plane',
          status: 'executed',
          severity: 'write',
          details: `Undo executado: ${outcome.entry?.label || 'sem rótulo'}`,
        },
        store
      );
    }
    res.status(outcome.ok ? 200 : 409).json(outcome);
  });

  router.post('/control-plane/undo/:id', requireAuth, async (req: Request, res: Response) => {
    const outcome = await performUndo(String(req.params.id || ''));
    res.status(outcome.ok ? 200 : 409).json(outcome);
  });

  router.get('/control-plane/approvals', requireAuth, (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    res.json({
      approvals: serverState.approvals.filter((item) => status === 'all' || item.status === status),
    });
  });

  // Aprovar é ato administrativo: nunca o próprio solicitante decide.
  router.post('/control-plane/approvals/:id/decide', requireAuth, requireRole('admin'), async (req: Request, res: Response) => {
    const parsed = parseBody(ApprovalDecisionSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    const outcome = await decideApproval({
      approvalId: String(req.params.id || ''),
      action: parsed.action,
      actor: ctx.actor,
      reason: parsed.reason,
      store,
    });
    if (!outcome.ok) {
      res.status(outcome.error === 'approval_not_found' ? 404 : 409).json(outcome);
      return;
    }
    res.json(outcome);
  });

  // --- Live ---
  router.post('/control-plane/live/session', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(LiveOpenSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    res.json(
      openLiveSession({
        userId: ctx.userId,
        mode: parsed.mode,
        transport: parsed.transport,
        resumeSessionId: parsed.resume_session_id,
      })
    );
  });

  router.get('/control-plane/live/sessions', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    res.json({ sessions: listLiveSessions(ctx.userId) });
  });

  router.get('/control-plane/live/session/:id', requireAuth, (req: Request, res: Response) => {
    const session = getLiveSession(String(req.params.id || ''));
    if (!session) {
      res.status(404).json({ error: 'session_not_found' });
      return;
    }
    res.json({ session });
  });

  router.delete('/control-plane/live/session/:id', requireAuth, (req: Request, res: Response) => {
    res.json({ session: closeLiveSession(String(req.params.id || '')) });
  });

  router.post('/control-plane/live/session/:id/interrupt', requireAuth, (req: Request, res: Response) => {
    res.json({ session: interruptLiveSession(String(req.params.id || '')), budget_ms: 150 });
  });

  router.post('/control-plane/live/session/:id/mute', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(LiveMuteSchema, req, res);
    if (!parsed) return;
    res.json({ session: setLiveMuted(String(req.params.id || ''), parsed.muted) });
  });

  router.post('/control-plane/live/session/:id/mode', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(LiveModeSchema, req, res);
    if (!parsed) return;
    res.json({ session: setLiveMode(String(req.params.id || ''), parsed.mode) });
  });

  // --- Contexto ---
  router.post('/control-plane/context/snapshot', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ContextSnapshotSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    res.json({
      snapshot: captureContext({
        userId: ctx.userId,
        app: parsed.app,
        windowTitle: parsed.window_title,
        text: parsed.text,
      }),
    });
  });

  router.get('/control-plane/context', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    res.json(describeContext(ctx.userId));
  });

  router.post('/control-plane/context/redact', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ContextRedactSchema, req, res);
    if (!parsed) return;
    res.json(redactPii(parsed.text));
  });

  // --- Proatividade ---
  router.get('/control-plane/proactivity', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    res.json(proactivityStatus(ctx.userId));
  });

  router.post('/control-plane/proactivity/suggest', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ProactivitySuggestSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    res.json(suggest(ctx.userId, parsed));
  });

  router.post('/control-plane/proactivity/snooze', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ProactivitySnoozeSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    res.json(snooze(ctx.userId, parsed.minutes));
  });

  router.post('/control-plane/proactivity/configure', requireAuth, (req: Request, res: Response) => {
    const parsed = parseBody(ProactivityConfigSchema, req, res);
    if (!parsed) return;
    const ctx = buildToolContext(req, { store });
    res.json(configureProactivity(ctx.userId, parsed));
  });

  router.get('/control-plane/proactivity/queue', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    res.json({
      candidates: listProactiveCandidates(ctx.userId),
      preview: previewProactivity(ctx.userId),
    });
  });

  router.post('/control-plane/proactivity/queue', requireAuth, (req: Request, res: Response) => {
    const title = String(req.body?.title || '').trim();
    if (!title) {
      res.status(400).json({ error: 'title_required' });
      return;
    }
    const ctx = buildToolContext(req, { store });
    res.status(201).json({
      candidate: queueProactiveCandidate({
        id: String(req.body?.id || `manual_${Date.now().toString(36)}`),
        userId: ctx.userId,
        title,
        body: typeof req.body?.body === 'string' ? req.body.body : undefined,
        dueAt: typeof req.body?.due_at === 'string' ? req.body.due_at : undefined,
      }),
    });
  });

  router.post('/control-plane/proactivity/tick', requireAuth, (req: Request, res: Response) => {
    res.json(runProactivityTick({ automatic: req.body?.automatic !== false }));
  });

  // --- Memória longa ---
  router.get('/control-plane/memory/summaries', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    res.json({ summaries: listSessionSummaries(ctx.userId, Number(req.query.limit) || 20) });
  });

  router.get('/control-plane/memory/summaries/:sessionId', requireAuth, (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store });
    const summary = getSessionSummary(ctx.userId, String(req.params.sessionId || ''));
    if (!summary) {
      res.status(404).json({ error: 'summary_not_found' });
      return;
    }
    res.json({ summary });
  });

  router.post('/control-plane/memory/summarize', requireAuth, (req: Request, res: Response) => {
    const sessionId = String(req.body?.session_id || '').trim();
    if (!sessionId) {
      res.status(400).json({ error: 'session_id_required' });
      return;
    }
    const ctx = buildToolContext(req, { store });
    const rawTurns = Array.isArray(req.body?.turns) ? req.body.turns : [];
    const turns = rawTurns
      .filter((turn: unknown) => turn && typeof turn === 'object')
      .map((turn: { role?: unknown; content?: unknown }) => ({
        role: turn.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: String(turn.content || '').slice(0, 8_000),
      }))
      .filter((turn: { content: string }) => turn.content.length > 0);
    res.json({
      summary: summarizeSession({
        userId: ctx.userId,
        sessionId,
        turns,
        minTurns: Number(req.body?.min_turns) || undefined,
        force: req.body?.force !== false,
      }),
    });
  });

  // --- Métricas / autonomia ---
  router.get('/control-plane/metrics/summary', requireAuth, (req: Request, res: Response) => {
    res.json(
      summarizeMetrics({
        capabilityId: typeof req.query.capability_id === 'string' ? req.query.capability_id : undefined,
        sessionId: typeof req.query.session_id === 'string' ? req.query.session_id : undefined,
      })
    );
  });

  router.get('/control-plane/metrics/trace', requireAuth, (req: Request, res: Response) => {
    res.json({
      trace: readTrace({
        capabilityId: typeof req.query.capability_id === 'string' ? req.query.capability_id : undefined,
        sessionId: typeof req.query.session_id === 'string' ? req.query.session_id : undefined,
        limit: Number(req.query.limit) || 20,
      }),
    });
  });

  router.get('/control-plane/metrics/loops', requireAuth, (_req: Request, res: Response) => {
    res.json({ loops: detectLoops() });
  });

  // Exportação do histórico: usa o SQLite quando disponível e cai para o buffer
  // em memória em ambientes sem persistência.
  router.get('/control-plane/metrics/export', requireAuth, (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(2_000, Number(req.query.limit) || 500));
    const filter = {
      limit,
      capabilityId: typeof req.query.capability_id === 'string' ? req.query.capability_id : undefined,
      sessionId: typeof req.query.session_id === 'string' ? req.query.session_id : undefined,
    };
    const persisted = loadPersistedMetrics(filter);
    const metrics = persisted.length > 0 ? persisted : controlPlaneState.metrics.slice(0, limit);
    res.json({
      exportedAt: new Date().toISOString(),
      persistenceEnabled: isMetricsPersistenceEnabled(),
      totalPersisted: countPersistedMetrics(),
      count: metrics.length,
      metrics,
    });
  });

  router.get('/control-plane/metrics/cost', requireAuth, (_req: Request, res: Response) => {
    res.json(readCostSummary());
  });

  router.get('/control-plane/autonomy', requireAuth, (_req: Request, res: Response) => {
    res.json({ overrides: listAutonomyOverrides(), recommendations: recommendAutonomy() });
  });

  router.post('/control-plane/autonomy', requireAuth, async (req: Request, res: Response) => {
    const parsed = parseBody(AutonomySchema, req, res);
    if (!parsed) return;
    if (!getCapability(parsed.capability_id)) {
      res.status(404).json({ error: 'capability_not_found' });
      return;
    }
    res.json({
      capability_id: parsed.capability_id,
      override: setAutonomyOverride(parsed.capability_id, parsed.override),
    });
  });

  // --- MCP ---
  router.get('/control-plane/mcp', requireAuth, (_req: Request, res: Response) => {
    res.json({
      protocolVersion: '2025-06-18',
      server: 'calmon-studio-control-plane',
      tools: capabilityManifest().length,
      endpoint: '/control-plane/mcp',
    });
  });

  router.post('/control-plane/mcp', requireAuth, async (req: Request, res: Response) => {
    const ctx = buildToolContext(req, { store, source: 'api' });
    const response = await handleMcpRequest(req.body || {}, ctx);
    res.json(response);
  });

  return router;
}
