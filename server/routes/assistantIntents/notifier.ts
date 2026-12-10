/**
 * Despachante de notificações do assistente pessoal.
 *
 * As intenções pessoais gravam lembretes, alarmes, contas, medicação, hábitos,
 * cartões de revisão, compromissos e alertas de preço em tabelas próprias. Até
 * aqui ninguém lia essas tabelas: os dados existiam, mas nunca viravam aviso.
 *
 * Este módulo fecha o ciclo. A cada tick ele:
 * 1. varre as tabelas `assistant_intent_*` procurando itens vencidos;
 * 2. grava uma linha idempotente em `assistant_intent_notifications`
 *    (a chave `dedupe_key` impede notificação repetida);
 * 3. atualiza o estado da origem (lembrete recorrente reagenda; os demais
 *    continuam como estão);
 * 4. publica `assistant_notification` no WebSocket para o HUD tocar na hora.
 *
 * Nada aqui simula envio externo: se um canal não estiver configurado, o aviso
 * fica no app e é listado via API.
 */
import type { DatabaseSync } from 'node:sqlite';
import { broadcastRealtimeEvent } from '../../state/telemetryLogger.ts';
import { getIntentState, newId, nowIso, setIntentState } from './dbHelpers.ts';
import { ensureAssistantIntentSchema } from './schema.ts';
import { getMarketQuote } from './info.ts';

export interface IntentNotification {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  source_type: string | null;
  source_id: string | null;
  dedupe_key: string | null;
  status: string;
  scheduled_for: string | null;
  created_at: string;
  delivered_at: string | null;
}

interface NotificationCandidate {
  userId: string;
  kind: string;
  title: string;
  body: string;
  sourceType: string;
  sourceId: string;
  dedupeKey: string;
  scheduledFor: string | null;
}

export interface IntentNotificationTickResult {
  created: IntentNotification[];
  scanned: number;
  checkedMarketAlerts: number;
}

const WEEKDAYS_PT = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'] as const;
const ALARM_FRESHNESS_MS = 5 * 60_000;
const EVENT_LOOKAHEAD_MS = 30 * 60_000;
const APPOINTMENT_LOOKAHEAD_MS = 24 * 60 * 60_000;
const MARKET_ALERT_MIN_INTERVAL_MS = 5 * 60_000;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseIso(raw: unknown): Date | null {
  if (!raw) return null;
  const value = new Date(String(raw));
  return Number.isNaN(value.getTime()) ? null : value;
}

function truncate(value: string, max: number): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function parseAlarmTime(raw: unknown): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

function alarmOccurrence(now: Date, time: string): Date | null {
  const parsed = parseAlarmTime(time);
  if (!parsed) return null;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.hours, parsed.minutes, 0, 0);
}

/** Calcula a próxima ocorrência de um lembrete recorrente. */
export function nextRecurrenceDate(from: Date, recurrence: string | null): Date | null {
  const value = String(recurrence || '').trim().toLowerCase();
  if (!value) return null;
  if (value === 'daily') return new Date(from.getTime() + 86_400_000);
  if (value === 'weekly') return new Date(from.getTime() + 7 * 86_400_000);
  if (value === 'monthly') {
    const next = new Date(from);
    next.setMonth(next.getMonth() + 1);
    return next;
  }
  const everyHours = /^every_(\d+)_hours?$/.exec(value);
  if (everyHours) return new Date(from.getTime() + Number(everyHours[1]) * 3_600_000);
  const everyDays = /^every_(\d+)_days?$/.exec(value);
  if (everyDays) return new Date(from.getTime() + Number(everyDays[1]) * 86_400_000);
  const everyWeeks = /^every_(\d+)_weeks?$/.exec(value);
  if (everyWeeks) return new Date(from.getTime() + Number(everyWeeks[1]) * 7 * 86_400_000);
  return null;
}

/**
 * Horários de medicação aceitos:
 * - `daily@08:00,20:00`
 * - `every_8_hours`
 */
function medicationTimes(schedule: unknown, now: Date): Array<{ label: string; occurrence: Date | null }> {
  const value = String(schedule || '').trim().toLowerCase();
  if (!value) return [];
  if (value.startsWith('daily@')) {
    return value
      .slice('daily@'.length)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => ({
        label: item,
        occurrence: alarmOccurrence(now, item),
      }))
      .filter((item) => item.occurrence !== null) as Array<{ label: string; occurrence: Date }>;
  }
  const everyHours = /^every_(\d+)_hours?$/.exec(value);
  if (everyHours) {
    const step = Math.max(1, Number(everyHours[1]));
    const slots: Array<{ label: string; occurrence: Date }> = [];
    for (let hour = 0; hour < 24; hour += step) {
      const label = `${pad(hour)}:00`;
      slots.push({ label, occurrence: alarmOccurrence(now, label)! });
    }
    return slots;
  }
  return [];
}

function collectReminderCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const rows = db
    .prepare(
      `SELECT id, user_id, task, due_at, recurrence, status
       FROM assistant_intent_reminders
       WHERE status = 'pending' AND due_at IS NOT NULL AND due_at <= ?
       ORDER BY due_at ASC
       LIMIT 200`
    )
    .all(now.toISOString()) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    userId: String(row.user_id),
    kind: 'reminder',
    title: 'Lembrete',
    body: truncate(String(row.task || 'Lembrete'), 300),
    sourceType: 'reminders',
    sourceId: String(row.id),
    dedupeKey: `reminder:${row.id}:${row.due_at}`,
    scheduledFor: row.due_at ? String(row.due_at) : null,
  }));
}

function collectAlarmCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const rows = db
    .prepare(
      `SELECT id, user_id, time, label, days
       FROM assistant_intent_alarms
       WHERE enabled = 1
       LIMIT 200`
    )
    .all() as Array<Record<string, unknown>>;
  const candidates: NotificationCandidate[] = [];
  for (const row of rows) {
    const days = String(row.days || '')
      .split(',')
      .map((day) => day.trim())
      .filter(Boolean);
    const weekday = WEEKDAYS_PT[now.getDay()];
    if (days.length > 0 && !days.includes(weekday)) continue;
    const occurrence = alarmOccurrence(now, String(row.time || ''));
    if (!occurrence) continue;
    const delta = now.getTime() - occurrence.getTime();
    if (delta < 0 || delta > ALARM_FRESHNESS_MS) continue;
    const label = String(row.label || '').trim();
    candidates.push({
      userId: String(row.user_id),
      kind: 'alarm',
      title: 'Alarme',
      body: label && label !== 'Alarme' ? `${label} — ${row.time}` : `Alarme das ${row.time}`,
      sourceType: 'alarms',
      sourceId: String(row.id),
      dedupeKey: `alarm:${row.id}:${localDateKey(now)}`,
      scheduledFor: occurrence.toISOString(),
    });
  }
  return candidates;
}

function collectBillCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const rows = db
    .prepare(
      `SELECT id, user_id, name, amount, currency, due_date
       FROM assistant_intent_bills
       WHERE status = 'pending' AND due_date IS NOT NULL
       LIMIT 200`
    )
    .all() as Array<Record<string, unknown>>;
  const candidates: NotificationCandidate[] = [];
  for (const row of rows) {
    const due = parseIso(row.due_date);
    if (!due) continue;
    const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
    const daysUntil = Math.round((dueDay - todayStart) / 86_400_000);
    if (daysUntil > 3) continue;
    const amount = Number(row.amount);
    const amountLabel = Number.isFinite(amount) && amount > 0
      ? ` (${amount.toLocaleString('pt-BR', { style: 'currency', currency: String(row.currency || 'BRL') })})`
      : '';
    const when =
      daysUntil < 0
        ? `venceu há ${Math.abs(daysUntil)} dia(s)`
        : daysUntil === 0
          ? 'vence hoje'
          : `vence em ${daysUntil} dia(s)`;
    candidates.push({
      userId: String(row.user_id),
      kind: 'bill',
      title: 'Conta a pagar',
      body: `${row.name}${amountLabel} ${when}.`,
      sourceType: 'bills',
      sourceId: String(row.id),
      dedupeKey: `bill:${row.id}:${localDateKey(now)}`,
      scheduledFor: due.toISOString(),
    });
  }
  return candidates;
}

function collectMedicationCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const rows = db
    .prepare(
      `SELECT id, user_id, name, dosage, schedule
       FROM assistant_intent_medications
       WHERE active = 1 AND schedule IS NOT NULL
       LIMIT 200`
    )
    .all() as Array<Record<string, unknown>>;
  const candidates: NotificationCandidate[] = [];
  const takenStmt = db.prepare(
    `SELECT taken_at FROM assistant_intent_medication_logs
     WHERE user_id = ? AND medication_name = ? AND taken_at >= ?
     LIMIT 1`
  );
  const todayKey = localDateKey(now);
  for (const row of rows) {
    for (const slot of medicationTimes(row.schedule, now)) {
      const delta = now.getTime() - slot.occurrence.getTime();
      if (delta < 0 || delta > ALARM_FRESHNESS_MS) continue;
      const windowStart = new Date(slot.occurrence.getTime() - 60 * 60_000).toISOString();
      const taken = takenStmt.get(String(row.user_id), String(row.name), windowStart) as
        | { taken_at?: string }
        | undefined;
      if (taken?.taken_at) continue;
      candidates.push({
        userId: String(row.user_id),
        kind: 'medication',
        title: 'Hora da medicação',
        body: `${row.name}${row.dosage ? ` (${row.dosage})` : ''} — dose das ${slot.label}.`,
        sourceType: 'medications',
        sourceId: String(row.id),
        dedupeKey: `medication:${row.id}:${todayKey}:${slot.label}`,
        scheduledFor: slot.occurrence.toISOString(),
      });
    }
  }
  return candidates;
}

function collectHabitCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  // Cutucada diária a partir das 9h, uma vez por dia e só para hábitos que já
  // existiam ontem (evita avisar no mesmo instante em que o hábito é criado).
  if (now.getHours() < 9) return [];
  const todayKey = localDateKey(now);
  const rows = db
    .prepare(
      `SELECT id, user_id, name, last_done_at, streak, created_at
       FROM assistant_intent_habits
       LIMIT 200`
    )
    .all() as Array<Record<string, unknown>>;
  const candidates: NotificationCandidate[] = [];
  for (const row of rows) {
    const created = parseIso(row.created_at);
    if (created && localDateKey(created) === todayKey) continue;
    const lastDone = parseIso(row.last_done_at);
    if (lastDone && localDateKey(lastDone) === todayKey) continue;
    const streak = Number(row.streak) || 0;
    candidates.push({
      userId: String(row.user_id),
      kind: 'habit',
      title: 'Hábito pendente',
      body: streak > 0
        ? `${row.name} ainda não foi marcado hoje. Sequência atual: ${streak} dia(s).`
        : `${row.name} ainda não foi marcado hoje.`,
      sourceType: 'habits',
      sourceId: String(row.id),
      dedupeKey: `habit:${row.id}:${todayKey}`,
      scheduledFor: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0).toISOString(),
    });
  }
  return candidates;
}

function collectReviewCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const todayKey = localDateKey(now);
  const rows = db
    .prepare(
      `SELECT id, user_id, deck
       FROM assistant_intent_spaced_cards
       WHERE due_at <= ?
       LIMIT 500`
    )
    .all(now.toISOString()) as Array<Record<string, unknown>>;
  const grouped = new Map<string, { userId: string; deck: string; ids: string[] }>();
  for (const row of rows) {
    const key = `${row.user_id}:${row.deck}`;
    const entry = grouped.get(key) || { userId: String(row.user_id), deck: String(row.deck || 'Geral'), ids: [] };
    entry.ids.push(String(row.id));
    grouped.set(key, entry);
  }
  return Array.from(grouped.values()).map((group) => ({
    userId: group.userId,
    kind: 'review',
    title: 'Revisão espaçada',
    body: `${group.ids.length} cartão(ões) do baralho "${group.deck}" estão na hora de revisar.`,
    sourceType: 'spaced_cards',
    sourceId: group.ids[0],
    dedupeKey: `review:${group.userId}:${group.deck}:${todayKey}`,
    scheduledFor: now.toISOString(),
  }));
}

function collectAppointmentCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const limitIso = new Date(now.getTime() + APPOINTMENT_LOOKAHEAD_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT id, user_id, specialty, doctor_or_clinic, starts_at
       FROM assistant_intent_appointments
       WHERE status = 'scheduled' AND starts_at IS NOT NULL AND starts_at > ? AND starts_at <= ?
       LIMIT 100`
    )
    .all(now.toISOString(), limitIso) as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const starts = parseIso(row.starts_at)!;
    const parts = [row.specialty, row.doctor_or_clinic].filter(Boolean).join(' — ');
    return {
      userId: String(row.user_id),
      kind: 'appointment',
      title: 'Consulta se aproximando',
      body: `${parts || 'Consulta'} em ${starts.toLocaleString('pt-BR')}.`,
      sourceType: 'appointments',
      sourceId: String(row.id),
      dedupeKey: `appointment:${row.id}:${localDateKey(starts)}`,
      scheduledFor: starts.toISOString(),
    };
  });
}

function collectEventCandidates(db: DatabaseSync, now: Date): NotificationCandidate[] {
  const limitIso = new Date(now.getTime() + EVENT_LOOKAHEAD_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT id, user_id, title, starts_at
       FROM assistant_intent_events
       WHERE status = 'confirmed' AND starts_at > ? AND starts_at <= ?
       LIMIT 100`
    )
    .all(now.toISOString(), limitIso) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    userId: String(row.user_id),
    kind: 'event',
    title: 'Compromisso em breve',
    body: `${row.title} começa às ${new Date(String(row.starts_at)).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    })}.`,
    sourceType: 'events',
    sourceId: String(row.id),
    dedupeKey: `event:${row.id}:${row.starts_at}`,
    scheduledFor: String(row.starts_at),
  }));
}

