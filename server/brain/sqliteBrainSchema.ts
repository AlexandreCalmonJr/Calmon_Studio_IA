/**
 * Schema, migrações e abertura do banco SQLite do Cérebro.
 *
 * Extraído de `sqliteBrainStore.ts` para separar a inicialização física do
 * banco (DDL, migrations versionadas, recuperação de corrupção e seeds) do
 * repositório de domínio. O store injeta `db`, `dbPath`, `backupsDir` e o
 * cache de statements.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDefaultBrainProfiles } from '../../src/services/brain/brainArchitectureEngine.ts';
import {
  BRAIN_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS,
  SCHEMA_USER_VERSION,
  SQLITE_SCHEMA_DDL,
} from './models.ts';
import { nowIso } from './repos/repoUtils.ts';
import type { CachedStatement } from './repos/statementCache.ts';
import type { LocalSqliteStoreOptions } from './sqliteBrainStore.ts';

export interface OpenDatabaseDeps {
  dbPath: string;
  backupsDir: string;
}

export interface MigrationDeps {
  db: DatabaseSync;
  backupsDir: string;
  stmt: (sql: string) => CachedStatement;
}

export interface ColumnDeps {
  db: DatabaseSync;
  stmt: (sql: string) => CachedStatement;
}

export interface InitialRecordsDeps {
  stmt: (sql: string) => CachedStatement;
  options: LocalSqliteStoreOptions;
}

export function isSqliteCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: string; errcode?: number; errstr?: string; message?: string };
  if (rec.errcode === 11 || rec.errcode === 26) return true;
  const text = `${rec.errstr || ''} ${rec.message || ''}`.toLowerCase();
  return (
    text.includes('database disk image is malformed') ||
    text.includes('file is not a database') ||
    text.includes('sqlite_corrupt') ||
    text.includes('sqlite_notadb')
  );
}

export function applyVersionedMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => Number(r.version)
    )
  );

  const migrations: Array<{ version: number; name: string; run: () => void }> = [
    {
      version: 1,
      name: '001_composite_indices',
      run: () => {
        for (const stmt of [
          'CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at);',
          'CREATE INDEX IF NOT EXISTS idx_memories_layer_created ON memories(layer, created_at);',
          'CREATE INDEX IF NOT EXISTS idx_durable_runs_owner_created ON agent_runs(owner_user_id, created_at);',
        ]) {
          try {
            db.exec(stmt);
          } catch {
            // Ignora se tabela opcional ainda não existir
          }
        }
      },
    },
    {
      version: 2,
      name: '002_retention_cleanup_90d',
      run: () => {
        // expires_at é INTEGER (ms) em auth_sessions; usar o mesmo tipo na comparação.
        const cutoffMs = Date.now() - 90 * 24 * 60 * 60 * 1000;
        try {
          db.prepare('DELETE FROM auth_sessions WHERE expires_at IS NOT NULL AND expires_at < ?').run(cutoffMs);
        } catch {
          // Ignora se coluna não existir
        }
      },
    },
  ];

  const insertMig = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );
  for (const mig of migrations) {
    if (applied.has(mig.version)) continue;
    mig.run();
    insertMig.run(mig.version, mig.name, nowIso());
  }
}

export function quarantineFiles(backupsDir: string, paths: string[], label: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const filePath of paths) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const base = path.basename(filePath);
      const dest = path.join(backupsDir, `${label}-${stamp}-${base}`);
      fs.renameSync(filePath, dest);
    } catch {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {
        // Ignora falha ao remover arquivo corrompido
      }
    }
  }
}

export function openAndInitializeDatabase(deps: OpenDatabaseDeps): DatabaseSync {
  const { dbPath, backupsDir } = deps;
  const tryInit = (): DatabaseSync => {
    const db = new DatabaseSync(dbPath);
    try {
      const check = db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
      if (check?.quick_check && check.quick_check.toLowerCase() !== 'ok') {
        throw Object.assign(new Error(`database disk image is malformed (${check.quick_check})`), {
          errcode: 11,
        });
      }
      db.exec(SQLITE_SCHEMA_DDL);
      applyVersionedMigrations(db);
      return db;
    } catch (err) {
      try {
        db.close();
      } catch {
        // Ignora erro ao fechar handle corrompido
      }
      throw err;
    }
  };

  try {
    return tryInit();
  } catch (firstErr) {
    if (!isSqliteCorruptionError(firstErr)) {
      throw firstErr;
    }

    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    if (fs.existsSync(walPath) || fs.existsSync(shmPath)) {
      console.warn(
        '[calmon Brain SQLite] Sidecar WAL/SHM desalinhado detectado; isolando em backups/ para preservar o banco principal.'
      );
      quarantineFiles(backupsDir, [walPath, shmPath], 'corrupted-wal');
      try {
        return tryInit();
      } catch (secondErr) {
        if (!isSqliteCorruptionError(secondErr)) {
          throw secondErr;
        }
      }
    }

    console.warn(
      '[calmon Brain SQLite] Banco SQLite corrompido detectado; movendo arquivo original para backups/ e recriando banco limpo.'
    );
    quarantineFiles(backupsDir, [dbPath, walPath, shmPath], 'corrupted-db');
    return tryInit();
  }
}

/**
 * Sistema de migrations versionadas via PRAGMA user_version.
 * Aplica automaticamente todas as migrations pendentes em ordem sequencial,
 * com backup automático antes da primeira migration em produção.
 */
