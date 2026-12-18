/** Contratos da central de aprovações (human-in-the-loop). */
import { apiJson } from './api';

export interface ApprovalRequestItem {
  id: string;
  task_id?: string;
  agent_role: string;
  operation: string;
  impact_summary: string;
  affected_resources?: string[];
  proposed_diff?: string;
  reversible?: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  requested_at?: string;
}

export interface ApprovalPage {
  total: number;
  limit: number;
  offset: number;
  approvals: ApprovalRequestItem[];
}

/** A rota responde array puro ou página paginada conforme a query. */
export async function fetchApprovals(): Promise<ApprovalRequestItem[]> {
  const data = await apiJson<ApprovalRequestItem[] | ApprovalPage>('/approvals');
  return Array.isArray(data) ? data : (data.approvals ?? []);
}

export function decideApproval(
  requestId: string,
  action: 'approve' | 'reject',
  reason?: string
): Promise<{ status: string; id?: string }> {
  return apiJson<{ status: string; id?: string }>(
    `/approvals/${encodeURIComponent(requestId)}/decide`,
    {
      method: 'POST',
      body: JSON.stringify({ action, reason }),
    }
  );
}
