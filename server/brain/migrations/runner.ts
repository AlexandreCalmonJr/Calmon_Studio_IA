/**
 * Executor único das migrações do SQLite do Cérebro.
 *
 * Garantias:
 * - ledger próprio com versão + checksum + modo (`applied` | `baseline`);
 * - banco existente faz baseline por inspeção do schema real (sem reexecutar
 *   DDL destrutivo); banco novo aplica a cadeia desde zero;
 * - backup verificado (`VACUUM INTO` + `quick_check`) antes de qualquer
 *   escrita em banco existente;
 * - cada migração roda em `BEGIN IMMEDIATE` ... `COMMIT` com rollback em erro;
 * - reexecução é no-op (idempotente) e checksum divergente falha de forma
 *   clara, sem panic.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hasAnyUserTable, hasColumns, quoteIdentifier, readLegacyState, tableColumns, tableExists } from './inspect.ts';
import { BRAIN_MIGRATIONS, MAX_MIGRATION_VERSION } from './registry.ts';
import {
  MigrationApplyError,
  MigrationBackupError,
  MigrationChecksumError,
  MigrationLedgerError,
  MigrationVerificationError,
} from './types.ts';
import type { LedgerRow, MigrationReport, RegisteredMigration, RetentionRule } from './types.ts';

export const MIGRATION_LEDGER_TABLE = 'calmon_schema_migrations';

export interface RunBrainMigrationsOptions {
  db: DatabaseSync;
  backupsDir: string;
  /** Relógio injetável (testes); padrão `Date.now`. */
  now?: () => number;
  log?: (message: string) => void;
}

