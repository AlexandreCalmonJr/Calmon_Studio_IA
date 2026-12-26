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

/** Tempo de vida de uma aprovação; vencida, nunca autoriza execução. */
export const APPROVAL_TTL_MS = 30 * 60 * 1000;

function summarizeInput(input: unknown): string {
  try {
    const text = JSON.stringify(input);
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  } catch {
    return '[input não serializável]';
  }
}

/** JSON canônico (chaves ordenadas) para comparar entradas sem depender de ordem. */
function canonicalize(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

/** Hash estável da entrada; vincula a aprovação à ferramenta e aos argumentos exatos. */
export function hashToolInput(input: unknown): string {
  return crypto.createHash('sha256').update(canonicalize(input)).digest('hex');
}

interface ApprovalValidationOk {
  ok: true;
  approval: Record<string, any>;
}
interface ApprovalValidationError {
  ok: false;
  code: string;
  reason: string;
}
type ApprovalValidation = ApprovalValidationOk | ApprovalValidationError;

function approvalExpiryMs(approval: Record<string, any>): number {
  const explicit = Date.parse(String(approval.expiresAt || ''));
  if (Number.isFinite(explicit)) return explicit;
  const created = Date.parse(String(approval.createdAt || ''));
  return Number.isFinite(created) ? created + APPROVAL_TTL_MS : Number.NaN;
}

/**
 * Valida uma aprovação antes de qualquer execução:
 * existe, não foi consumida, não expirou, foi aprovada por humano,
 * corresponde à capacidade e ao hash da entrada, e pertence ao mesmo usuário.
 *
 * Uma aprovação apenas `pending` NUNCA autoriza: isso seria autoaprovação.
 */
function validateApproval(input: {
  approvalId: string;
  capabilityId: string;
  input: unknown;
  ctx: ToolContext;
}): ApprovalValidation {
  const approval = findApproval(input.approvalId);
  if (!approval) {
    return { ok: false, code: 'approval_not_found', reason: 'Aprovação inexistente.' };
  }
  if (approval.consumedAt) {
    return { ok: false, code: 'approval_already_consumed', reason: 'Aprovação já utilizada (uso único).' };
  }
  const expiry = approvalExpiryMs(approval);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) {
    return { ok: false, code: 'approval_expired', reason: 'Aprovação expirada.' };
  }
  if (approval.status === 'rejected') {
    return { ok: false, code: 'approval_rejected', reason: 'Aprovação recusada por humano.' };
  }
  if (approval.status !== 'approved') {
    return {
      ok: false,
      code: 'approval_pending_human_decision',
      reason: 'Aprovação ainda pendente de decisão humana.',
    };
  }
  if (String(approval.capabilityId || '') !== input.capabilityId) {
    return {
      ok: false,
      code: 'approval_capability_mismatch',
      reason: `Aprovação é para outra capacidade (${String(approval.capabilityId || 'desconhecida')}).`,
    };
  }
  if (hashToolInput(approval.input) !== hashToolInput(input.input)) {
    return {
      ok: false,
      code: 'approval_input_mismatch',
      reason: 'Aprovação não corresponde aos argumentos desta execução.',
    };
  }
  if (String(approval.userId || '') !== input.ctx.userId) {
    return { ok: false, code: 'approval_owner_mismatch', reason: 'Aprovação pertence a outro usuário.' };
  }
  return { ok: true, approval };
}

