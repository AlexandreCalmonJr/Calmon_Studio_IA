/**
 * Contrato do Backend Studio (`/backend-studio`, `/mock-server`):
 *
 * - bancos SQLite reais no diretório de dados do cérebro, com inspeção e
 *   consultas somente leitura (`SELECT`/`WITH`/`EXPLAIN`);
 * - servidor simulado de endpoints, com CRUD persistido;
 * - contrato de rotas documentado em OpenAPI;
 * - runtime de saúde do servidor (`/system/*`).
 */
import { apiJson } from './api';

export interface MockEndpoint {
  id: string;
  name: string;
  method: string;
  path: string;
  status_code: number;
  latency_ms: number;
  response_body: unknown;
  enabled: boolean;
  created_at: string;
}

export interface MockEndpointInput {
  name: string;
  method: string;
  path: string;
  status_code?: number;
  latency_ms?: number;
  response_body?: unknown;
  enabled?: boolean;
}

export interface DatabaseFile {
  name: string;
  relative_path: string;
  absolute_path: string;
  size_kb: number;
}

export interface TableSchema {
  name: string;
  sql: string;
  columns: string[];
}

export interface SqlInspectResult {
  db_path: string;
  journal_mode: string;
  tables_count: number;
  tables: string[];
  table_schemas: TableSchema[];
}

export interface SqlQueryResult {
  success: boolean;
  is_select: boolean;
  duration_ms: number;
  row_count?: number;
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
  error?: string;
}

export interface SqlAuditSuggestion {
  recommendation: string;
  example_sql: string;
}

export interface SqlAuditResult {
  status: string;
  is_table_scan: boolean;
  score: number;
  verdict: string;
  plan?: string[];
  suggestions: SqlAuditSuggestion[];
}

export interface BackendRouteContract {
  method: string;
  path: string;
  tag: string;
  summary: string;
}

export const fetchMockEndpoints = (): Promise<MockEndpoint[]> =>
  apiJson<MockEndpoint[]>('/mock-server/endpoints');

export const createMockEndpoint = (input: MockEndpointInput): Promise<MockEndpoint> =>
  apiJson<MockEndpoint>('/mock-server/endpoints', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const deleteMockEndpoint = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/mock-server/endpoints/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const fetchBackendDatabases = (projectId = 'workspace'): Promise<DatabaseFile[]> =>
  apiJson<DatabaseFile[]>(`/backend-studio/databases/${encodeURIComponent(projectId)}`);

export const inspectBackendDatabase = (dbPath: string): Promise<SqlInspectResult> =>
  apiJson<SqlInspectResult>('/backend-studio/sql/inspect', {
    method: 'POST',
    body: JSON.stringify({ db_path: dbPath }),
  });

export const runBackendSql = (dbPath: string, query: string): Promise<SqlQueryResult> =>
  apiJson<SqlQueryResult>('/backend-studio/sql/query', {
    method: 'POST',
    body: JSON.stringify({ db_path: dbPath, query }),
  });

export const auditBackendSql = (dbPath: string, query: string): Promise<SqlAuditResult> =>
  apiJson<SqlAuditResult>('/backend-studio/sql/audit', {
    method: 'POST',
    body: JSON.stringify({ db_path: dbPath, query }),
  });

export const fetchBackendRoutes = (): Promise<{ routes: BackendRouteContract[] }> =>
  apiJson<{ routes: BackendRouteContract[] }>('/backend-studio/routes');

export interface DraftDatabase {
  id: string;
  name: string;
  relative_path: string;
  absolute_path: string;
  applied_sql: string;
  tables: string[];
}

/** Aplica DDL numa cópia descartável do banco (nunca no cérebro real). */
export const applySqlDraft = (
  dbPath: string,
  ddl: string,
  name?: string
): Promise<{ draft: DraftDatabase }> =>
  apiJson<{ draft: DraftDatabase }>('/backend-studio/sql/apply-draft', {
    method: 'POST',
    body: JSON.stringify({ db_path: dbPath, ddl, name }),
  });

/** Célula do resultado SQL em texto curto e seguro para a tabela. */
export function formatSqlCell(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
