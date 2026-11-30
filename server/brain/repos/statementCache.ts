import type { DatabaseSync } from 'node:sqlite';

export type CachedStatement = ReturnType<DatabaseSync['prepare']>;

/**
 * Cache de prepared statements por conexão SQLite.
 *
 * Evita recompilar o bytecode VDBE em consultas repetidas (histórico, memória,
 * sessões e runs duráveis) sem manter statements globais entre conexões.
 */
export function createStatementCache(db: DatabaseSync): (sql: string) => CachedStatement {
  const cache = new Map<string, CachedStatement>();
  return (sql: string): CachedStatement => {
    const existing = cache.get(sql);
    if (existing) return existing;
    const prepared = db.prepare(sql);
    cache.set(sql, prepared);
    return prepared;
  };
}