/** Alertas de preço exigem rede; por isso ficam separados e com throttle. */
async function collectMarketAlertCandidates(
  db: DatabaseSync,
  now: Date
): Promise<NotificationCandidate[]> {
  const rows = db
    .prepare(
      `SELECT id, user_id, asset, condition, target_value
       FROM assistant_intent_market_alerts
       WHERE status = 'active' AND target_value IS NOT NULL
       LIMIT 50`
    )
    .all() as Array<Record<string, unknown>>;
  const candidates: NotificationCandidate[] = [];
  for (const row of rows) {
    const target = Number(row.target_value);
    if (!Number.isFinite(target) || target <= 0) continue;
    let quote;
    try {
      quote = await getMarketQuote(String(row.asset || ''));
    } catch {
      continue;
    }
    if (!quote) continue;
    const triggered =
      String(row.condition || '').toLowerCase().includes('abaixo')
        ? quote.price <= target
        : quote.price >= target;
    if (!triggered) continue;
    candidates.push({
      userId: String(row.user_id),
      kind: 'market_alert',
      title: 'Alerta de preço',
      body: `${quote.label || quote.asset} está em ${quote.price.toLocaleString('pt-BR', {
        style: 'currency',
        currency: quote.currency || 'BRL',
      })} (${row.condition} ${target.toLocaleString('pt-BR', {
        style: 'currency',
        currency: quote.currency || 'BRL',
      })}).`,
      sourceType: 'market_alerts',
      sourceId: String(row.id),
      dedupeKey: `market:${row.id}:${localDateKey(now)}`,
      scheduledFor: now.toISOString(),
    });
    db.prepare(`UPDATE assistant_intent_market_alerts SET status = 'triggered' WHERE id = ? AND user_id = ?`).run(
      String(row.id),
      String(row.user_id)
    );
  }
  return candidates;
}

