/** Contratos de armazenamento do cérebro, backups e portabilidade (.calmon-pack). */
import { apiJson } from './api';

export interface BrainInfoResponse {
  mode?: string;
  database_engine?: string;
  storage_path?: string;
  db_size_bytes?: number;
  journal_mode?: string;
  backups_count?: number;
  schema_version?: string;
  active_workspace_slug?: string;
  active_workspace_name?: string;
}

export interface BrainSchemaResponse {
  mode: string;
  schema_version: string;
  storage_path: string;
  journal_mode: string;
  db_size_bytes: number;
  tables: Array<{ table: string; rows: number }>;
}

export interface BrainBackupItem {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
}

export interface BrainBackupResponse {
  backup: BrainBackupItem;
  backups: BrainBackupItem[];
  message: string;
}

export const fetchBrainInfo = (): Promise<BrainInfoResponse> =>
  apiJson<BrainInfoResponse>('/brain/info');

export const fetchBrainSchema = (): Promise<BrainSchemaResponse> =>
  apiJson<BrainSchemaResponse>('/brain/schema');

export const createBrainBackup = (): Promise<BrainBackupResponse> =>
  apiJson<BrainBackupResponse>('/brain/backup', { method: 'POST' });

export const createSystemBackup = (): Promise<{ status: string; filename?: string }> =>
  apiJson<{ status: string; filename?: string }>('/system/backup', { method: 'POST' });

export const exportBrainPack = (): Promise<Record<string, unknown>> =>
  apiJson<Record<string, unknown>>('/brain/export', { method: 'POST' });

export const importBrainPack = (
  pack: unknown
): Promise<{
  imported: { agents: number; skills: number; workflows: number; knowledge: number };
  message: string;
}> =>
  apiJson('/brain/import', {
    method: 'POST',
    body: JSON.stringify(pack),
  });

/** Bytes legíveis; valor ausente ou inválido vira "indisponível", nunca zero inventado. */
export function formatBytes(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'indisponível';
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}
