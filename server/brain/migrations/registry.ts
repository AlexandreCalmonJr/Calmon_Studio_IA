/**
 * Registro único e imutável das migrações do banco do Cérebro.
 *
 * Compatibilidade declarada (fontes antigas, congeladas):
 * - `SQLITE_SCHEMA_TABLES_DDL` (models.ts) é a migração v1.
 * - `SCHEMA_MIGRATIONS` v2–v5 (models.ts) são as migrações v2–v5.
 * - `schema_migrations` v1–v2 legado virou as migrações v6–v7.
 * - Os ALTERs ad-hoc de `sqliteBrainSchema.ts` viraram as migrações v8–v10.
 *
 * NUNCA editar uma migração publicada. Mudou o schema? Adicione a próxima
 * versão no fim da lista; o checksum gravado no ledger protege as anteriores.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SCHEMA_MIGRATIONS, SQLITE_SCHEMA_TABLES_DDL } from '../models.ts';
import { hasColumns, indexExists, tableExists, triggerExists } from './inspect.ts';
import type { MigrationDefinition, RegisteredMigration } from './types.ts';

const CHECKSUM_FORMAT = 'calmon-migrations-v1';

const INITIAL_TABLES = [
  'brain_identity',
  'brain_profiles',
  'paired_devices',
  'agents',
  'skills',
  'agent_skills',
  'agent_references',
  'chat_sessions',
  'chat_messages',
  'chat_messages_fts',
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
] as const;

const INITIAL_INDEXES = [
  'idx_chat_messages_session',
  'idx_workflow_runs_workflow',
  'idx_audit_logs_created',
  'idx_lane_jobs_created',
  'idx_mcp_tool_logs_created',
  'idx_provider_vault_owner',
  'idx_installed_packs_owner',
  'idx_agent_cores_owner',
  'idx_agent_references_role',
  'idx_agent_references_skill',
  'idx_custom_packs_updated',
  'idx_app_tasks_created',
  'idx_coding_messages_session',
  'idx_agent_history_role_session',
  'idx_chat_sessions_user_updated',
  'idx_knowledge_docs_category',
] as const;

const INITIAL_TRIGGERS = ['chat_messages_ai', 'chat_messages_ad', 'chat_messages_au'] as const;

const AUTH_INDEXES = ['idx_auth_sessions_username', 'idx_auth_sessions_expires'] as const;

const RUN_TABLES = [
  'agent_runs',
  'agent_run_steps',
  'run_artifacts',
  'sandbox_sessions',
  'scheduled_jobs',
  'channel_bindings',
] as const;

const RUN_INDEXES = [
  'idx_agent_runs_session_created',
  'idx_agent_runs_user_updated',
  'idx_agent_run_steps_run_idx',
  'idx_run_artifacts_run',
  'idx_sandbox_sessions_user',
  'idx_scheduled_jobs_enabled',
  'idx_channel_bindings_provider',
] as const;

const STUDIO_TABLES = [
  'chat_folders',
  'studio_projects',
  'studio_project_documents',
  'prompt_templates',
  'prompt_versions',
  'artifact_versions',
] as const;

const STUDIO_INDEXES = [
  'idx_chat_folders_owner',
  'idx_studio_projects_owner',
  'idx_studio_project_docs_project',
  'idx_prompt_templates_owner',
  'idx_prompt_versions_prompt',
  'idx_artifact_versions_lookup',
] as const;

const VECTOR_TABLES = ['studio_project_chunks', 'user_quotas', 'usage_ledger', 'studio_module_usage'] as const;

const VECTOR_INDEXES = [
  'idx_studio_project_chunks_project',
  'idx_studio_project_chunks_doc',
  'idx_usage_ledger_owner_created',
  'idx_studio_module_usage_owner',
] as const;

const CHAT_SESSION_COLUMNS = ['pinned', 'folder_id', 'project_id', 'settings_json'] as const;
const CHAT_MESSAGE_COLUMNS = [
  'parent_message_id',
  'branch_index',
  'is_active_branch',
  'attachments_json',
  'telemetry_json',
  'citations_json',
] as const;
const AGENT_CORE_COLUMNS = [
  'skill_markdown',
  'blueprint_id',
  'blueprint_version',
  'package_hash',
  'customized_at',
] as const;
const SKILL_COLUMNS = [
  'slug',
  'version',
  'when_to_use',
  'keywords_json',
  'body_markdown',
  'content_hash',
  'blueprint_version',
] as const;

function allTables(db: DatabaseSync, tables: readonly string[]): boolean {
  return tables.every((table) => tableExists(db, table));
}

function allIndexes(db: DatabaseSync, indexes: readonly string[]): boolean {
  return indexes.every((index) => indexExists(db, index));
}

function legacyMigrationApplied(db: DatabaseSync, version: number): boolean {
  if (!tableExists(db, 'schema_migrations')) return false;
  const row = db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?').get(version) as
    | { ok: number }
    | undefined;
  return Boolean(row);
}

const migrationList: MigrationDefinition[] = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: [SQLITE_SCHEMA_TABLES_DDL],
    isApplied: (db) =>
      allTables(db, INITIAL_TABLES) &&
      allIndexes(db, INITIAL_INDEXES) &&
      INITIAL_TRIGGERS.every((trigger) => triggerExists(db, trigger)),
  },
  {
    version: 2,
    name: '002_auth_users_sessions',
    sql: [SCHEMA_MIGRATIONS[1].sql],
    isApplied: (db) =>
      allTables(db, ['auth_users', 'auth_sessions']) &&
      allIndexes(db, AUTH_INDEXES) &&
      hasColumns(db, 'auth_users', [
        'username',
        'display_name',
        'role',
        'is_active',
        'must_change_password',
        'salt',
        'password_hash',
        'created_at',
        'updated_at',
      ]) &&
      hasColumns(db, 'auth_sessions', ['session_id', 'username', 'role', 'kind', 'created_at', 'expires_at']),
  },
  {
    version: 3,
    name: '003_durable_runs_channels',
    sql: [SCHEMA_MIGRATIONS[2].sql],
    isApplied: (db) =>
      allTables(db, RUN_TABLES) &&
      allIndexes(db, RUN_INDEXES) &&
      hasColumns(db, 'agent_runs', ['id', 'session_id', 'user_id', 'prompt', 'status', 'started_at', 'updated_at']) &&
      hasColumns(db, 'agent_run_steps', ['run_id', 'step_index', 'kind', 'status']) &&
      hasColumns(db, 'scheduled_jobs', ['id', 'cron_expr', 'enabled', 'next_run_at']),
  },
  {
    version: 4,
    name: '004_studio_projects_prompts',
    sql: [SCHEMA_MIGRATIONS[3].sql],
    isApplied: (db) =>
      allTables(db, STUDIO_TABLES) &&
      allIndexes(db, STUDIO_INDEXES) &&
      hasColumns(db, 'studio_project_documents', ['project_id', 'owner_user_id', 'content']) &&
      hasColumns(db, 'prompt_versions', ['prompt_id', 'version_number', 'content']),
  },
  {
    version: 5,
    name: '005_vectors_quotas',
    sql: [SCHEMA_MIGRATIONS[4].sql],
    isApplied: (db) =>
      allTables(db, VECTOR_TABLES) &&
      allIndexes(db, VECTOR_INDEXES) &&
      hasColumns(db, 'studio_project_chunks', ['doc_id', 'project_id', 'embedding_json']) &&
      hasColumns(db, 'user_quotas', ['owner_user_id', 'daily_request_limit', 'enforcement_mode']),
  },
  {
    version: 6,
    name: '006_composite_indices',
    guardedSql: [
      {
        table: 'chat_messages',
        index: 'idx_chat_messages_session_created',
        columns: ['session_id', 'created_at'],
        sql: 'CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at);',
      },
      {
        table: 'memories',
        index: 'idx_memories_layer_created',
        sql: 'CREATE INDEX IF NOT EXISTS idx_memories_layer_created ON memories(layer, created_at);',
      },
      {
        table: 'agent_runs',
        index: 'idx_durable_runs_owner_created',
        columns: ['owner_user_id', 'created_at'],
        sql: 'CREATE INDEX IF NOT EXISTS idx_durable_runs_owner_created ON agent_runs(owner_user_id, created_at);',
      },
    ],
    sql: [],
    isApplied: (db) =>
      [
        { table: 'chat_messages', index: 'idx_chat_messages_session_created', columns: ['session_id', 'created_at'] },
        { table: 'memories', index: 'idx_memories_layer_created' },
        { table: 'agent_runs', index: 'idx_durable_runs_owner_created', columns: ['owner_user_id', 'created_at'] },
      ].every((guard) => {
        if (!tableExists(db, guard.table)) return true;
        if (guard.columns && !hasColumns(db, guard.table, guard.columns)) return true;
        return indexExists(db, guard.index);
      }),
  },
  {
    version: 7,
    name: '007_retention_cleanup_90d',
    sql: [],
    retention: { table: 'auth_sessions', column: 'expires_at', maxAgeDays: 90 },
    isApplied: (db) => legacyMigrationApplied(db, 2),
  },
  {
    version: 8,
    name: '008_provider_vault_columns',
    sql: [],
    addColumns: [
      { table: 'provider_vault_keys', column: 'detected_models_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
      { table: 'provider_vault_keys', column: 'enabled_models_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ],
    isApplied: (db) =>
      tableExists(db, 'provider_vault_keys') &&
      hasColumns(db, 'provider_vault_keys', ['detected_models_json', 'enabled_models_json']),
  },
  {
    version: 9,
    name: '009_chat_studio_columns',
    sql: [],
    addColumns: [
      { table: 'chat_sessions', column: 'pinned', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { table: 'chat_sessions', column: 'folder_id', definition: 'TEXT' },
      { table: 'chat_sessions', column: 'project_id', definition: 'TEXT' },
      { table: 'chat_sessions', column: 'settings_json', definition: "TEXT NOT NULL DEFAULT '{}'" },
      { table: 'chat_messages', column: 'parent_message_id', definition: 'TEXT' },
      { table: 'chat_messages', column: 'branch_index', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { table: 'chat_messages', column: 'is_active_branch', definition: 'INTEGER NOT NULL DEFAULT 1' },
      { table: 'chat_messages', column: 'attachments_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
      { table: 'chat_messages', column: 'telemetry_json', definition: 'TEXT' },
      { table: 'chat_messages', column: 'citations_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ],
    isApplied: (db) =>
      hasColumns(db, 'chat_sessions', CHAT_SESSION_COLUMNS) && hasColumns(db, 'chat_messages', CHAT_MESSAGE_COLUMNS),
  },
  {
    version: 10,
    name: '010_agent_package_columns',
    sql: [],
    addColumns: [
      { table: 'agent_cores', column: 'skill_markdown', definition: "TEXT NOT NULL DEFAULT ''" },
      { table: 'agent_cores', column: 'blueprint_id', definition: 'TEXT' },
      { table: 'agent_cores', column: 'blueprint_version', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { table: 'agent_cores', column: 'package_hash', definition: 'TEXT' },
      { table: 'agent_cores', column: 'customized_at', definition: 'TEXT' },
      { table: 'agent_references', column: 'origin', definition: "TEXT NOT NULL DEFAULT 'blueprint'" },
      { table: 'skills', column: 'slug', definition: 'TEXT' },
      { table: 'skills', column: 'version', definition: "TEXT NOT NULL DEFAULT '1.0.0'" },
      { table: 'skills', column: 'when_to_use', definition: "TEXT NOT NULL DEFAULT ''" },
      { table: 'skills', column: 'keywords_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
      { table: 'skills', column: 'body_markdown', definition: "TEXT NOT NULL DEFAULT ''" },
      { table: 'skills', column: 'content_hash', definition: 'TEXT' },
      { table: 'skills', column: 'blueprint_version', definition: 'INTEGER NOT NULL DEFAULT 0' },
    ],
    isApplied: (db) =>
      hasColumns(db, 'agent_cores', AGENT_CORE_COLUMNS) &&
      hasColumns(db, 'agent_references', ['origin']) &&
      hasColumns(db, 'skills', SKILL_COLUMNS),
  },
  {
    version: 11,
    name: '011_owner_scope_agent_history_workspaces',
    // O dono é aditivo: o catálogo de agentes continua compartilhado.
    sql: [],
    addColumns: [
      { table: 'agent_conversation_history', column: 'owner_user_id', definition: "TEXT NOT NULL DEFAULT 'admin'" },
      { table: 'agent_workspaces', column: 'owner_user_id', definition: "TEXT NOT NULL DEFAULT 'admin'" },
    ],
    isApplied: (db) =>
      hasColumns(db, 'agent_conversation_history', ['owner_user_id']) &&
      hasColumns(db, 'agent_workspaces', ['owner_user_id']),
  },
  {
    version: 12,
    name: '012_owner_scope_backfill_indexes',
    // Dados anteriores ao escopo pertencem ao admin local. O UPDATE é
    // idempotente e nunca copia o legado para outro usuário.
    sql: [
      `UPDATE agent_conversation_history SET owner_user_id = 'admin'
        WHERE owner_user_id IS NULL OR TRIM(owner_user_id) = '';`,
      `UPDATE agent_workspaces SET owner_user_id = 'admin'
        WHERE owner_user_id IS NULL OR TRIM(owner_user_id) = '';`,
      `CREATE INDEX IF NOT EXISTS idx_agent_history_owner_role_session
        ON agent_conversation_history(owner_user_id, agent_role, session_id, id ASC);`,
      `CREATE INDEX IF NOT EXISTS idx_agent_workspaces_owner_active
        ON agent_workspaces(owner_user_id, is_active);`,
    ],
    isApplied: (db) =>
      indexExists(db, 'idx_agent_history_owner_role_session') &&
      indexExists(db, 'idx_agent_workspaces_owner_active'),
  },
];

/** Checksum canônico do que a migração executa (não inclui a função de inspeção). */
export function migrationChecksum(migration: {
  version: number;
  name: string;
  sql: readonly string[];
  guardedSql?: readonly { table: string; index: string; columns?: readonly string[]; sql: string }[];
  addColumns?: readonly { table: string; column: string; definition: string }[];
  retention?: { table: string; column: string; maxAgeDays: number };
}): string {
  const payload = JSON.stringify({
    format: CHECKSUM_FORMAT,
    version: migration.version,
    name: migration.name,
    sql: migration.sql,
    guardedSql: migration.guardedSql ?? [],
    addColumns: migration.addColumns ?? [],
    retention: migration.retention ?? null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function freezeMigration(migration: MigrationDefinition): RegisteredMigration {
  const sql = Object.freeze([...migration.sql]);
  const guardedSql = migration.guardedSql
    ? Object.freeze(migration.guardedSql.map((entry) => Object.freeze({ ...entry, columns: entry.columns && Object.freeze([...entry.columns]) })))
    : undefined;
  const addColumns = migration.addColumns
    ? Object.freeze(migration.addColumns.map((entry) => Object.freeze({ ...entry })))
    : undefined;
  const retention = migration.retention ? Object.freeze({ ...migration.retention }) : undefined;
  const base = { ...migration, sql, guardedSql, addColumns, retention };
  return Object.freeze({ ...base, checksum: migrationChecksum(base) });
}

/** Cadeia ordenada, congelada e checksumada. */
export const BRAIN_MIGRATIONS: readonly RegisteredMigration[] = Object.freeze(migrationList.map(freezeMigration));

export const MAX_MIGRATION_VERSION = BRAIN_MIGRATIONS[BRAIN_MIGRATIONS.length - 1]?.version ?? 0;