/** Consumo atômico (síncrono antes do await do handler): uso único garantido. */
function consumeApproval(approval: Record<string, any>, ctx: ToolContext): boolean {
  if (approval.consumedAt) return false;
  approval.consumedAt = nowIso();
  approval.consumedBy = ctx.actor;
  return true;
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
    expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    requestContext: {
      role: input.ctx.role,
      autonomy: input.ctx.autonomy,
      scopes: [...input.ctx.scopes],
      actor: input.ctx.actor,
      userId: input.ctx.userId,
      source: input.ctx.source,
      sessionId: input.ctx.sessionId,
    },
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
      expiresAt: approval.expiresAt,
      requestContext: approval.requestContext,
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

  // Aprovação é validada de verdade antes da política: existência, decisão
  // humana, capacidade, hash da entrada, dono, expiração e uso único.
  let approvalValidation: ApprovalValidation | null = null;
  if (ctx.approvalId) {
    approvalValidation = validateApproval({
      approvalId: ctx.approvalId,
      capabilityId: capability.id,
      input: parsed.data,
      ctx,
    });
    if (approvalValidation.ok === false) {
      recordAuditEntry(
        {
          actor: ctx.actor,
          action: capability.id,
          resource: capability.namespace,
          status: 'denied',
          severity: capability.risk,
          details: `Aprovação inválida (${approvalValidation.code}): ${approvalValidation.reason} | approval=${ctx.approvalId} | entrada=${summarizeInput(parsed.data)}`,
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
        code: approvalValidation.code,
        error: approvalValidation.reason,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  const decision = evaluatePolicy(
    { capability, ctx, input: parsed.data },
    {
      killSwitchActive: serverState.killSwitchActive,
      approvalValidated: approvalValidation?.ok === true,
    }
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

  // Consome a aprovação antes de executar: no máximo uma execução por aprovação.
  if (approvalValidation?.ok && !consumeApproval(approvalValidation.approval, ctx)) {
    recordAuditEntry(
      {
        actor: ctx.actor,
        action: capability.id,
        resource: capability.namespace,
        status: 'denied',
        severity: capability.risk,
        details: `Aprovação já consumida em execução concorrente | approval=${ctx.approvalId}`,
      },
      ctx.store
    );
    return {
      ok: false,
      status: 'denied',
      capabilityId: capability.id,
      requestId,
      code: 'approval_already_consumed',
      error: 'Aprovação já utilizada (uso único).',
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
  if (approval.consumedAt) return { ok: false, error: 'approval_already_consumed', approval };
  const expiry = approvalExpiryMs(approval);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) {
    return { ok: false, error: 'approval_expired', approval };
  }
  if (approval.status !== 'pending') return { ok: false, error: `approval_${approval.status}`, approval };

  if (input.action === 'reject') {
    approval.status = 'rejected';
    approval.decidedAt = nowIso();
    approval.decidedBy = input.actor;
    approval.reason = input.reason || '';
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

  const capabilityId = String(approval.capabilityId || '');
  if (!getCapability(capabilityId)) {
    return { ok: false, error: 'capability_not_found', approval };
  }
  const snapshot = approval.requestContext as ApprovalRequest['requestContext'] | undefined;
  if (!snapshot || !snapshot.role) {
    // Sem o contexto original não há como executar sem elevar privilégios.
    return { ok: false, error: 'approval_context_missing', approval };
  }

  // Marca a decisão antes de executar (impede decisão concorrente).
  approval.status = 'approved';
  approval.decidedAt = nowIso();
  approval.decidedBy = input.actor;
  approval.reason = input.reason || '';

  // Contexto ORIGINAL do solicitante: papel, autonomia e escopos preservados.
  // A aprovação humana apenas autoriza; não promove o ator a admin autônomo.
  const ctx: ToolContext = {
    requestId: `req_${Date.now().toString(36)}`,
    actor: input.actor,
    userId: String(snapshot.userId || approval.userId || ''),
    role: snapshot.role,
    source: snapshot.source || (approval.source as ToolContext['source']) || 'api',
    autonomy: snapshot.autonomy,
    scopes: Array.isArray(snapshot.scopes) ? [...snapshot.scopes] : normalizeScopes(snapshot.role),
    sessionId: snapshot.sessionId || approval.sessionId,
    approvalId: input.approvalId,
    store: input.store,
  };

  const result = await invokeCapability({
    capabilityId,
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
    code: result.code,
  };

  return { ok: true, approval, result };
}

export function pendingApprovalPayload(): Array<Record<string, unknown>> {
  return serverState.approvals.filter((item) => item.status === 'pending');
}

export { performUndo };
