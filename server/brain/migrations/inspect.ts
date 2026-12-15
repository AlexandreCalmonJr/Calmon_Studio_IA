/**
 * Inspeção read-only do schema real de um banco SQLite.
 *
 * Tudo aqui usa apenas `sqlite_master` e PRAGMAs de leitura
 * (`table_info`, `index_list`, `foreign_key_list`), nunca DDL.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { LegacyState } from './types.ts';

export type SchemaObjectType = 'table' | 'index' | 'trigger' | 'view';

export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function objectExists(db: DatabaseSync, type: SchemaObjectType, name: string): boolean {
  const row = db.prepare('SELECT 1 AS ok FROM sqlite_master WHERE type = ? AND name = ?').get(type, name) as
    | { ok: number }
    | undefined;
  return Boolean(row);
}

export function tableExists(db: DatabaseSync, table: string): boolean {
  return objectExists(db, 'table', table);
}

export function indexExists(db: DatabaseSync, index: string): boolean {
  return objectExists(db, 'index', index);
}

export function triggerExists(db: DatabaseSync, trigger: string): boolean {
  return objectExists(db, 'trigger', trigger);
}

/** Colunas reais de uma tabela via `PRAGMA table_info`. */
export function tableColumns(db: DatabaseSync, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  const rows = db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => String(row.name)));
}

/** Índices reais de uma tabela via `PRAGMA index_list`. */
export function tableIndexes(db: DatabaseSync, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  const rows = db.prepare(`PRAGMA index_list(${quoteIdentifier(table)})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => String(row.name)));
}

/** Chaves estrangeiras reais de uma tabela via `PRAGMA foreign_key_list`. */
export function tableForeignKeys(db: DatabaseSync, table: string): Array<{ from: string; table: string; to: string }> {
  if (!tableExists(db, table)) return [];
  const rows = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`).all() as Array<{
    from: string;
    table: string;
    to: string;
  }>;
  return rows.map((row) => ({ from: String(row.from), table: String(row.table), to: String(row.to) }));
}

export function hasColumns(db: DatabaseSync, table: string, columns: readonly string[]): boolean {
  const present = tableColumns(db, table);
  return columns.every((column) => present.has(column));
}

/** O banco já tem algum objeto de usuário (não é um arquivo novo)? */
export function hasAnyUserTable(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get() as { total: number } | undefined;
  return Number(row?.total || 0) > 0;
}

/**
 * Lê as fontes antigas apenas para reconhecimento/relatório:
 * `PRAGMA user_version` e a tabela legada `schema_migrations` (v1–v2).
 */
export function readLegacyState(db: DatabaseSync): LegacyState {
  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const userVersion = Number(versionRow?.user_version || 0);
  let schemaMigrations: Array<{ version: number; name: string }> = [];
  if (tableExists(db, 'schema_migrations')) {
    const rows = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{
      version: number;
      name: string;
    }>;
    schemaMigrations = rows.map((row) => ({ version: Number(row.version), name: String(row.name) }));
  }
  return { userVersion, schemaMigrations };
}
