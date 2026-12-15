/**
 * Tipos do sistema único de migrações do SQLite do Cérebro.
 *
 * Uma migração é imutável: uma vez publicada, seu SQL/colunas/retenção não
 * podem mudar (o checksum gravado no ledger detectaria a divergência).
 * Mudanças de schema entram como uma NOVA migração no fim da cadeia.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface ColumnAddition {
  readonly table: string;
  readonly column: string;
  readonly definition: string;
}

/** SQL opcional executado apenas quando a tabela (e colunas) existir (compat. com o try/catch antigo). */
export interface GuardedSql {
  readonly table: string;
  readonly index: string;
  readonly columns?: readonly string[];
  readonly sql: string;
}

/** Limpeza de retenção executada uma única vez (compat. com schema_migrations v2). */
export interface RetentionRule {
  readonly table: string;
  readonly column: string;
  readonly maxAgeDays: number;
}

export interface MigrationDefinition {
  readonly version: number;
  readonly name: string;
  /** Statements SQL executados em ordem dentro da transação da migração. */
  readonly sql: readonly string[];
  readonly guardedSql?: readonly GuardedSql[];
  readonly addColumns?: readonly ColumnAddition[];
  readonly retention?: RetentionRule;
  /**
   * Inspeção do schema real (PRAGMA table_info/index_list/foreign_key_list e
   * sqlite_master) usada para o baseline de bancos existentes. Nunca executa DDL.
   */
  readonly isApplied: (db: DatabaseSync) => boolean;
}

export interface RegisteredMigration extends MigrationDefinition {
  readonly checksum: string;
}

export type MigrationMode = 'applied' | 'baseline';

export interface LedgerRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly mode: MigrationMode;
  readonly applied_at: string;
}

export interface LegacySchemaMigration {
  readonly version: number;
  readonly name: string;
}

/** Estado das fontes antigas, apenas para reconhecimento e relatório. */
export interface LegacyState {
  readonly userVersion: number;
  readonly schemaMigrations: readonly LegacySchemaMigration[];
}

export interface MigrationReport {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly applied: readonly number[];
  readonly baseline: readonly number[];
  readonly backupPath: string | null;
  readonly legacy: LegacyState;
}

export type MigrationErrorCode =
  | 'MIGRATION_LEDGER_UNKNOWN_VERSION'
  | 'MIGRATION_CHECKSUM_MISMATCH'
  | 'MIGRATION_BACKUP_FAILED'
  | 'MIGRATION_APPLY_FAILED'
  | 'MIGRATION_VERIFICATION_FAILED';

export class MigrationError extends Error {
  public readonly code: MigrationErrorCode;

  constructor(code: MigrationErrorCode, message: string) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
  }
}

export class MigrationChecksumError extends MigrationError {
  constructor(message: string) {
    super('MIGRATION_CHECKSUM_MISMATCH', message);
    this.name = 'MigrationChecksumError';
  }
}

export class MigrationBackupError extends MigrationError {
  constructor(message: string) {
    super('MIGRATION_BACKUP_FAILED', message);
    this.name = 'MigrationBackupError';
  }
}

export class MigrationApplyError extends MigrationError {
  constructor(message: string) {
    super('MIGRATION_APPLY_FAILED', message);
    this.name = 'MigrationApplyError';
  }
}

export class MigrationVerificationError extends MigrationError {
  constructor(message: string) {
    super('MIGRATION_VERIFICATION_FAILED', message);
    this.name = 'MigrationVerificationError';
  }
}

export class MigrationLedgerError extends MigrationError {
  constructor(message: string) {
    super('MIGRATION_LEDGER_UNKNOWN_VERSION', message);
    this.name = 'MigrationLedgerError';
  }
}
