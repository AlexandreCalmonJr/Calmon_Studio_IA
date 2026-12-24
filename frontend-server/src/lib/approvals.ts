/** Contratos da central de aprovações (human-in-the-loop). */
import { apiJson } from './api';

/** Contexto original gravado pelo control plane junto ao pedido. */
export interface ApprovalRequestContext {
  role?: string;
  autonomy?: string;
  scopes?: string[];
  actor?: string;
  userId?: string;
  source?: string;
  sessionId?: string;
}

/**
 * Item de `GET /approvals`. O namespace mistura formatos históricos:
 * - control plane / tool gateway: `summary`, `risk`, `capabilityId`, `requestContext`;
 * - controle remoto: `agent_role`, `action_type`, `target`, `risk_level`, `reason`;
 * - legado: `impact_summary`, `operation`, `affected_resources`, `proposed_diff`.
 * A UI lê com fallback, sem depender de um formato único.
 */
export interface ApprovalRequestItem {
  id: string;
  status: string;
  // Control plane / tool gateway
  title?: string;
  summary?: string;
  risk?: string;
  capabilityId?: string;
  requestContext?: ApprovalRequestContext;
  input?: Record<string, unknown>;
  createdAt?: string;
  expiresAt?: string;
  dryRunPreviewPt?: string;
  // Controle remoto / legado
  task_id?: string;
  agent_role?: string;
  operation?: string;
  action_type?: string;
  impact_summary?: string;
  affected_resources?: string[];
  proposed_diff?: string;
  reversible?: boolean;
  requested_at?: string;
  reason?: string;
  risk_level?: string;
  target?: string;
  created_at?: string;
  actor?: string;
  source?: string;
}

export interface ApprovalPage {
  total: number;
  limit: number;
  offset: number;
  approvals: ApprovalRequestItem[];
}

/** A rota responde array puro (sem query) ou página paginada (`?limit&offset`). */
export async function fetchApprovals(): Promise<ApprovalRequestItem[]> {
  const data = await apiJson<ApprovalRequestItem[] | ApprovalPage>('/approvals');
  return Array.isArray(data) ? data : (data.approvals ?? []);
}

/**
 * Decide um pedido pendente. A rota (`systemRouter.ts`) exige admin e valida
 * `ApprovalDecideSchema`, que é estrito e aceita apenas `action`; um campo
 * `reason` extra responderia 422.
 */
export function decideApproval(
  requestId: string,
  action: 'approve' | 'reject'
): Promise<{ status: string; id?: string }> {
  return apiJson<{ status: string; id?: string }>(
    `/approvals/${encodeURIComponent(requestId)}/decide`,
    { method: 'POST', body: JSON.stringify({ action }) }
  );
}

/**
 * Decide uma aprovação do control plane: além do status, essa rota reexecuta a
 * capability aprovada com o contexto original do solicitante.
 */
export function decideControlPlaneApproval(
  requestId: string,
  action: 'approve' | 'reject'
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return apiJson<{ ok: boolean; result?: unknown; error?: string }>(
    `/control-plane/approvals/${encodeURIComponent(requestId)}/decide`,
    { method: 'POST', body: JSON.stringify({ action }) }
  );
}

/**
 * Executa uma ação de sistema já aprovada: o backend consome a aprovação
 * (uso único), audita e roda o comando allowlistado.
 */
export function executeApprovedSystemAction(
  action: string,
  approvalId: string
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>('/remote/system-action', {
    method: 'POST',
    body: JSON.stringify({ action, approval_id: approvalId }),
  });
}

const filled = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Resumo legível do pedido, cobrindo os formatos históricos. */
export function approvalSummary(item: ApprovalRequestItem): string {
  return (
    [item.impact_summary, item.summary, item.title, item.reason, item.dryRunPreviewPt].find(
      filled
    ) ?? 'Operação aguardando autorização'
  );
}

/** Agente/autor que originou o pedido. */
export function approvalAgent(item: ApprovalRequestItem): string {
  return [item.agent_role, item.requestContext?.role, item.actor, item.source].find(filled) ?? '';
}

/** Ação/capability solicitada. */
export function approvalOperation(item: ApprovalRequestItem): string {
  return [item.operation, item.capabilityId, item.action_type].find(filled) ?? '';
}

/** Chaves de `input` que identificam recursos (evita despejar conteúdo/prompt). */
const RESOURCE_KEYS = new Set([
  'path',
  'paths',
  'file',
  'files',
  'target',
  'targets',
  'module_id',
  'project_id',
  'url',
  'resource',
  'resources',
  'repository',
]);

/** Recursos afetados: lista legada, alvo remoto ou caminhos do input. */
export function approvalResources(item: ApprovalRequestItem): string[] {
  if (Array.isArray(item.affected_resources)) {
    return item.affected_resources.filter(filled);
  }
  const resources = new Set<string>();
  if (filled(item.target)) resources.add(item.target);
  for (const [key, value] of Object.entries(item.input ?? {})) {
    if (!RESOURCE_KEYS.has(key)) continue;
    if (filled(value)) {
      resources.add(value);
    } else if (Array.isArray(value)) {
      for (const entry of value) if (filled(entry)) resources.add(entry);
    }
  }
  return Array.from(resources);
}

/** Irreversível quando o registro diz isso ou o risco é destrutivo/crítico. */
export function approvalIsIrreversible(item: ApprovalRequestItem): boolean {
  if (typeof item.reversible === 'boolean') return !item.reversible;
  const risk = (item.risk || item.risk_level || '').toLowerCase();
  return risk === 'destructive' || risk === 'critical';
}
