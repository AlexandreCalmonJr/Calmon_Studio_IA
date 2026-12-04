/**
 * Tool Gateway: o único caminho de execução de capacidades.
 *
 * Valida schema → aplica política → pede aprovação (quando necessário) →
 * executa → registra undo → audita → mede. O modelo nunca chama um handler
 * diretamente.
 */
import crypto from 'node:crypto';
import {
  nowIso,
  recordApprovalEntry,
  recordAuditEntry,
  serverState,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { getCapability } from './capabilities.ts';
import { evaluatePolicy, normalizeScopes } from './policyEngine.ts';
import { performUndo, registerUndo } from './undoLedger.ts';
import { recordMetric } from './observability.ts';
import type {
  ApprovalRequest,
  ToolContext,
  ToolResult,
  UndoRegistration,
} from './types.ts';

export interface InvokeOptions {
  capabilityId: string;
  input?: unknown;
  ctx: ToolContext;
  approvalId?: string;
}

function summarizeInput(input: unknown): string {
  try {
    const text = JSON.stringify(input);
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  } catch {
    return '[input não serializável]';
  }
}

function createApproval(input: {
  capabilityId: string;
  title: string;
  risk: string;
  payload: unknown;
  ctx: ToolContext;
  reason: string;
}): ApprovalRequest {
  const approval: ApprovalRequest = {
    id: `apr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    capabilityId: input.capabilityId,
    title: input.title,
    summary: `${input.reason} Entrada: ${summarizeInput(input.payload)}`,
    risk: input.risk as ApprovalRequest['risk'],
    input: input.payload,
    actor: input.ctx.actor,
    userId: input.ctx.userId,
    sessionId: input.ctx.sessionId,
    source: input.ctx.source,
    status: 'pending',
    createdAt: nowIso(),
  };

  recordApprovalEntry(
    {
      id: approval.id,
      status: 'pending',
      title: approval.title,
      capabilityId: approval.capabilityId,
      summary: approval.summary,
      risk: approval.risk,
      input: approval.input,
      actor: approval.actor,
      userId: approval.userId,
      sessionId: approval.sessionId,
      source: approval.source,
      createdAt: approval.createdAt,
      dryRunPreviewPt: approval.summary,
    },
    input.ctx.store
  );

  return approval;
}

export async function invokeCapability(options: InvokeOptions): Promise<ToolResult> {
  const startedAt = Date.now();
  const capability = getCapability(options.capabilityId);
  const requestId = options.ctx.requestId;

  if (!capability) {
    return {
      ok: false,
      status: 'failed',
      capabilityId: options.capabilityId,
      requestId,
      error: `Capacidade desconhecida: ${options.capabilityId}`,
      durationMs: Date.now() - startedAt,
    };
  }

  const parsed = capability.inputSchema.safeParse(options.input === undefined ? {} : options.input);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ')
      .slice(0, 500);
    recordMetric({
      capabilityId: capability.id,
      status: 'failed',
      risk: capability.risk,
      durationMs: Date.now() - startedAt,
      actor: options.ctx.actor,
      source: options.ctx.source,
      sessionId: options.ctx.sessionId,
      budgetMs: capability.latencyBudgetMs,
    });
    return {
      ok: false,
      status: 'failed',
      capabilityId: capability.id,
      requestId,
      error: `Entrada inválida: ${message}`,
      durationMs: Date.now() - startedAt,
    };
  }

  const ctx: ToolContext = {
    ...options.ctx,
    scopes: options.ctx.scopes?.length ? options.ctx.scopes : normalizeScopes(options.ctx.role),
    approvalId: options.approvalId || options.ctx.approvalId,
  };

  const decision = evaluatePolicy(
    { capability, ctx, input: parsed.data },
    { killSwitchActive: serverState.killSwitchActive }
  );

  if (decision.outcome === 'deny') {
    recordAuditEntry(
      {
        actor: ctx.actor,
        action: capability.id,
        resource: capability.namespace,
        status: 'denied',
        severity: capability.risk,
        details: `Negado: ${decision.reason} | entrada=${summarizeInput(parsed.data)}`,
      },
      ctx.store
    );
    recordMetric({
      capabilityId: capability.id,
      status: 'denied',
      risk: capability.risk,
      durationMs: Date.now() - startedAt,
      actor: ctx.actor,
      source: ctx.source,
      sessionId: ctx.sessionId,
      budgetMs: capability.latencyBudgetMs,
    });
    return {
      ok: false,
      status: 'denied',
      capabilityId: capability.id,
      requestId,
      error: decision.reason,
      durationMs: Date.now() - startedAt,
    };
  }

  if (decision.outcome === 'review') {
    const approval = createApproval({
      capabilityId: capability.id,
      title: capability.title,
      risk: capability.risk,
      payload: parsed.data,
      ctx,
      reason: decision.reason,
    });
    recordMetric({
      capabilityId: capability.id,
      status: 'pending_approval',
      risk: capability.risk,
      durationMs: Date.now() - startedAt,
      actor: ctx.actor,
      source: ctx.source,
      sessionId: ctx.sessionId,
      budgetMs: capability.latencyBudgetMs,
    });
    return {
      ok: true,
      status: 'pending_approval',
      capabilityId: capability.id,
      requestId,
      approval,
      durationMs: Date.now() - startedAt,
    };
  }

  const undoRegistrations: UndoRegistration[] = [];
  ctx.registerUndo = (registration) => {
    undoRegistrations.push(registration);
  };

  let result: ToolResult;
  try {
    const output = await capability.handler(parsed.data, ctx);
    let undoId: string | undefined;
    for (const registration of undoRegistrations) {
      const entry = registerUndo({
        capabilityId: capability.id,
        actor: ctx.actor,
        registration,
      });
      undoId = entry.id;
    }

    result = {
      ok: true,
      status: 'executed',
      capabilityId: capability.id,
      requestId,
      output,
      undoId,
      durationMs: Date.now() - startedAt,
    };

    recordAuditEntry(
      {
        actor: ctx.actor,
        action: capability.id,
        resource: capability.namespace,
        status: 'executed',
        severity: capability.risk,
        details: `Executado em ${result.durationMs}ms | entrada=${summarizeInput(parsed.data)}${undoId ? ` | undo=${undoId}` : ''}`,
      },
      ctx.store
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha ao executar a capacidade.';
    result = {
      ok: false,
      status: 'failed',
      capabilityId: capability.id,
      requestId,
      error: message,
      durationMs: Date.now() - startedAt,
    };
    recordAuditEntry(
      {
        actor: ctx.actor,
        action: capability.id,
        resource: capability.namespace,
        status: 'failed',
        severity: capability.risk,
        details: `Falhou: ${message.slice(0, 300)} | entrada=${summarizeInput(parsed.data)}`,
      },
      ctx.store
    );
  }

  recordMetric({
    capabilityId: capability.id,
    status: result.status,
    risk: capability.risk,
    durationMs: result.durationMs,
    actor: ctx.actor,
    source: ctx.source,
    sessionId: ctx.sessionId,
    budgetMs: capability.latencyBudgetMs,
  });

  return result;
}

function findApproval(id: string): Record<string, any> | null {
  const item = serverState.approvals.find((entry) => entry.id === id);
  return item || null;
}

export async function decideApproval(input: {
  approvalId: string;
  action: 'approve' | 'reject';
  actor: string;
  reason?: string;
  store?: LocalSqliteBrainStore;
}): Promise<{ ok: boolean; approval?: Record<string, any>; result?: ToolResult; error?: string }> {
  const approval = findApproval(input.approvalId);
  if (!approval) return { ok: false, error: 'approval_not_found' };
  if (approval.status !== 'pending') return { ok: false, error: `approval_${approval.status}`, approval };

  approval.status = input.action === 'approve' ? 'approved' : 'rejected';
  approval.decidedAt = nowIso();
  approval.decidedBy = input.actor;
  approval.reason = input.reason || '';

  if (input.action === 'reject') {
    recordAuditEntry(
      {
        actor: input.actor,
        action: 'approval.reject',
        resource: String(approval.capabilityId || 'approval'),
        status: 'rejected',
        severity: String(approval.risk || 'write'),
        details: `Aprovação ${input.approvalId} recusada.`,
      },
      input.store
    );
    return { ok: true, approval };
  }

  const ctx: ToolContext = {
    requestId: `req_${Date.now().toString(36)}`,
    actor: input.actor,
    userId: String(approval.userId || 'admin'),
    role: 'admin',
    source: (approval.source as ToolContext['source']) || 'api',
    autonomy: 'autonomous',
    scopes: ['*'],
    sessionId: approval.sessionId,
    approvalId: input.approvalId,
    store: input.store,
  };

  const result = await invokeCapability({
    capabilityId: String(approval.capabilityId || ''),
    input: approval.input,
    ctx,
    approvalId: input.approvalId,
  });

  approval.execution = {
    status: result.status,
    ok: result.ok,
    durationMs: result.durationMs,
    undoId: result.undoId,
    error: result.error,
  };

  return { ok: true, approval, result };
}

export function pendingApprovalPayload(): Array<Record<string, unknown>> {
  return serverState.approvals.filter((item) => item.status === 'pending');
}

export { performUndo };
