/**
 * A3 — Persistência de sessões e histórico do assistente (HUD).
 *
 * Tabelas dedicadas (`assistant_sessions` / `assistant_session_messages`) para
 * não misturar o histórico do HUD com o chat do Studio. Toda leitura é filtrada
 * por `user_id`, e o texto persistido passa pela redação defensiva de segredos.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '../security/redaction.ts';

export type AssistantSessionRole = 'user' | 'assistant';

export interface AssistantSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantSessionMessage {
  id: string;
  sessionId: string;
  role: AssistantSessionRole;
  content: string;
  createdAt: string;
}

export interface AssistantSessionDetail {
  session: AssistantSessionSummary;
  messages: AssistantSessionMessage[];
}

export interface AssistantHistoryItem {
  role: AssistantSessionRole;
  content: string;
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_CONTENT_CHARS = 32_000;
const DEFAULT_TITLE = 'Nova conversa';

export function ensureAssistantSessionsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assistant_session_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_sessions_user_updated
      ON assistant_sessions(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_assistant_session_messages_session_created
      ON assistant_session_messages(session_id, created_at ASC);
  `);
}

/** Aceita apenas ids simples (sem path traversal/HTML) e devolve `null` caso inválido. */
export function normalizeAssistantSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !SESSION_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function deriveAssistantSessionTitle(prompt: string): string {
  const clean = String(prompt || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_TITLE;
  return clean.length > 64 ? `${clean.slice(0, 61).trimEnd()}...` : clean;
}

function normalizeContent(value: unknown): string {
  return redactSecrets(String(value ?? '')).slice(0, MAX_CONTENT_CHARS);
}

function newMessageId(): string {
  try {
    return `amsg_${crypto.randomUUID()}`;
  } catch {
    return `amsg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

interface SessionRow {
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export function recordAssistantTurn(
  db: DatabaseSync,
  input: {
    userId: string;
    sessionId: unknown;
    userPrompt: string;
    assistantReply: string;
    createdAt?: string;
  }
): boolean {
  const sessionId = normalizeAssistantSessionId(input.sessionId);
  if (!sessionId) return false;
  const userId = String(input.userId || 'admin').slice(0, 64);
  const userText = normalizeContent(input.userPrompt);
  const replyText = normalizeContent(input.assistantReply);
  if (!userText && !replyText) return false;
  const createdAt = String(input.createdAt || new Date().toISOString());

  const existing = db
    .prepare('SELECT user_id, title, created_at, updated_at FROM assistant_sessions WHERE id = ?')
    .get(sessionId) as unknown as SessionRow | undefined;

  // A sessão pertence a outro usuário: nunca sobrescreve nem anexa.
  if (existing && existing.user_id !== userId) return false;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (existing) {
      db.prepare('UPDATE assistant_sessions SET updated_at = ? WHERE id = ? AND user_id = ?').run(
        createdAt,
        sessionId,
        userId
      );
    } else {
      db.prepare(
        `INSERT INTO assistant_sessions (id, user_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(sessionId, userId, deriveAssistantSessionTitle(userText), createdAt, createdAt);
    }

    const insertMessage = db.prepare(
      `INSERT INTO assistant_session_messages (id, session_id, user_id, role, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    if (userText) {
      insertMessage.run(newMessageId(), sessionId, userId, 'user', userText, createdAt);
    }
    if (replyText) {
      insertMessage.run(newMessageId(), sessionId, userId, 'assistant', replyText, createdAt);
    }

    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // transação já encerrada
    }
    throw err;
  }
}

export function listAssistantSessions(
  db: DatabaseSync,
  userId: string,
  limit = 30
): AssistantSessionSummary[] {
  const owner = String(userId || 'admin').slice(0, 64);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  const rows = db
    .prepare(
      `SELECT s.id, s.title, s.created_at, s.updated_at,
         (SELECT COUNT(*) FROM assistant_session_messages m WHERE m.session_id = s.id) AS message_count,
         (SELECT m2.content FROM assistant_session_messages m2
            WHERE m2.session_id = s.id ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1) AS last_content
       FROM assistant_sessions s
       WHERE s.user_id = ?
       ORDER BY s.updated_at DESC
       LIMIT ?`
    )
    .all(owner, safeLimit) as Array<{
    id: string;
    title: string;
    created_at: string;
    updated_at: string;
    message_count: number;
    last_content: string | null;
  }>;

  return rows.map((row) => ({
    id: String(row.id),
    title: String(row.title || DEFAULT_TITLE),
    messageCount: Number(row.message_count || 0),
    lastMessagePreview: String(row.last_content || '').slice(0, 140),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));
}

export function getAssistantSession(
  db: DatabaseSync,
  userId: string,
  sessionId: unknown,
  messageLimit = 200
): AssistantSessionDetail | null {
  const id = normalizeAssistantSessionId(sessionId);
  if (!id) return null;
  const owner = String(userId || 'admin').slice(0, 64);
  const session = db
    .prepare('SELECT id, title, created_at, updated_at FROM assistant_sessions WHERE id = ? AND user_id = ?')
    .get(id, owner) as
    | { id: string; title: string; created_at: string; updated_at: string }
    | undefined;
  if (!session) return null;

  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(messageLimit) || 200)));
  const rows = db
    .prepare(
      `SELECT id, session_id, role, content, created_at
       FROM assistant_session_messages
       WHERE session_id = ? AND user_id = ?
       ORDER BY created_at ASC, rowid ASC
       LIMIT ?`
    )
    .all(id, owner, safeLimit) as Array<{
    id: string;
    session_id: string;
    role: string;
    content: string;
    created_at: string;
  }>;

  const messages: AssistantSessionMessage[] = rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content),
    createdAt: String(row.created_at),
  }));

  return {
    session: {
      id: String(session.id),
      title: String(session.title || DEFAULT_TITLE),
      messageCount: messages.length,
      lastMessagePreview: messages[messages.length - 1]?.content.slice(0, 140) || '',
      createdAt: String(session.created_at),
      updatedAt: String(session.updated_at),
    },
    messages,
  };
}

export function deleteAssistantSession(
  db: DatabaseSync,
  userId: string,
  sessionId: unknown
): boolean {
  const id = normalizeAssistantSessionId(sessionId);
  if (!id) return false;
  const owner = String(userId || 'admin').slice(0, 64);

  db.exec('BEGIN IMMEDIATE');
  try {
    const owned = db
      .prepare('SELECT 1 AS ok FROM assistant_sessions WHERE id = ? AND user_id = ?')
      .get(id, owner) as { ok: number } | undefined;
    if (!owned) {
      db.exec('ROLLBACK');
      return false;
    }
    db.prepare('DELETE FROM assistant_session_messages WHERE session_id = ? AND user_id = ?').run(id, owner);
    db.prepare('DELETE FROM assistant_sessions WHERE id = ? AND user_id = ?').run(id, owner);
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // transação já encerrada
    }
    throw err;
  }
}

/**
 * Histórico em formato aceito por `generateAssistantReply`/`runHybridInference`.
 * Devolve as últimas `maxMessages` mensagens em ordem cronológica.
 */
export function loadAssistantHistory(
  db: DatabaseSync,
  userId: string,
  sessionId: unknown,
  maxMessages = 16
): AssistantHistoryItem[] {
  const id = normalizeAssistantSessionId(sessionId);
  if (!id) return [];
  const owner = String(userId || 'admin').slice(0, 64);
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(maxMessages) || 16)));
  const rows = db
    .prepare(
      `SELECT role, content FROM assistant_session_messages
       WHERE session_id = ? AND user_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(id, owner, safeLimit) as Array<{ role: string; content: string }>;

  return rows
    .reverse()
    .map((row) => ({
      role: row.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: String(row.content),
    }))
    .filter((item) => item.content.trim().length > 0);
}

/** Extrai o texto exibível de um payload do pipeline (reply/cards/lições/etc.). */
export function extractAssistantReplyText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  const reply = typeof record.reply === 'string' ? record.reply.trim() : '';
  if (reply) return reply;

  const disambiguation = record.disambiguation as { questionPt?: unknown } | undefined;
  if (typeof disambiguation?.questionPt === 'string' && disambiguation.questionPt.trim()) {
    return disambiguation.questionPt.trim();
  }

  const card = record.card as { title?: unknown; summary?: unknown } | undefined;
  if (card && (card.title || card.summary)) {
    return [card.title, card.summary]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .join('. ')
      .trim();
  }

  const dashboard = record.genUiDashboard as { title?: unknown; rowCount?: unknown } | undefined;
  if (dashboard?.title) {
    return `Dashboard ${String(dashboard.title)} com ${Number(dashboard.rowCount) || 0} linhas.`;
  }

  const lesson = record.professorLesson as
    | { topic?: unknown; scaffoldingSteps?: unknown[] }
    | undefined;
  if (lesson?.topic) {
    const step = Array.isArray(lesson.scaffoldingSteps)
      ? lesson.scaffoldingSteps.find((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : '';
    return step || `Aula sobre ${String(lesson.topic)}.`;
  }

  const approval = record.pendingApproval as { dryRunPreviewPt?: unknown } | undefined;
  if (typeof approval?.dryRunPreviewPt === 'string' && approval.dryRunPreviewPt.trim()) {
    return approval.dryRunPreviewPt.trim();
  }

  return '';
}