function ensureLedger(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_LEDGER_TABLE} (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('applied', 'baseline')),
      applied_at TEXT NOT NULL
    );
  `);
}

function readLedger(db: DatabaseSync): LedgerRow[] {
  const rows = db
    .prepare(
      `SELECT version, name, checksum, mode, applied_at FROM ${MIGRATION_LEDGER_TABLE} ORDER BY version ASC`
    )
    .all() as Array<{ version: number; name: string; checksum: string; mode: string; applied_at: string }>;
  return rows.map((row) => ({
    version: Number(row.version),
    name: String(row.name),
    checksum: String(row.checksum),
    mode: row.mode === 'baseline' ? 'baseline' : 'applied',
    applied_at: String(row.applied_at),
  }));
}

function validateLedger(rows: readonly LedgerRow[]): void {
  const known = new Map(BRAIN_MIGRATIONS.map((migration) => [migration.version, migration]));
  for (const row of rows) {
    const migration = known.get(row.version);
    if (!migration) {
      throw new MigrationLedgerError(
        `Ledger contém a migração v${row.version} (${row.name}), desconhecida neste app. ` +
          `O banco foi migrado por uma versão mais nova; atualize o aplicativo antes de abri-lo.`
      );
    }
    if (migration.checksum !== row.checksum) {
      throw new MigrationChecksumError(
        `Checksum divergente na migração v${migration.version} (${migration.name}): ` +
          `ledger=${row.checksum}, registro atual=${migration.checksum}. ` +
          `Uma migração publicada foi alterada; restaure a versão original ou crie uma nova migração.`
      );
    }
  }
}

function applyRetention(db: DatabaseSync, rule: RetentionRule, nowMs: number): void {
  if (!tableExists(db, rule.table)) return;
  if (!tableColumns(db, rule.table).has(rule.column)) return;
  const cutoff = nowMs - rule.maxAgeDays * 24 * 60 * 60 * 1000;
  db.prepare(
    `DELETE FROM ${quoteIdentifier(rule.table)} WHERE ${quoteIdentifier(rule.column)} IS NOT NULL AND ${quoteIdentifier(rule.column)} < ?`
  ).run(cutoff);
}

function applyMigration(db: DatabaseSync, migration: RegisteredMigration, nowMs: number): void {
  for (const sql of migration.sql) {
    db.exec(sql);
  }
  for (const guard of migration.guardedSql ?? []) {
    if (!tableExists(db, guard.table)) continue;
    if (guard.columns && !hasColumns(db, guard.table, guard.columns)) continue;
    db.exec(guard.sql);
  }
  for (const addition of migration.addColumns ?? []) {
    if (!tableExists(db, addition.table)) continue;
    if (tableColumns(db, addition.table).has(addition.column)) continue;
    db.exec(
      `ALTER TABLE ${quoteIdentifier(addition.table)} ADD COLUMN ${quoteIdentifier(addition.column)} ${addition.definition}`
    );
  }
  if (migration.retention) {
    applyRetention(db, migration.retention, nowMs);
  }
}

function rollbackQuietly(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    // Sem transação ativa: nada a desfazer.
  }
}

function createVerifiedBackup(
  db: DatabaseSync,
  backupsDir: string,
  fromVersion: number,
  toVersion: number,
  nowMs: number
): string {
  try {
    fs.mkdirSync(backupsDir, { recursive: true });
  } catch (err) {
    throw new MigrationBackupError(`Não foi possível criar o diretório de backups (${backupsDir}): ${String(err)}`);
  }

  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
  const baseName = `pre-migration-v${fromVersion}-to-v${toVersion}-${stamp}`;
  let backupPath = path.join(backupsDir, `${baseName}.db`);
  for (let suffix = 1; fs.existsSync(backupPath); suffix += 1) {
    backupPath = path.join(backupsDir, `${baseName}-${suffix}.db`);
  }

  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  } catch (err) {
    throw new MigrationBackupError(`Backup pré-migração falhou (${backupPath}): ${String(err)}`);
  }

  let backup: DatabaseSync | null = null;
  try {
    // Abre em modo normal (não read-only): em WAL, uma conexão read-only no
    // Windows deixa o `-shm` mapeado e o arquivo de backup fica preso.
    backup = new DatabaseSync(backupPath);
    const row = backup.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
    if (String(row?.quick_check || '').toLowerCase() !== 'ok') {
      throw new Error(`quick_check retornou "${row?.quick_check}"`);
    }
  } catch (err) {
    throw new MigrationBackupError(`Backup pré-migração inválido (${backupPath}): ${String(err)}`);
  } finally {
    try {
      backup?.close();
    } catch {
      // Ignora falha ao fechar backup de verificação.
    }
  }
  return backupPath;
}

function ledgerMaxVersion(rows: readonly LedgerRow[]): number {
  return rows.reduce((max, row) => Math.max(max, row.version), 0);
}

export function runBrainMigrations(options: RunBrainMigrationsOptions): MigrationReport {
  const { db, backupsDir } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});

  // Importante: decidir "banco existente" ANTES de criar o ledger, senão um
  // banco novo pareceria existente só por causa da tabela do ledger.
  const legacy = readLegacyState(db);
  const existingDatabase = hasAnyUserTable(db) || legacy.userVersion > 0 || legacy.schemaMigrations.length > 0;

  ensureLedger(db);
  const ledger = readLedger(db);
  validateLedger(ledger);
  const ledgerVersions = new Set(ledger.map((row) => row.version));

  const baseline: RegisteredMigration[] = [];
  const pending: RegisteredMigration[] = [];
  for (const migration of BRAIN_MIGRATIONS) {
    if (ledgerVersions.has(migration.version)) continue;
    // Baseline só na adoção inicial (ledger vazio): inspeciona o schema real
    // sem executar DDL destrutivo. Depois disso o ledger é a fonte de verdade.
    if (ledger.length === 0 && existingDatabase && migration.isApplied(db)) {
      baseline.push(migration);
    } else {
      pending.push(migration);
    }
  }

  const fromVersion = ledger.length > 0 ? ledgerMaxVersion(ledger) : legacy.userVersion;
  let backupPath: string | null = null;
  if (existingDatabase && (baseline.length > 0 || pending.length > 0)) {
    backupPath = createVerifiedBackup(db, backupsDir, fromVersion, MAX_MIGRATION_VERSION, now());
    log(`[calmon migrations] backup verificado antes de migrar: ${backupPath}`);
  }

  const insert = db.prepare(
    `INSERT INTO ${MIGRATION_LEDGER_TABLE} (version, name, checksum, mode, applied_at) VALUES (?, ?, ?, ?, ?)`
  );

  if (baseline.length > 0) {
    const appliedAt = new Date(now()).toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const migration of baseline) {
        insert.run(migration.version, migration.name, migration.checksum, 'baseline', appliedAt);
      }
      db.exec('COMMIT');
    } catch (err) {
      rollbackQuietly(db);
      throw new MigrationApplyError(`Registro de baseline falhou: ${String(err)}`);
    }
  }

  const applied: number[] = [];
  for (const migration of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      applyMigration(db, migration, now());
      insert.run(migration.version, migration.name, migration.checksum, 'applied', new Date(now()).toISOString());
      db.exec('COMMIT');
      applied.push(migration.version);
    } catch (err) {
      rollbackQuietly(db);
      throw new MigrationApplyError(`Migração v${migration.version} (${migration.name}) falhou: ${String(err)}`);
    }
  }

  // Prova pós-aplicação: o schema real precisa refletir o que a migração declara.
  for (const migration of pending) {
    if (migration.retention) continue;
    if (!migration.isApplied(db)) {
      throw new MigrationVerificationError(
        `Migração v${migration.version} (${migration.name}) foi registrada mas o schema real não corresponde. ` +
          `Verifique tabelas/colunas/índices ausentes antes de reabrir o banco.`
      );
    }
  }

  const finalLedger = readLedger(db);
  return {
    fromVersion,
    toVersion: ledgerMaxVersion(finalLedger),
    applied,
    baseline: baseline.map((migration) => migration.version),
    backupPath,
    legacy,
  };
}
