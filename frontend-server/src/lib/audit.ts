/** Contrato dos logs de auditoria (`GET /audit/logs`) e exportação CSV. */
import { apiJson } from './api';

export interface AuditLogEntry {
  id?: string;
  timestamp?: string;
  actor?: string;
  operation?: string;
  status?: string;
  severity?: string;
  details?: string;
}

export interface AuditLogsResponse {
  total: number;
  limit: number;
  offset: number;
  logs: AuditLogEntry[];
}

export const fetchAuditLogs = (
  options: { limit?: number; offset?: number } = {}
): Promise<AuditLogsResponse> => {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? 50));
  params.set('offset', String(options.offset ?? 0));
  return apiJson<AuditLogsResponse>(`/audit/logs?${params.toString()}`);
};

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV com cabeçalho fixo, pronto para planilha. */
export function auditLogsToCsv(entries: AuditLogEntry[]): string {
  const header = ['timestamp', 'actor', 'operation', 'status', 'severity', 'details'];
  const rows = entries.map((entry) =>
    [
      entry.timestamp,
      entry.actor,
      entry.operation,
      entry.status,
      entry.severity,
      entry.details,
    ].map(csvCell)
  );
  return [header.join(','), ...rows.map((row) => row.join(','))].join('\n');
}

/** Timestamp curto pt-BR; inválido volta como veio. */
export function formatAuditDate(value?: string): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
