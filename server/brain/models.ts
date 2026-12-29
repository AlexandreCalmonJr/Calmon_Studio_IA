/**
 * Fase 8+ — Modelos de Dados e DDL SQLite WAL + FTS5 + Vetores do Servidor "Cérebro".
 *
 * Unifica o contrato das 19 tabelas do Cérebro Poliglota (Node.js v22 + Python 3.11 + Go Docker/VPS):
 *   - 12 tabelas núcleo de plataforma (identidade, multi-brain, dispositivos, agentes, skills, chats, docs, fluxos, auditoria)
 *   - 7 tabelas/índices híbridos inspirados em OpenBot/OpenClaw, Hermes Agent e GrokBot:
 *     perfis isolados (agent_workspaces), memória Hermes (memory_entries), chunks + FTS5 BM25,
 *     embeddings vetoriais locais, arquivos Markdown sincronizados (SOUL/MEMORY/USER.md),
 *     filas seriais por sessão (session_lane_jobs) e Gateway MCP nativo (mcp_servers / mcp_tool_logs).
 */

import type { BrainMode } from '../../frontend-antigo/services/brain/brainArchitectureEngine.ts';

export interface BrainIdentityModel {
  id: string;
  name: string;
  mode: BrainMode;
  schema_version: string;
  database_engine: string;
  assistant_name: string;
  mdns_service: string;
  created_at: string;
  updated_at: string;
}

export interface BrainProfileModel {
  id: string;
  name: string;
  base_url: string;
  mode: BrainMode;
  database_engine: string;
  description: string;
  is_default: number;
  is_local_current: number;
  is_active: number;
  status: 'online' | 'offline' | 'checking';
  latency_ms: number | null;
  last_checked_at: string | null;
  capabilities_json: string;
  version: string;
  created_at: string;
  updated_at: string;
}

export interface PairedDeviceModel {
  id: string;
  name: string;
  platform: 'android' | 'desktop' | 'web';
  model: string;
  os_version: string;
  status: 'online' | 'offline';
  token_hint: string;
  paired_at: string;
  last_seen: string;
  revoked_at: string | null;
}

export interface AgentModel {
  role: string;
  name: string;
  handle: string;
  description: string;
  system_prompt: string;
  preferred_model: string;
  autonomy_level: string;
  is_custom: number;
  installed_skills_json: string;
  version: number;
  updated_at: string;
}

export interface SkillModel {
  id: string;
  name: string;
  origin: string;
  domain: string;
  description: string;
  instructions: string;
  is_approved: number;
  updated_at: string;
}

export interface WorkflowModel {
  id: string;
  title: string;
  description: string;
  schedule_cron: string | null;
  schedule_enabled: number;
  nodes_json: string;
  edges_json: string;
  updated_at: string;
}

export interface KnowledgeDocumentModel {
  name: string;
  category: string;
  file_type: string;
  content: string;
  chunks: number;
  size_bytes: number;
  indexed_at: string;
}

export interface AuditLogModel {
  id: string;
  action: string;
  actor: string;
  resource: string;
  detail: string;
  created_at: string;
}

export interface BrainBackupRecord {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
}

export interface SqliteTableStats {
  table: string;
  rows: number;
}

// ==================== NOVOS MODELOS POLIGLOTAS (OpenClaw / Hermes / GrokBot) ====================

export type MemoryFilename = 'SOUL.md' | 'MEMORY.md' | 'USER.md';
export type MemoryScope = 'memory' | 'user';
export type McpTransport = 'stdio' | 'http';

