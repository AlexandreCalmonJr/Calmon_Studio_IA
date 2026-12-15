/**
 * Ponto de entrada do sistema único de migrações do SQLite do Cérebro.
 */
export { BRAIN_MIGRATIONS, MAX_MIGRATION_VERSION, migrationChecksum } from './registry.ts';
export { MIGRATION_LEDGER_TABLE, runBrainMigrations } from './runner.ts';
export type { RunBrainMigrationsOptions } from './runner.ts';
export {
  MigrationApplyError,
  MigrationBackupError,
  MigrationChecksumError,
  MigrationError,
  MigrationLedgerError,
  MigrationVerificationError,
} from './types.ts';
export type {
  ColumnAddition,
  GuardedSql,
  LedgerRow,
  LegacyState,
  MigrationDefinition,
  MigrationMode,
  MigrationReport,
  RegisteredMigration,
  RetentionRule,
} from './types.ts';