export function runSchemaMigrations(deps: MigrationDeps): void {
  const { db, backupsDir, stmt } = deps;
  const currentVersion = (stmt('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (currentVersion >= SCHEMA_USER_VERSION) return;

  // Backup online consistente (VACUUM INTO) antes de qualquer alteração de schema em banco existente
  if (currentVersion > 0) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupsDir, `pre-migration-v${currentVersion}-to-v${SCHEMA_USER_VERSION}-${stamp}.db`);
      const escapedBackupPath = backupPath.replace(/'/g, "''");
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      db.exec(`VACUUM INTO '${escapedBackupPath}'`);
    } catch {
      // Não bloqueia a migration se o backup falhar (ex: disco cheio temporário)
    }
  }

  for (const migration of SCHEMA_MIGRATIONS) {
    if (migration.version <= currentVersion) continue;
    if (!migration.sql.trim()) {
      // Migration sem SQL (ex: v1 que apenas marca a versão inicial)
      db.exec(`PRAGMA user_version = ${migration.version}`);
      continue;
    }
    try {
      db.exec('BEGIN IMMEDIATE');
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* já revertido */ }
      throw new Error(`Migration v${migration.version} (${migration.description}) falhou: ${String(err)}`);
    }
  }

}

/** Garante colunas aditivas em provider_vault_keys para bancos existentes. */
export function ensureProviderVaultColumns(deps: ColumnDeps): void {
  const { db, stmt } = deps;
  try {
    const cols = stmt('PRAGMA table_info(provider_vault_keys)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('detected_models_json')) {
      db.exec(`ALTER TABLE provider_vault_keys ADD COLUMN detected_models_json TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!colNames.has('enabled_models_json')) {
      db.exec(`ALTER TABLE provider_vault_keys ADD COLUMN enabled_models_json TEXT NOT NULL DEFAULT '[]'`);
    }
  } catch {
    // Não bloqueia se a tabela ainda não existir
  }
}

/** Garante colunas aditivas em chat_sessions e chat_messages para bancos existentes (Fases 1–4). */
export function ensureChatStudioColumns(deps: ColumnDeps): void {
  const { db, stmt } = deps;
  try {
    const sessCols = new Set(
      (stmt('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!sessCols.has('pinned')) {
      db.exec(`ALTER TABLE chat_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`);
    }
    if (!sessCols.has('folder_id')) {
      db.exec(`ALTER TABLE chat_sessions ADD COLUMN folder_id TEXT`);
    }
    if (!sessCols.has('project_id')) {
      db.exec(`ALTER TABLE chat_sessions ADD COLUMN project_id TEXT`);
    }
    if (!sessCols.has('settings_json')) {
      db.exec(`ALTER TABLE chat_sessions ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}'`);
    }

    const msgCols = new Set(
      (stmt('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!msgCols.has('parent_message_id')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN parent_message_id TEXT`);
    }
    if (!msgCols.has('branch_index')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN branch_index INTEGER NOT NULL DEFAULT 0`);
    }
    if (!msgCols.has('is_active_branch')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN is_active_branch INTEGER NOT NULL DEFAULT 1`);
    }
    if (!msgCols.has('attachments_json')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!msgCols.has('telemetry_json')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN telemetry_json TEXT`);
    }
    if (!msgCols.has('citations_json')) {
      db.exec(`ALTER TABLE chat_messages ADD COLUMN citations_json TEXT NOT NULL DEFAULT '[]'`);
    }
  } catch {
    // Não bloqueia se a tabela ainda não existir
  }
}

/**
 * Garante colunas aditivas para pacotes de agente (`SOUL`/`MEMORY`/`SKILL` + referências).
 *
 * A tabela `agent_references` é criada pelo `SQLITE_SCHEMA_DDL` (CREATE TABLE IF NOT EXISTS)
 * em toda abertura; aqui só evoluímos colunas de tabelas que já existiam.
 */
export function ensureAgentPackageColumns(deps: ColumnDeps): void {
  const { db, stmt } = deps;
  try {
    const coreCols = new Set(
      (stmt('PRAGMA table_info(agent_cores)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    const coreAdds: Array<[string, string]> = [
      ['skill_markdown', "TEXT NOT NULL DEFAULT ''"],
      ['blueprint_id', 'TEXT'],
      ['blueprint_version', 'INTEGER NOT NULL DEFAULT 0'],
      ['package_hash', 'TEXT'],
      ['customized_at', 'TEXT'],
    ];
    for (const [name, type] of coreAdds) {
      if (!coreCols.has(name)) {
        db.exec(`ALTER TABLE agent_cores ADD COLUMN ${name} ${type}`);
      }
    }
  } catch {
    // Não bloqueia se a tabela ainda não existir
  }

  try {
    const referenceCols = new Set(
      (stmt('PRAGMA table_info(agent_references)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!referenceCols.has('origin')) {
      // 'blueprint' = veio do blueprint; 'user' = editado/criado pelo usuário.
      db.exec(`ALTER TABLE agent_references ADD COLUMN origin TEXT NOT NULL DEFAULT 'blueprint'`);
    }
  } catch {
    // Não bloqueia se a tabela ainda não existir
  }

  try {
    const skillCols = new Set(
      (stmt('PRAGMA table_info(skills)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    const skillAdds: Array<[string, string]> = [
      ['slug', 'TEXT'],
      ['version', "TEXT NOT NULL DEFAULT '1.0.0'"],
      ['when_to_use', "TEXT NOT NULL DEFAULT ''"],
      ['keywords_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['body_markdown', "TEXT NOT NULL DEFAULT ''"],
      ['content_hash', 'TEXT'],
      ['blueprint_version', 'INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [name, type] of skillAdds) {
      if (!skillCols.has(name)) {
        db.exec(`ALTER TABLE skills ADD COLUMN ${name} ${type}`);
      }
    }
  } catch {
    // Não bloqueia se a tabela ainda não existir
  }
}

export function ensureInitialRecords(deps: InitialRecordsDeps): void {  const { stmt, options } = deps;
  const now = nowIso();
  const existingIdentity = stmt('SELECT id FROM brain_identity LIMIT 1')
    .get() as { id: string } | undefined;

  if (!existingIdentity) {
    const brainName =
      String(options.brainName || process.env.BRAIN_NAME || 'Esta Máquina · Local (Sem Docker)')
        .trim()
        .slice(0, 64) || 'Esta Máquina · Local (Sem Docker)';
    const assistantName =
      String(options.assistantName || process.env.ASSISTANT_NAME || 'Calmon IA').trim().slice(0, 32) || 'Calmon IA';

    stmt(
        `INSERT INTO brain_identity
          (id, name, mode, schema_version, database_engine, assistant_name, mdns_service, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `brain_local_${crypto.randomBytes(4).toString('hex')}`,
        brainName,
        'local_sqlite',
        BRAIN_SCHEMA_VERSION,
        'SQLite WAL (node:sqlite)',
        assistantName,
        '_calmon-brain._tcp.local',
        now,
        now
      );
  }

  const profileCount = (
    stmt('SELECT COUNT(*) AS total FROM brain_profiles').get() as { total: number }
  ).total;

  if (profileCount === 0) {
    const origin = options.defaultOrigin || `http://localhost:${process.env.PORT || 3000}`;
    const defaults = createDefaultBrainProfiles(origin);
    const insertStmt = stmt(
      `INSERT INTO brain_profiles
        (id, name, base_url, mode, database_engine, description, is_default, is_local_current, is_active,
         status, latency_ms, last_checked_at, capabilities_json, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (let i = 0; i < defaults.length; i += 1) {
      const p = defaults[i];
      insertStmt.run(
        p.id,
        p.name,
        p.baseUrl,
        p.mode,
        p.databaseEngine,
        p.description,
        p.isDefault ? 1 : 0,
        p.isLocalCurrent ? 1 : 0,
        i === 0 ? 1 : 0,
        p.status,
        p.latencyMs,
        p.lastCheckedAt,
        JSON.stringify(p.capabilities || []),
        p.version || '3.8.0-dual',
        now,
        now
      );
    }
  }
}
