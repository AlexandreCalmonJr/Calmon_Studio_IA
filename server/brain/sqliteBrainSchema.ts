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
import { createDefaultBrainProfiles } from '../../frontend-antigo/services/brain/brainArchitectureEngine.ts';
import { BRAIN_SCHEMA_VERSION, BRAIN_SQLITE_PRAGMAS } from './models.ts';
import { runBrainMigrations } from './migrations/index.ts';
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
      db.exec(BRAIN_SQLITE_PRAGMAS);
      // Sistema único de migrações: baseline por inspeção para bancos
      // existentes, cadeia completa para bancos novos, com backup verificado.
      runBrainMigrations({ db, backupsDir });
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
 * Compatibilidade: o store ainda chama esta função depois de abrir o banco.
 * Agora ela delega ao sistema único (`server/brain/migrations/`), que é
 * idempotente — numa segunda chamada não há nada pendente e nada muda.
 *
 * @deprecated Usar `runBrainMigrations` de `server/brain/migrations/`.
 */
export function runSchemaMigrations(deps: MigrationDeps): void {
  runBrainMigrations({ db: deps.db, backupsDir: deps.backupsDir });
}

/**
 * Compatibilidade: as colunas aditivas agora são as migrações v8–v10.
 * Mantida a assinatura porque o store existente ainda chama estas funções.
 *
 * @deprecated Usar `runBrainMigrations` de `server/brain/migrations/`.
 */
export function ensureProviderVaultColumns(_deps: ColumnDeps): void {
  // No-op: migração 008_provider_vault_columns.
}

/** @deprecated Usar `runBrainMigrations` de `server/brain/migrations/`. */
export function ensureChatStudioColumns(_deps: ColumnDeps): void {
  // No-op: migração 009_chat_studio_columns.
}

/** @deprecated Usar `runBrainMigrations` de `server/brain/migrations/`. */
export function ensureAgentPackageColumns(_deps: ColumnDeps): void {
  // No-op: migração 010_agent_package_columns.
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
