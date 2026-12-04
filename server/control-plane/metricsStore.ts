/**
 * Persistência das métricas do Control Plane.
 *
 * O estado em memória (2.000 registros) continua sendo a leitura quente; o
 * SQLite guarda o histórico para sobreviver a reinícios e alimentar exportação
 * e dashboards. Falha de persistência nunca derruba uma execução.
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { controlPlaneState, pushMetric, type MetricRecord } from './state.ts';

const TABLE = 'control_plane_metrics';
const HYDRATE_LIMIT = 2_000;

let attachedStore: LocalSqliteBrainStore | null = null;

function database(): ReturnType<LocalSqliteBrainStore['getDatabaseHandle']> | null {
  try {
    return attachedStore?.getDatabaseHandle() || null;
  } catch {
    return null;
  }
}

function ensureSchema(): void {
  const db = database();
  if (!db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      capability_id TEXT NOT NULL,
      status TEXT NOT NULL,
      risk TEXT NOT NULL,
      duration_ms REAL NOT NULL,
      actor TEXT NOT NULL,
      source TEXT NOT NULL,
      session_id TEXT,
      timestamp TEXT NOT NULL,
      budget_ms REAL,
      budget_exceeded INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_${TABLE}_timestamp ON ${TABLE} (timestamp);
    CREATE INDEX IF NOT EXISTS idx_${TABLE}_capability ON ${TABLE} (capability_id);
  `);
}

function rowToMetric(row: Record<string, unknown>): MetricRecord {
  return {
    capabilityId: String(row.capability_id || ''),
    status: String(row.status || 'failed') as MetricRecord['status'],
    risk: String(row.risk || 'read'),
    durationMs: Number(row.duration_ms || 0),
    actor: String(row.actor || ''),
    source: String(row.source || ''),
    sessionId: row.session_id ? String(row.session_id) : undefined,
    timestamp: String(row.timestamp || ''),
    budgetMs: row.budget_ms === null || row.budget_ms === undefined ? undefined : Number(row.budget_ms),
    budgetExceeded: row.budget_exceeded === null || row.budget_exceeded === undefined ? undefined : Boolean(row.budget_exceeded),
  };
}

function hydrate(limit = HYDRATE_LIMIT): void {
  const db = database();
  if (!db) return;
  try {
    const rows = db
      .prepare(`SELECT * FROM ${TABLE} ORDER BY id DESC LIMIT ?`)
      .all(Math.max(1, Math.min(HYDRATE_LIMIT, limit))) as Record<string, unknown>[];
    if (rows.length === 0) return;
    // Preserva registros em memória gerados antes do attach (ex.: bootstrap).
    const seen = new Set(controlPlaneState.metrics.map((row) => `${row.timestamp}|${row.capabilityId}|${row.actor}`));
    for (const row of rows) {
      const metric = rowToMetric(row);
      const key = `${metric.timestamp}|${metric.capabilityId}|${metric.actor}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pushMetric(metric);
    }
  } catch {
    // Histórico é otimização; o app segue com o buffer em memória.
  }
}

/** Vincula o store persistente e hidrata o histórico recente. */
export function attachMetricsStore(store: LocalSqliteBrainStore | null): void {
  attachedStore = store;
  if (!store) return;
  ensureSchema();
  hydrate();
}

export function detachMetricsStore(): void {
  attachedStore = null;
}

export function isMetricsPersistenceEnabled(): boolean {
  return Boolean(database());
}

/** Grava uma métrica. Nunca lança: observabilidade não pode quebrar execução. */
export function persistMetric(record: MetricRecord): void {
  const db = database();
  if (!db) return;
  try {
    db.prepare(
      `INSERT INTO ${TABLE}
        (capability_id, status, risk, duration_ms, actor, source, session_id, timestamp, budget_ms, budget_exceeded)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.capabilityId,
      record.status,
      record.risk,
      record.durationMs,
      record.actor,
      record.source,
      record.sessionId || null,
      record.timestamp,
      record.budgetMs ?? null,
      record.budgetExceeded === undefined ? null : record.budgetExceeded ? 1 : 0
    );
  } catch {
    // Buffer em memória continua sendo a fonte de verdade do turno.
  }
}

/** Lê o histórico persistido, mais recente primeiro. */
export function loadPersistedMetrics(options: {
  limit?: number;
  capabilityId?: string;
  sessionId?: string;
} = {}): MetricRecord[] {
  const db = database();
  if (!db) return [];
  const limit = Math.max(1, Math.min(HYDRATE_LIMIT, Number(options.limit) || 200));
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options.capabilityId) {
    where.push('capability_id = ?');
    params.push(options.capabilityId);
  }
  if (options.sessionId) {
    where.push('session_id = ?');
    params.push(options.sessionId);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  try {
    const rows = db
      .prepare(`SELECT * FROM ${TABLE} ${clause} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map(rowToMetric);
  } catch {
    return [];
  }
}

export function countPersistedMetrics(): number {
  const db = database();
  if (!db) return 0;
  try {
    const row = db.prepare(`SELECT COUNT(*) AS total FROM ${TABLE}`).get() as { total?: number } | undefined;
    return Number(row?.total || 0);
  } catch {
    return 0;
  }
}