export interface AgentWorkspaceModel {
  slug: string;
  /** Dono do perfil; linhas legadas sem dono pertencem ao admin local. */
  owner_user_id?: string;
  name: string;
  description: string;
  storage_subdir: string;
  db_filename: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface MemoryEntryModel {
  id: string;
  workspace_slug: string;
  scope: MemoryScope;
  title: string;
  content: string;
  source: string;
  tags: string[];
  confidence: number;
  created_at: string;
  updated_at: string;
}

export interface MarkdownMemoryFileModel {
  workspace_slug: string;
  filename: MemoryFilename;
  content: string;
  content_hash: string;
  size_bytes: number;
  synced_at: string;
}

export interface HybridSearchHit {
  chunk_id: string;
  workspace_slug: string;
  source_type: 'markdown' | 'memory_entry' | 'knowledge';
  source_ref: string;
  heading: string;
  snippet: string;
  bm25_score: number;
  vector_score: number;
  rrf_score: number;
}

export interface SessionLaneJobModel {
  id: string;
  session_id: string;
  workspace_slug: string;
  job_type: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  duration_ms: number;
  summary: string;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  requires_approval: boolean;
  input_hint: string;
}

export interface McpServerModel {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  description: string;
  is_approved: boolean;
  is_builtin: boolean;
  status: 'online' | 'standby' | 'error';
  tools: McpToolDescriptor[];
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface McpToolLogModel {
  id: string;
  server_id: string;
  server_name: string;
  tool_name: string;
  arguments_json: string;
  status: 'success' | 'blocked' | 'error';
  output_summary: string;
  duration_ms: number;
  actor: string;
  created_at: string;
}

// ==================== EXECUÇÃO DURÁVEL, SANDBOX, AGENDADOR & CANAIS 24/7 (FASE 2–4) ====================

export type AgentRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'interrupted';
export type AgentStepKind = 'plan' | 'memory' | 'skill' | 'mcp' | 'sandbox' | 'model' | 'artifact' | 'response';
export type AgentStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
export type ChannelProvider = 'telegram' | 'discord' | 'slack' | 'whatsapp';

export interface AgentRunModel {
  id: string;
  session_id: string;
  user_id: string;
  agent_role: string;
  agent_name: string;
  prompt: string;
  status: AgentRunStatus;
  model_used: string;
  execution_mode: string;
  current_step_index: number;
  total_steps: number;
  final_summary: string;
  checkpoint_json: string;
  error_message: string | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface AgentRunStepModel {
  id: string;
  run_id: string;
  step_index: number;
  kind: AgentStepKind;
  title: string;
  status: AgentStepStatus;
  duration_ms: number;
  input_summary: string;
  output_summary: string;
  checkpoint_payload_json: string;
  started_at: string;
  finished_at: string | null;
}

export interface RunArtifactModel {
  id: string;
  run_id: string;
  session_id: string;
  user_id: string;
  title: string;
  kind: string;
  mime_type: string;
  storage_driver: string;
  storage_key: string;
  size_bytes: number;
  sha256: string;
  preview_text: string;
  created_at: string;
}

export interface SandboxSessionModel {
  id: string;
  user_id: string;
  run_id: string | null;
  driver: string;
  command: string;
  cwd: string;
  status: 'completed' | 'failed' | 'timeout' | 'blocked';
  exit_code: number | null;
  stdout_excerpt: string;
  stderr_excerpt: string;
  duration_ms: number;
  created_at: string;
}

export interface ScheduledJobModel {
  id: string;
  user_id: string;
  name: string;
  cron_expr: string;
  target_type: 'agent_prompt' | 'workflow' | 'mcp_tool';
  target_ref: string;
  payload_json: string;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelBindingModel {
  id: string;
  user_id: string;
  provider: ChannelProvider;
  label: string;
  external_chat_id: string;
  agent_role: string;
  workspace_slug: string;
  webhook_secret_hint: string;
  enabled: boolean;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
}

export const BRAIN_SCHEMA_VERSION = '2.3.0';

/**
 * Versão numérica do schema para controle via PRAGMA user_version.
 * Incrementar sempre que uma nova migration for adicionada à lista SCHEMA_MIGRATIONS.
 */
export const SCHEMA_USER_VERSION = 5;

/**
 * Lista ordenada de migrations (v0→v1, v1→v2, etc.).
 * Cada migration tem um índice que representa o user_version APÓS sua aplicação.
 * Para adicionar uma nova: incrementar SCHEMA_USER_VERSION e adicionar ao array.
 */
export const SCHEMA_MIGRATIONS: Array<{ version: number; description: string; sql: string }> = [
  {
    version: 1,
    description: 'Schema inicial (tabelas núcleo criadas via SQLITE_SCHEMA_DDL)',
    sql: '', // Aplicado pelo SQLITE_SCHEMA_DDL no construtor
  },
  {
    version: 2,
    description: 'Adiciona tabelas auth_users e auth_sessions para persistência de contas e sessões no SQLite',
    sql: `
CREATE TABLE IF NOT EXISTS auth_users (
  username TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'developer',
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id TEXT PRIMARY KEY,
  username TEXT NOT NULL REFERENCES auth_users(username) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'developer',
  kind TEXT NOT NULL DEFAULT 'human',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_username ON auth_sessions(username);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
`,
  },
  {
    version: 3,
    description: 'Adiciona execução durável (agent_runs, agent_run_steps, run_artifacts), sandbox_sessions, scheduled_jobs, channel_bindings e índices compostos',
    sql: `
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT 'admin',
  agent_role TEXT NOT NULL DEFAULT 'calmon_master',
  agent_name TEXT NOT NULL DEFAULT 'calmon',
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  model_used TEXT NOT NULL DEFAULT '',
  execution_mode TEXT NOT NULL DEFAULT 'hybrid',
  current_step_index INTEGER NOT NULL DEFAULT 0,
  total_steps INTEGER NOT NULL DEFAULT 0,
  final_summary TEXT NOT NULL DEFAULT '',
  checkpoint_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  input_summary TEXT NOT NULL DEFAULT '',
  output_summary TEXT NOT NULL DEFAULT '',
  checkpoint_payload_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS run_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT 'admin',
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'markdown',
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  storage_driver TEXT NOT NULL DEFAULT 'local',
  storage_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  preview_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sandbox_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'admin',
  run_id TEXT,
  driver TEXT NOT NULL DEFAULT 'local_confined',
  command TEXT NOT NULL,
  cwd TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  exit_code INTEGER,
  stdout_excerpt TEXT NOT NULL DEFAULT '',
  stderr_excerpt TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'admin',
  name TEXT NOT NULL,
  cron_expr TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT 'agent_prompt',
  target_ref TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_bindings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'admin',
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  external_chat_id TEXT NOT NULL,
  agent_role TEXT NOT NULL DEFAULT 'calmon_master',
  workspace_slug TEXT NOT NULL DEFAULT 'default',
  webhook_secret_hint TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_message_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated ON chat_sessions(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_session_created ON agent_runs(session_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_user_updated ON agent_runs(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_run_steps_run_idx ON agent_run_steps(run_id, step_index ASC);
CREATE INDEX IF NOT EXISTS idx_run_artifacts_run ON run_artifacts(run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sandbox_sessions_user ON sandbox_sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_enabled ON scheduled_jobs(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_channel_bindings_provider ON channel_bindings(provider, external_chat_id);
`,
  },
  {
    version: 4,
    description: 'Adiciona chat_folders, studio_projects, studio_project_documents, prompt_templates, prompt_versions e artifact_versions',
    sql: `
CREATE TABLE IF NOT EXISTS chat_folders (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#3b82f6',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_instructions TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_agent_role TEXT NOT NULL DEFAULT 'calmon_master',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_project_documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'markdown',
  content TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_templates (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Geral',
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  variables_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  content TEXT NOT NULL,
  variables_json TEXT NOT NULL DEFAULT '[]',
  change_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifact_versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  version_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'code',
  language TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  edit_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_folders_owner ON chat_folders(owner_user_id, position ASC);
CREATE INDEX IF NOT EXISTS idx_studio_projects_owner ON studio_projects(owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_studio_project_docs_project ON studio_project_documents(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prompt_templates_owner ON prompt_templates(owner_user_id, usage_count DESC);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_prompt ON prompt_versions(prompt_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_artifact_versions_lookup ON artifact_versions(artifact_id, owner_user_id, version_number DESC);
`,
  },
  {
    version: 5,
    description: 'Pilares 1–4: Chunks vetoriais para RAG de Projetos, cotas/ledger por usuário e preferências de foco do Hub de Estúdios',
    sql: `
CREATE TABLE IF NOT EXISTS studio_project_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES studio_project_documents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL,
  embedding_json TEXT NOT NULL DEFAULT '[]',
  embedding_model TEXT NOT NULL DEFAULT 'local-hybrid-256',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_quotas (
  owner_user_id TEXT PRIMARY KEY,
  daily_request_limit INTEGER NOT NULL DEFAULT 250,
  monthly_cost_limit_usd REAL NOT NULL DEFAULT 25.0,
  max_tokens_per_request INTEGER NOT NULL DEFAULT 32000,
  enforcement_mode TEXT NOT NULL DEFAULT 'enforce',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_module_usage (
  owner_user_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  open_count INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  last_opened_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, module_id)
);

CREATE INDEX IF NOT EXISTS idx_studio_project_chunks_project ON studio_project_chunks(project_id, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_studio_project_chunks_doc ON studio_project_chunks(doc_id);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_owner_created ON usage_ledger(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_studio_module_usage_owner ON studio_module_usage(owner_user_id, is_favorite DESC, open_count DESC);
`,
  },
];

export const ALLOWED_MEMORY_FILENAMES: readonly MemoryFilename[] = [
  'SOUL.md',
  'MEMORY.md',
  'USER.md',
] as const;

export const WORKSPACE_SQLITE_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 268435456;
PRAGMA journal_size_limit = 67108864;
PRAGMA wal_autocheckpoint = 1000;

CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('memory', 'user')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  tags_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.9,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS markdown_memory_files (
  workspace_slug TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (workspace_slug, filename)
);

CREATE TABLE IF NOT EXISTS memory_chunks (
  chunk_id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  workspace_slug UNINDEXED,
  source_ref,
  heading,
  content,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS memory_embeddings (
  chunk_id TEXT PRIMARY KEY REFERENCES memory_chunks(chunk_id) ON DELETE CASCADE,
  model TEXT NOT NULL DEFAULT 'local-hash-128',
  dimensions INTEGER NOT NULL DEFAULT 128,
  vector_blob BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_entries_scope ON memory_entries(workspace_slug, scope, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_chunks_source ON memory_chunks(workspace_slug, source_type, source_ref);
`;

/**
 * PRAGMAs de conexão do banco principal, aplicados a cada abertura.
 * Separados do DDL para que a migração inicial não tente mudar `journal_mode`
 * dentro de uma transação (SQLite recusa).
 */
export const BRAIN_SQLITE_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 268435456;
PRAGMA journal_size_limit = 67108864;
PRAGMA wal_autocheckpoint = 1000;
`;

/**
 * DDL congelado do schema inicial (migração v1 da cadeia única).
 *
 * NÃO EDITAR: a cadeia é imutável e cada migração é verificada por checksum.
 * Qualquer mudança de schema deve ser uma nova migração em
 * `server/brain/migrations/registry.ts`.
 */
export const SQLITE_SCHEMA_TABLES_DDL = `
CREATE TABLE IF NOT EXISTS brain_identity (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'local_sqlite',
  schema_version TEXT NOT NULL DEFAULT '2.3.0',
  database_engine TEXT NOT NULL DEFAULT 'SQLite WAL + FTS5 + Vetores',
  assistant_name TEXT NOT NULL DEFAULT 'calmon',
  mdns_service TEXT NOT NULL DEFAULT '_calmon-brain._tcp.local',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS brain_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'local_sqlite',
  database_engine TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  is_local_current INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'offline',
  latency_ms INTEGER,
  last_checked_at TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  version TEXT NOT NULL DEFAULT '3.9.0',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paired_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  model TEXT NOT NULL DEFAULT 'Android',
  os_version TEXT NOT NULL DEFAULT 'Android 15',
  status TEXT NOT NULL DEFAULT 'online',
  token_hint TEXT NOT NULL,
  paired_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS agents (
  role TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  preferred_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  autonomy_level TEXT NOT NULL DEFAULT 'confirm',
  is_custom INTEGER NOT NULL DEFAULT 0,
  installed_skills_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'system',
  domain TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  slug TEXT,
  version TEXT NOT NULL DEFAULT '1.0.0',
  when_to_use TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  body_markdown TEXT NOT NULL DEFAULT '',
  content_hash TEXT,
  blueprint_version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agent_skills (
  agent_role TEXT NOT NULL REFERENCES agents(role) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (agent_role, skill_id)
);

CREATE TABLE IF NOT EXISTS agent_references (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  skill_slug TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  when_to_load TEXT NOT NULL DEFAULT '',
  content_markdown TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'blueprint',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_user_id, agent_role, path)
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'admin',
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'standard',
  pinned INTEGER NOT NULL DEFAULT 0,
  folder_id TEXT,
  project_id TEXT,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  agent_role TEXT,
  parent_message_id TEXT,
  branch_index INTEGER NOT NULL DEFAULT 0,
  is_active_branch INTEGER NOT NULL DEFAULT 1,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  telemetry_json TEXT,
  citations_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts USING fts5(
  session_id UNINDEXED,
  content,
  content='chat_messages',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS chat_messages_ai AFTER INSERT ON chat_messages BEGIN
  INSERT INTO chat_messages_fts(rowid, session_id, content) VALUES (new.rowid, new.session_id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS chat_messages_ad AFTER DELETE ON chat_messages BEGIN
  INSERT INTO chat_messages_fts(chat_messages_fts, rowid, session_id, content) VALUES ('delete', old.rowid, old.session_id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS chat_messages_au AFTER UPDATE ON chat_messages BEGIN
  INSERT INTO chat_messages_fts(chat_messages_fts, rowid, session_id, content) VALUES ('delete', old.rowid, old.session_id, old.content);
  INSERT INTO chat_messages_fts(rowid, session_id, content) VALUES (new.rowid, new.session_id, new.content);
END;

CREATE TABLE IF NOT EXISTS knowledge_documents (
  name TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'geral',
  file_type TEXT NOT NULL DEFAULT 'md',
  content TEXT NOT NULL,
  chunks INTEGER NOT NULL DEFAULT 1,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  schedule_cron TEXT,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  nodes_json TEXT NOT NULL DEFAULT '[]',
  edges_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'completed',
  output_summary TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  resource TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_workspaces (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  storage_subdir TEXT NOT NULL,
  db_filename TEXT NOT NULL DEFAULT 'state.db',
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_lane_jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_slug TEXT NOT NULL DEFAULT 'default',
  job_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL CHECK(transport IN ('stdio', 'http')),
  endpoint TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 0,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'standby',
  tools_json TEXT NOT NULL DEFAULT '[]',
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tool_logs (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  server_name TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  arguments_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'success',
  output_summary TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  actor TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_vault_keys (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  masked_key TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  detected_models_json TEXT NOT NULL DEFAULT '[]',
  enabled_models_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  last_tested_at TEXT,
  last_test_status TEXT,
  last_test_message TEXT,
  last_latency_ms INTEGER,
  last_status_code INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS installed_packs (
  owner_user_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  is_installed INTEGER NOT NULL DEFAULT 1,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, pack_id)
);

CREATE TABLE IF NOT EXISTS agent_cores (
  owner_user_id TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  workspace_slug TEXT NOT NULL,
  orchestration_mode TEXT NOT NULL DEFAULT 'plan_execute_verify',
  max_steps INTEGER NOT NULL DEFAULT 8,
  max_delegation_depth INTEGER NOT NULL DEFAULT 2,
  primary_provider TEXT NOT NULL DEFAULT 'gemini',
  primary_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  fallback_provider TEXT NOT NULL DEFAULT 'openai',
  fallback_model TEXT NOT NULL DEFAULT 'gpt-4.1-mini',
  autonomy_policy TEXT NOT NULL DEFAULT 'auto_safe',
  daily_budget_usd REAL NOT NULL DEFAULT 5.0,
  allowed_mcp_servers_json TEXT NOT NULL DEFAULT '["mcp_local_workspace"]',
  soul_markdown TEXT NOT NULL DEFAULT '',
  memory_markdown TEXT NOT NULL DEFAULT '',
  skill_markdown TEXT NOT NULL DEFAULT '',
  blueprint_id TEXT,
  blueprint_version INTEGER NOT NULL DEFAULT 0,
  package_hash TEXT,
  customized_at TEXT,
  cron_schedule TEXT,
  pack_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, agent_role)
);

CREATE TABLE IF NOT EXISTS custom_packs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'desenvolvimento',
  version TEXT NOT NULL DEFAULT '1.0.0',
  accent_color TEXT NOT NULL DEFAULT '#6366f1',
  definition_json TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_tasks (
  task_id TEXT PRIMARY KEY,
  session_id TEXT,
  user_prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coding_session_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  project_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  tool_name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_conversation_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_role TEXT NOT NULL,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow ON workflow_runs(workflow_id, started_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lane_jobs_created ON session_lane_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_tool_logs_created ON mcp_tool_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_vault_owner ON provider_vault_keys(owner_user_id, provider);
CREATE INDEX IF NOT EXISTS idx_installed_packs_owner ON installed_packs(owner_user_id, is_installed);
CREATE INDEX IF NOT EXISTS idx_agent_cores_owner ON agent_cores(owner_user_id, pack_id);
CREATE INDEX IF NOT EXISTS idx_agent_references_role ON agent_references(owner_user_id, agent_role, path);
CREATE INDEX IF NOT EXISTS idx_agent_references_skill ON agent_references(owner_user_id, agent_role, skill_slug);
CREATE INDEX IF NOT EXISTS idx_custom_packs_updated ON custom_packs(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_tasks_created ON app_tasks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_coding_messages_session ON coding_session_messages(session_id, id ASC);
CREATE INDEX IF NOT EXISTS idx_agent_history_role_session ON agent_conversation_history(agent_role, session_id, id ASC);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated ON chat_sessions(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_docs_category ON knowledge_documents(category, indexed_at DESC);
`;

/**
 * DDL completo (PRAGMAs + schema) mantido para compatibilidade com scripts de
 * contrato/benchmark que criam bancos temporários. O runtime usa
 * `BRAIN_SQLITE_PRAGMAS` + a cadeia versionada de migrações.
 */
export const SQLITE_SCHEMA_DDL = `${BRAIN_SQLITE_PRAGMAS}${SQLITE_SCHEMA_TABLES_DDL}`;

export const CORE_SQLITE_TABLES = [
  'brain_identity',
  'brain_profiles',
  'paired_devices',
  'agents',
  'skills',
  'agent_skills',
  'agent_references',
  'chat_sessions',
  'chat_messages',
  'knowledge_documents',
  'workflows',
  'workflow_runs',
  'audit_logs',
  'agent_workspaces',
  'session_lane_jobs',
  'mcp_servers',
  'mcp_tool_logs',
  'provider_vault_keys',
  'installed_packs',
  'agent_cores',
  'custom_packs',
  'app_state_snapshots',
  'app_tasks',
  'coding_session_messages',
  'agent_conversation_history',
  'auth_users',
  'auth_sessions',
  'agent_runs',
  'agent_run_steps',
  'run_artifacts',
  'sandbox_sessions',
  'scheduled_jobs',
  'channel_bindings',
  'chat_folders',
  'studio_projects',
  'studio_project_documents',
  'prompt_templates',
  'prompt_versions',
  'artifact_versions',
  'studio_project_chunks',
  'user_quotas',
  'usage_ledger',
  'studio_module_usage',
] as const;

export const WORKSPACE_SQLITE_TABLES = [
  'memory_entries',
  'markdown_memory_files',
  'memory_chunks',
  'memory_embeddings',
] as const;