function insertCandidate(db: DatabaseSync, candidate: NotificationCandidate, now: Date): IntentNotification | null {
  const id = newId('ntf');
  const createdAt = now.toISOString();
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO assistant_intent_notifications
         (id, user_id, kind, title, body, source_type, source_id, dedupe_key, status, scheduled_for, created_at, delivered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?, NULL)`
    )
    .run(
      id,
      candidate.userId,
      candidate.kind,
      candidate.title,
      candidate.body,
      candidate.sourceType,
      candidate.sourceId,
      candidate.dedupeKey,
      candidate.scheduledFor,
      createdAt
    );
  if (Number(result.changes || 0) === 0) return null;
  return {
    id,
    user_id: candidate.userId,
    kind: candidate.kind,
    title: candidate.title,
    body: candidate.body,
    source_type: candidate.sourceType,
    source_id: candidate.sourceId,
    dedupe_key: candidate.dedupeKey,
    status: 'unread',
    scheduled_for: candidate.scheduledFor,
    created_at: createdAt,
    delivered_at: null,
  };
}

/**
 * Avança a origem depois que a notificação entra de verdade.
 * Lembretes recorrentes são reagendados; os demais são marcados como feitos.
 */
function advanceSource(db: DatabaseSync, candidate: NotificationCandidate, now: Date): void {
  if (candidate.sourceType !== 'reminders') return;
  const row = db
    .prepare(`SELECT id, user_id, due_at, recurrence FROM assistant_intent_reminders WHERE id = ? AND user_id = ?`)
    .get(candidate.sourceId, candidate.userId) as
    | { id: string; user_id: string; due_at: string | null; recurrence: string | null }
    | undefined;
  if (!row) return;
  const due = parseIso(row.due_at);
  const next = due ? nextRecurrenceDate(due, row.recurrence) : null;
  if (next) {
    db.prepare(
      `UPDATE assistant_intent_reminders SET due_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`
    ).run(next.toISOString(), now.toISOString(), row.id, row.user_id);
    return;
  }
  db.prepare(
    `UPDATE assistant_intent_reminders SET status = 'done', updated_at = ? WHERE id = ? AND user_id = ?`
  ).run(now.toISOString(), row.id, row.user_id);
}

export function collectIntentNotificationCandidates(db: DatabaseSync, now = new Date()): NotificationCandidate[] {
  ensureAssistantIntentSchema(db);
  return [
    ...collectReminderCandidates(db, now),
    ...collectAlarmCandidates(db, now),
    ...collectBillCandidates(db, now),
    ...collectMedicationCandidates(db, now),
    ...collectHabitCandidates(db, now),
    ...collectReviewCandidates(db, now),
    ...collectAppointmentCandidates(db, now),
    ...collectEventCandidates(db, now),
  ];
}

/**
 * Executa um ciclo completo. `checkMarketAlerts` fica desligado em testes para
 * não depender de rede; o servidor liga por padrão.
 */
export async function runIntentNotificationTick(
  db: DatabaseSync,
  options: { now?: Date; checkMarketAlerts?: boolean; broadcast?: boolean } = {}
): Promise<IntentNotificationTickResult> {
  const now = options.now || new Date();
  ensureAssistantIntentSchema(db);

  let candidates = collectIntentNotificationCandidates(db, now);
  let checkedMarketAlerts = 0;
  if (options.checkMarketAlerts) {
    const lastCheck = Date.parse(getIntentState(db, 'market_alerts_last_check') || '');
    const canCheck = !Number.isFinite(lastCheck) || now.getTime() - lastCheck >= MARKET_ALERT_MIN_INTERVAL_MS;
    if (canCheck) {
      candidates = candidates.concat(await collectMarketAlertCandidates(db, now));
      setIntentState(db, 'market_alerts_last_check', now.toISOString());
      checkedMarketAlerts = 1;
    }
  }

  const created: IntentNotification[] = [];
  for (const candidate of candidates) {
    const notification = insertCandidate(db, candidate, now);
    if (!notification) continue;
    created.push(notification);
    advanceSource(db, candidate, now);
    if (options.broadcast !== false) {
      broadcastRealtimeEvent('assistant_notification', notification);
    }
  }
  return { created, scanned: candidates.length, checkedMarketAlerts };
}

export function listIntentNotifications(
  db: DatabaseSync,
  userId: string,
  options: { status?: string; limit?: number } = {}
): IntentNotification[] {
  ensureAssistantIntentSchema(db);
  const status = String(options.status || 'unread');
  const limit = Math.max(1, Math.min(200, options.limit ?? 50));
  if (status === 'all') {
    return db
      .prepare(
        `SELECT * FROM assistant_intent_notifications
         WHERE user_id = ? ORDER BY created_at DESC LIMIT ${limit}`
      )
      .all(userId) as unknown as IntentNotification[];
  }
  return db
    .prepare(
      `SELECT * FROM assistant_intent_notifications
       WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT ${limit}`
    )
    .all(userId, status) as unknown as IntentNotification[];
}

export function ackIntentNotification(db: DatabaseSync, userId: string, id: string): boolean {
  ensureAssistantIntentSchema(db);
  const result = db
    .prepare(
      `UPDATE assistant_intent_notifications
       SET status = 'read', delivered_at = ?
       WHERE id = ? AND user_id = ? AND status = 'unread'`
    )
    .run(nowIso(), id, userId);
  return Number(result.changes || 0) > 0;
}

export function ackAllIntentNotifications(db: DatabaseSync, userId: string): number {
  ensureAssistantIntentSchema(db);
  const result = db
    .prepare(
      `UPDATE assistant_intent_notifications
       SET status = 'read', delivered_at = ?
       WHERE user_id = ? AND status = 'unread'`
    )
    .run(nowIso(), userId);
  return Number(result.changes || 0);
}

/**
 * Liga o relógio. O timer é `unref()` para não segurar scripts/testes.
 */
export function startAssistantNotificationScheduler(options: {
  db: DatabaseSync;
  intervalMs?: number;
  checkMarketAlerts?: boolean;
}): () => void {
  const intervalMs = Math.max(15_000, Number(options.intervalMs) || 60_000);
  const timer = setInterval(() => {
    void runIntentNotificationTick(options.db, {
      checkMarketAlerts: options.checkMarketAlerts !== false,
    }).catch(() => {
      // Notificação nunca derruba o servidor.
    });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
