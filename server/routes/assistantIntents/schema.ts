import type { DatabaseSync } from 'node:sqlite';

/**
 * Persistência das intenções pessoais do assistente.
 *
 * Todas as tabelas são prefixadas com `assistant_intent_` para não colidir com
 * as estruturas do Chat/Studio. `user_id` isola os dados por conta.
 */
export const INTENT_TABLES = [
  'expenses',
  'income',
  'bills',
  'health_metrics',
  'habits',
  'habit_logs',
  'medications',
  'medication_logs',
  'reminders',
  'alarms',
  'events',
  'tasks',
  'notes',
  'pantry',
  'places',
  'location_reminders',
  'study_plans',
  'study_logs',
  'spaced_cards',
  'appointments',
  'market_alerts',
  'portfolio',
  'memory',
  'bookings',
  'messages_log',
  'pending_actions',
  'notifications',
  'undo_log',
] as const;

export type IntentTable = (typeof INTENT_TABLES)[number];

const ensuredDatabases = new WeakSet<object>();

export function ensureAssistantIntentSchema(db: DatabaseSync): void {
  if (ensuredDatabases.has(db as unknown as object)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_intent_expenses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'BRL',
      category TEXT NOT NULL DEFAULT 'geral',
      payment_method TEXT,
      merchant TEXT,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_expenses_user_date
      ON assistant_intent_expenses(user_id, occurred_at DESC);

    CREATE TABLE IF NOT EXISTS assistant_intent_income (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'BRL',
      source TEXT,
      category TEXT NOT NULL DEFAULT 'geral',
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_bills (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      amount REAL,
      currency TEXT NOT NULL DEFAULT 'BRL',
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_health_metrics (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      metric_type TEXT NOT NULL,
      value REAL,
      unit TEXT,
      severity TEXT,
      notes TEXT,
      recorded_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_health_user_date
      ON assistant_intent_health_metrics(user_id, recorded_at DESC);

    CREATE TABLE IF NOT EXISTS assistant_intent_habits (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      last_done_at TEXT,
      streak INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_habit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      habit_name TEXT NOT NULL,
      done_on TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, habit_name, done_on)
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_medications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      dosage TEXT,
      schedule TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_medication_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      medication_name TEXT NOT NULL,
      dosage TEXT,
      taken_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      task TEXT NOT NULL,
      due_at TEXT,
      recurrence TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_alarms (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      time TEXT NOT NULL,
      label TEXT,
      days TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      duration_min INTEGER,
      attendees TEXT,
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      list_name TEXT NOT NULL DEFAULT 'Geral',
      status TEXT NOT NULL DEFAULT 'pending',
      priority TEXT NOT NULL DEFAULT 'normal',
      due_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_notes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      tags TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_pantry (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      item TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, item)
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_places (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      address TEXT,
      category TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, label)
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_location_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      task TEXT NOT NULL,
      place TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'arrival',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_study_plans (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subjects TEXT NOT NULL,
      timeframe TEXT,
      daily_hours REAL,
      goal TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_study_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject TEXT,
      topic TEXT,
      minutes INTEGER,
      questions_solved INTEGER,
      notes TEXT,
      studied_on TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_spaced_cards (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      deck TEXT NOT NULL DEFAULT 'Geral',
      term TEXT NOT NULL,
      definition TEXT NOT NULL,
      due_at TEXT NOT NULL,
      interval_days INTEGER NOT NULL DEFAULT 1,
      ease REAL NOT NULL DEFAULT 2.5,
      reviews INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_appointments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      specialty TEXT,
      doctor_or_clinic TEXT,
      starts_at TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_market_alerts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      condition TEXT NOT NULL,
      target_value REAL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_portfolio (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      quantity REAL NOT NULL,
      price REAL NOT NULL,
      operation TEXT NOT NULL DEFAULT 'buy',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_memory (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'global',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, key)
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_bookings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      booking_type TEXT,
      reference TEXT,
      provider TEXT,
      starts_at TEXT,
      details TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_messages_log (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      recipient TEXT,
      body TEXT,
      status TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_pending_actions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      source_type TEXT,
      source_id TEXT,
      dedupe_key TEXT,
      status TEXT NOT NULL DEFAULT 'unread',
      scheduled_for TEXT,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      UNIQUE(user_id, dedupe_key)
    );

    CREATE INDEX IF NOT EXISTS idx_intent_notifications_user
      ON assistant_intent_notifications (user_id, status, created_at);

    CREATE TABLE IF NOT EXISTS assistant_intent_undo_log (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entity TEXT NOT NULL,
      operation TEXT NOT NULL,
      entity_id TEXT,
      payload TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assistant_intent_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  ensuredDatabases.add(db as unknown as object);
}
