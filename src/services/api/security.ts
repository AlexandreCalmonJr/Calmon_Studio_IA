import { ApprovalRequestItem } from '../../types';
import { API_BASE } from './client';
import { apiFetch } from '../chat/sessionTransport';

export async function fetchApprovals(signal?: AbortSignal): Promise<ApprovalRequestItem[]> {
  const res = await apiFetch(`${API_BASE}/approvals`, { signal });
  if (!res.ok) throw new Error('Falha ao listar aprovações');
  return res.json();
}

export async function decideApproval(
  requestId: string,
  action: 'approve' | 'reject',
  reason?: string
): Promise<{ status: string }> {
  const res = await apiFetch(`${API_BASE}/approvals/${requestId}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, reason }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro na aprovação' }));
    throw new Error(err.detail || 'Operação negada pelo servidor');
  }
  return res.json();
}

export async function triggerKillSwitch(target: 'global' | 'task', taskId?: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/system/kill-switch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, task_id: taskId, reason: 'Acionado pelo painel web' }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Falha ao acionar o mecanismo de contenção" }));
    throw new Error(err.detail || "Operação de contenção negada");
  }
  return res.json();
}

export async function fetchAuditLogs(limit: number = 50, offset: number = 0, severity?: string): Promise<any> {
  let url = `${API_BASE}/audit/logs?limit=${limit}&offset=${offset}`;
  if (severity) url += `&severity=${severity}`;
  const res = await apiFetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Falha ao carregar trilha de auditoria" }));
    throw new Error(err.detail || "Falha ao carregar trilha de auditoria");
  }
  return res.json();
}

export async function fetchCyberShieldStatus(): Promise<any> {
  const res = await apiFetch(`${API_BASE}/security/cyber-shield-status`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Falha ao consultar estado de segurança' }));
    throw new Error(err.detail || 'Falha ao consultar estado de segurança');
  }
  return res.json();
}

export async function toggleNetworkIsolation(isolated: boolean, reason?: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/security/network-isolation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isolated, reason: reason || 'Comando do operador' }),
  });
  if (!res.ok) throw new Error('Falha ao alterar isolamento de rede');
  return res.json();
}

export async function scanProjectCVEs(projectId: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/security/scan-cves/${encodeURIComponent(projectId)}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro ao escanear CVEs' }));
    throw new Error(err.detail || 'Falha no escaneamento de dependências');
  }
  return res.json();
}

export async function runRedTeamAudit(projectId: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/security/red-team/${encodeURIComponent(projectId)}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro no Red Team' }));
    throw new Error(err.detail || 'Falha na auditoria de segurança');
  }
  return res.json();
}

export async function fetchSecurityPolicyTemplates(): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/security/policy-templates`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Falha ao carregar templates de segurança" }));
    throw new Error(err.detail || "Falha ao carregar templates de segurança");
  }
  return res.json();
}

export async function applySecurityPolicy(projectId: string, templateId: string, approvalId?: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/security/apply-policy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project_id: projectId, template_id: templateId, approval_id: approvalId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro ao aplicar política' }));
    throw new Error(err.detail || 'Falha ao aplicar política');
  }
  return res.json();
}
