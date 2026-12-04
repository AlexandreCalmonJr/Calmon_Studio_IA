/**
 * Sumarização de memória longa.
 *
 * O contexto imediato do LLM continua sendo a janela recente. Este módulo cria
 * um resumo durável por sessão (pedidos, respostas-chave e termos frequentes)
 * para dar continuidade entre turnos longos e sobreviver a reinícios. A
 * persistência é opcional: sem store, opera em memória.
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { nowIso } from '../state/serverState.ts';

export interface SummaryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface SessionSummary {
  sessionId: string;
  userId: string;
  summary: string;
  turnCount: number;
  updatedAt: string;
}

const TABLE = 'control_plane_session_summaries';
const cache = new Map<string, SessionSummary>();
let attachedStore: LocalSqliteBrainStore | null = null;

function key(userId: string, sessionId: string): string {
  return `${userId}:${sessionId}`;
}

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
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      turn_count INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_${TABLE}_user ON ${TABLE} (user_id, updated_at);
  `);
}

function rowToSummary(row: Record<string, unknown>): SessionSummary {
  return {
    sessionId: String(row.session_id || ''),
    userId: String(row.user_id || ''),
    summary: String(row.summary || ''),
    turnCount: Number(row.turn_count || 0),
    updatedAt: String(row.updated_at || ''),
  };
}

function firstSentence(text: string, max = 140): string {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const sentence = clean.split(/(?<=[.!?])\s+/)[0] || clean;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

const STOPWORDS = new Set([
  'para', 'pelo', 'pela', 'como', 'mais', 'menos', 'isso', 'esta', 'este', 'essa', 'esse',
  'aqui', 'onde', 'quando', 'porque', 'sobre', 'entre', 'depois', 'antes', 'agora',
  'você', 'voce', 'pode', 'quero', 'fazer', 'tenho', 'está', 'esta', 'ser', 'são', 'sao',
  'uma', 'um', 'dos', 'das', 'com', 'sem', 'que', 'não', 'nao', 'por', 'mas', 'seu',
  'sua', 'meu', 'minha', 'the', 'and', 'for', 'with', 'this', 'that',
]);

function topKeywords(turns: SummaryTurn[], limit = 8): string[] {
  const counts = new Map<string, number>();
  for (const turn of turns) {
    for (const word of String(turn.content || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []) {
      if (STOPWORDS.has(word)) continue;
      counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}

/** Resumo determinístico, curto e sem chamada de modelo. */
export function summarizeTurns(turns: SummaryTurn[]): string {
  const clean = (Array.isArray(turns) ? turns : [])
    .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant'))
    .map((turn) => ({ role: turn.role, content: String(turn.content || '').trim() }))
    .filter((turn) => turn.content.length > 0);

  if (clean.length === 0) return '';

  const userTurns = clean.filter((turn) => turn.role === 'user');
  const assistantTurns = clean.filter((turn) => turn.role === 'assistant');
  const requests = userTurns
    .slice(-6)
    .map((turn) => firstSentence(turn.content, 110))
    .filter(Boolean);
  const answers = assistantTurns
    .slice(-4)
    .map((turn) => firstSentence(turn.content, 110))
    .filter(Boolean);
  const keywords = topKeywords(clean);
  const last = clean[clean.length - 1];

  return [
    `Sessão com ${clean.length} turno(s).`,
    requests.length ? `Pedidos recentes: ${requests.join(' | ')}.` : '',
    answers.length ? `Respostas-chave: ${answers.join(' | ')}.` : '',
    keywords.length ? `Termos frequentes: ${keywords.join(', ')}.` : '',
    last ? `Último turno (${last.role}): ${firstSentence(last.content, 140)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function attachSummaryStore(store: LocalSqliteBrainStore | null): void {
  attachedStore = store;
  if (!store) return;
  ensureSchema();
  // Hidrata o cache com os resumos mais recentes para leitura quente.
  const db = database();
  if (!db) return;
  try {
    const rows = db
      .prepare(`SELECT * FROM ${TABLE} ORDER BY updated_at DESC LIMIT 200`)
      .all() as Record<string, unknown>[];
    for (const row of rows) {
      const summary = rowToSummary(row);
      cache.set(key(summary.userId, summary.sessionId), summary);
    }
  } catch {
    // Cache é otimização.
  }
}

export function detachSummaryStore(): void {
  attachedStore = null;
}

export function resetMemorySummarizer(): void {
  cache.clear();
}

export function isSummaryPersistenceEnabled(): boolean {
  return Boolean(database());
}

export function getSessionSummary(userId: string, sessionId: string): SessionSummary | null {
  if (!userId || !sessionId) return null;
  const cached = cache.get(key(userId, sessionId));
  if (cached) return cached;
  const db = database();
  if (!db) return null;
  try {
    const row = db
      .prepare(`SELECT * FROM ${TABLE} WHERE user_id = ? AND session_id = ?`)
      .get(userId, sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const summary = rowToSummary(row);
    cache.set(key(userId, sessionId), summary);
    return summary;
  } catch {
    return null;
  }
}

export function saveSessionSummary(record: {
  userId: string;
  sessionId: string;
  summary: string;
  turnCount: number;
  updatedAt?: string;
}): SessionSummary {
  const summary: SessionSummary = {
    userId: record.userId,
    sessionId: record.sessionId,
    summary: String(record.summary || '').slice(0, 4_000),
    turnCount: Math.max(0, Number(record.turnCount) || 0),
    updatedAt: record.updatedAt || nowIso(),
  };
  cache.set(key(summary.userId, summary.sessionId), summary);

  const db = database();
  if (db) {
    try {
      db.prepare(
        `INSERT INTO ${TABLE} (session_id, user_id, summary, turn_count, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           user_id = excluded.user_id,
           summary = excluded.summary,
           turn_count = excluded.turn_count,
           updated_at = excluded.updated_at`
      ).run(summary.sessionId, summary.userId, summary.summary, summary.turnCount, summary.updatedAt);
    } catch {
      // Memória em cache continua válida para o turno.
    }
  }
  return summary;
}

export function deleteSessionSummary(userId: string, sessionId: string): boolean {
  const existed = cache.delete(key(userId, sessionId));
  const db = database();
  if (db) {
    try {
      db.prepare(`DELETE FROM ${TABLE} WHERE user_id = ? AND session_id = ?`).run(userId, sessionId);
    } catch {
      // best-effort
    }
  }
  return existed;
}

export function listSessionSummaries(userId: string, limit = 20): SessionSummary[] {
  const normalizedLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  const db = database();
  if (db) {
    try {
      const rows = db
        .prepare(`SELECT * FROM ${TABLE} WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`)
        .all(userId, normalizedLimit) as Record<string, unknown>[];
      return rows.map(rowToSummary);
    } catch {
      // cai para o cache
    }
  }
  return [...cache.values()]
    .filter((summary) => summary.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, normalizedLimit);
}

/**
 * Sumariza e persiste quando há massa crítica de turnos. Retorna o resumo
 * existente quando ainda não vale a pena recalcular.
 */
export function summarizeSession(input: {
  userId: string;
  sessionId: string;
  turns: SummaryTurn[];
  minTurns?: number;
  force?: boolean;
}): SessionSummary | null {
  const minTurns = Math.max(2, Number(input.minTurns) || 6);
  const turns = Array.isArray(input.turns) ? input.turns : [];
  const existing = getSessionSummary(input.userId, input.sessionId);
  if (!input.force && turns.length < minTurns) return existing;

  const summary = summarizeTurns(turns);
  if (!summary) return existing;

  return saveSessionSummary({
    userId: input.userId,
    sessionId: input.sessionId,
    summary,
    turnCount: turns.length,
  });
}

/** Bloco curto para injetar no prompt do assistente. */
export function buildMemoryContext(userId: string, sessionId: string): string {
  const summary = getSessionSummary(userId, sessionId);
  if (!summary?.summary) return '';
  return `Memória durável desta sessão: ${summary.summary}`.slice(0, 1_400);
}
