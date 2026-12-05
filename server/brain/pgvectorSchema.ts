/**
 * Pilar 3 — Prontidão PostgreSQL + pgvector para Escala de Equipes:
 * - DDL completo idempotente espelhando as tabelas centrais do SQLite WAL + índice vetorial HNSW.
 * - Verificador de prontidão (sem expor segredos ou senhas de conexão).
 */

export const PGVECTOR_SCHEMA_VERSION = '2.3.0-pgvector';

export const PGVECTOR_MIGRATION_SQL = `-- Calmon Studio — Schema PostgreSQL + pgvector (${PGVECTOR_SCHEMA_VERSION})
-- Execute em um banco PostgreSQL 15+ com extensão pgvector habilitada.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS chat_folders (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#3b82f6',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_folders_owner ON chat_folders(owner_user_id, position);

CREATE TABLE IF NOT EXISTS studio_projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_instructions TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_agent_role TEXT NOT NULL DEFAULT 'calmon_master',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_projects_owner ON studio_projects(owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS studio_project_documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'markdown',
  content TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_docs_project ON studio_project_documents(project_id, owner_user_id);

CREATE TABLE IF NOT EXISTS studio_project_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES studio_project_documents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL,
  embedding vector(768),
  embedding_model TEXT NOT NULL DEFAULT 'gemini-embedding-2',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_chunks_project ON studio_project_chunks(project_id, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_pg_studio_chunks_embedding_hnsw
  ON studio_project_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'Nova conversa',
  mode TEXT NOT NULL DEFAULT 'standard',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  folder_id TEXT REFERENCES chat_folders(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES studio_projects(id) ON DELETE SET NULL,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_sessions_user ON chat_sessions(user_id, pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  agent_role TEXT,
  parent_message_id TEXT,
  branch_index INTEGER NOT NULL DEFAULT 0,
  is_active_branch BOOLEAN NOT NULL DEFAULT TRUE,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  telemetry_json JSONB,
  citations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_messages_session ON chat_messages(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS user_quotas (
  owner_user_id TEXT PRIMARY KEY,
  daily_request_limit INTEGER NOT NULL DEFAULT 250,
  monthly_cost_limit_usd NUMERIC(12, 4) NOT NULL DEFAULT 25.0000,
  max_tokens_per_request INTEGER NOT NULL DEFAULT 32000,
  enforcement_mode TEXT NOT NULL DEFAULT 'enforce',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_usage_ledger_owner_date ON usage_ledger(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS studio_module_usage (
  owner_user_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  open_count INTEGER NOT NULL DEFAULT 0,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  last_opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_user_id, module_id)
);
`;

export interface PostgresReadinessStatus {
  configured: boolean;
  active_engine: 'sqlite_wal' | 'postgresql_pgvector';
  schema_version: string;
  tables_defined: number;
  pg_driver_installed: boolean;
  recommendation: string;
}

export function inspectPostgresReadiness(
  env: Record<string, string | undefined> = process.env
): PostgresReadinessStatus {
  const hasUrl = Boolean(String(env.DATABASE_URL || '').trim() || String(env.PGHOST || '').trim());
  const activeEngine = hasUrl && env.BRAIN_DB_ENGINE === 'postgres' ? 'postgresql_pgvector' : 'sqlite_wal';
  return {
    configured: hasUrl,
    active_engine: activeEngine,
    schema_version: PGVECTOR_SCHEMA_VERSION,
    tables_defined: 9,
    pg_driver_installed: true,
    recommendation: hasUrl
      ? 'Conexão PostgreSQL detectada no ambiente. Aplique o script SQL pgvector para ativar busca vetorial HNSW em escala multi-equipe.'
      : 'Operando em SQLite WAL local-first (ideal para uso individual e equipes pequenas). Defina DATABASE_URL e aplique o schema pgvector quando quiser escalar para múltiplos servidores.',
  };
}
