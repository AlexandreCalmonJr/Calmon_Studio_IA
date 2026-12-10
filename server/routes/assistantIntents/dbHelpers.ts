import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { IntentTable } from './schema.ts';

/**
 * Helpers finos sobre `node:sqlite`.
 *
 * Os nomes de tabela vêm sempre de constantes do código (`IntentTable`), nunca
 * do usuário; os valores são sempre parametrizados.
 */
export const TABLE_SQL: Record<IntentTable, string> = {
  expenses: 'assistant_intent_expenses',
  income: 'assistant_intent_income',
  bills: 'assistant_intent_bills',
  health_metrics: 'assistant_intent_health_metrics',
  habits: 'assistant_intent_habits',
  habit_logs: 'assistant_intent_habit_logs',
  medications: 'assistant_intent_medications',
  medication_logs: 'assistant_intent_medication_logs',
  reminders: 'assistant_intent_reminders',
  alarms: 'assistant_intent_alarms',
  events: 'assistant_intent_events',
  tasks: 'assistant_intent_tasks',
  notes: 'assistant_intent_notes',
  pantry: 'assistant_intent_pantry',
  places: 'assistant_intent_places',
  location_reminders: 'assistant_intent_location_reminders',
  study_plans: 'assistant_intent_study_plans',
  study_logs: 'assistant_intent_study_logs',
  spaced_cards: 'assistant_intent_spaced_cards',
  appointments: 'assistant_intent_appointments',
  market_alerts: 'assistant_intent_market_alerts',
  portfolio: 'assistant_intent_portfolio',
  memory: 'assistant_intent_memory',
  bookings: 'assistant_intent_bookings',
  messages_log: 'assistant_intent_messages_log',
  pending_actions: 'assistant_intent_pending_actions',
  notifications: 'assistant_intent_notifications',
  undo_log: 'assistant_intent_undo_log',
};

export function newId(prefix = 'ai'): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function insertRow(
  db: DatabaseSync,
  table: IntentTable,
  row: Record<string, unknown>
): Record<string, unknown> {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${TABLE_SQL[table]} (${columns.join(', ')}) VALUES (${columns
    .map(() => '?')
    .join(', ')})`;
  db.prepare(sql).run(...columns.map((column) => row[column] as never));
  return row;
}

export function updateRow(
  db: DatabaseSync,
  table: IntentTable,
  userId: string,
  id: string,
  patch: Record<string, unknown>
): number {
  const columns = Object.keys(patch);
  if (columns.length === 0) return 0;
  const sql = `UPDATE ${TABLE_SQL[table]} SET ${columns
    .map((column) => `${column} = ?`)
    .join(', ')} WHERE id = ? AND user_id = ?`;
  const result = db
    .prepare(sql)
    .run(...columns.map((column) => patch[column] as never), id, userId);
  return Number(result.changes || 0);
}

export function deleteRow(
  db: DatabaseSync,
  table: IntentTable,
  userId: string,
  id: string
): number {
  const result = db
    .prepare(`DELETE FROM ${TABLE_SQL[table]} WHERE id = ? AND user_id = ?`)
    .run(id, userId);
  return Number(result.changes || 0);
}

export function getRow(
  db: DatabaseSync,
  table: IntentTable,
  userId: string,
  id: string
): Record<string, unknown> | undefined {
  return db
    .prepare(`SELECT * FROM ${TABLE_SQL[table]} WHERE id = ? AND user_id = ?`)
    .get(id, userId) as Record<string, unknown> | undefined;
}

export function listRows(
  db: DatabaseSync,
  table: IntentTable,
  userId: string,
  options: {
    where?: string;
    params?: unknown[];
    orderBy?: string;
    limit?: number;
  } = {}
): Array<Record<string, unknown>> {
  const where = options.where ? ` AND (${options.where})` : '';
  const orderBy = options.orderBy ? ` ORDER BY ${options.orderBy}` : '';
  const limit = Math.max(1, Math.min(500, options.limit ?? 50));
  return db
    .prepare(
      `SELECT * FROM ${TABLE_SQL[table]} WHERE user_id = ?${where}${orderBy} LIMIT ${limit}`
    )
    .all(userId, ...((options.params || []) as never[])) as Array<Record<string, unknown>>;
}

/**
 * Registra a operação inversa para o intent `undo`.
 * Apenas INSERT/DELETE/UPDATE simples de uma linha.
 */
export function recordUndo(
  db: DatabaseSync,
  userId: string,
  entity: IntentTable,
  operation: 'insert' | 'delete' | 'update',
  entityId: string | null,
  payload: Record<string, unknown> | null
): void {
  insertRow(db, 'undo_log', {
    id: newId('undo'),
    user_id: userId,
    entity,
    operation,
    entity_id: entityId,
    payload: payload ? JSON.stringify(payload) : null,
    created_at: nowIso(),
  });
}

export function pushUndo(
  db: DatabaseSync,
  userId: string,
  entity: IntentTable,
  operation: 'insert' | 'delete' | 'update',
  entityId: string,
  payload: Record<string, unknown> | null = null
): void {
  recordUndo(db, userId, entity, operation, entityId, payload);
}

export function takeLastUndo(
  db: DatabaseSync,
  userId: string
): {
  id: string;
  entity: IntentTable;
  operation: 'insert' | 'delete' | 'update';
  entityId: string | null;
  payload: Record<string, unknown> | null;
} | null {
  const row = db
    .prepare(
      `SELECT * FROM assistant_intent_undo_log WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  db.prepare('DELETE FROM assistant_intent_undo_log WHERE id = ?').run(row.id as string);
  return {
    id: String(row.id),
    entity: String(row.entity) as IntentTable,
    operation: String(row.operation) as 'insert' | 'delete' | 'update',
    entityId: row.entity_id ? String(row.entity_id) : null,
    payload: row.payload ? (JSON.parse(String(row.payload)) as Record<string, unknown>) : null,
  };
}

export function setIntentState(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT INTO assistant_intent_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

export function getIntentState(db: DatabaseSync, key: string): string | null {
  const row = db
    .prepare('SELECT value FROM assistant_intent_state WHERE key = ?')
    .get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}
