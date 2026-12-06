import crypto from 'node:crypto';
import type { SqliteDbLike } from '../notebooks/notebookEngine.ts';

export type AutonomyDialLevel = 'assisted' | 'semi_autonomous' | 'policy_autonomous';
export type PrivacyMode = 'air_gapped' | 'hybrid_redacted' | 'cloud_full';

export interface OfflineSyncQueueItem {
  id: string;
  user_id: string;
  entity_type: 'nota' | 'tarefa' | 'lembrete' | 'memoria';
  payload_json: string;
  payload_sha256: string;
  status: 'pending' | 'synced';
  created_at: string;
  synced_at: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function trigramVec(text: string): Map<string, number> {
  const clean = ` ${text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()} `;
  const map = new Map<string, number>();
  for (let i = 0; i <= clean.length - 3; i++) {
    const tri = clean.slice(i, i + 3);
    map.set(tri, (map.get(tri) || 0) + 1);
  }
  return map;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [, v] of a) na += v * v;
  for (const [, v] of b) nb += v * v;
  for (const [k, va] of a) {
    const vb = b.get(k);
    if (vb) dot += va * vb;
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : dot / d;
}

/**
 * Palavras de instrução/ligação que não identificam o assunto da pergunta.
 * Sem removê-las, perguntas diferentes com o mesmo prefixo ("Em uma frase,
 * o que é...") colidiam no cache semântico.
 */
const SEMANTIC_CACHE_STOPWORDS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas',
  'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
  'por', 'para', 'com', 'sem', 'sobre', 'entre', 'e', 'ou', 'mas',
  'que', 'qual', 'quais', 'como', 'quando', 'onde', 'porque', 'se',
  'ja', 'nao', 'sim', 'mais', 'menos', 'muito', 'pouco',
  'isso', 'isto', 'aquilo', 'este', 'esta', 'esse', 'essa', 'aquele', 'aquela',
  'eu', 'voce', 'ele', 'ela', 'nos', 'vos', 'eles', 'elas', 'me', 'te', 'lhe',
  'meu', 'minha', 'seu', 'sua', 'nosso', 'nossa',
  'frase', 'frases', 'explique', 'explicar', 'explica', 'responda', 'responder',
  'diga', 'dizer', 'apenas', 'favor', 'gentileza', 'resuma', 'resumir', 'resumo',
]);

function normalizeCacheText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function contentTokens(text: string): string[] {
  return normalizeCacheText(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !SEMANTIC_CACHE_STOPWORDS.has(token));
}

export class OfflineBrainEngine {
  constructor(private readonly db: SqliteDbLike) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS offline_semantic_cache (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        question_norm TEXT NOT NULL,
        answer TEXT NOT NULL,
        source_label TEXT NOT NULL DEFAULT 'Cérebro Local',
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_offline_cache_user ON offline_semantic_cache(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS offline_sync_queue (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        synced_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_offline_queue_status ON offline_sync_queue(user_id, status, created_at ASC);

      CREATE TABLE IF NOT EXISTS assistant_governance_prefs (
        user_id TEXT PRIMARY KEY,
        autonomy_level TEXT NOT NULL DEFAULT 'semi_autonomous',
        privacy_mode TEXT NOT NULL DEFAULT 'hybrid_redacted',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assistant_privacy_audit (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assistant_durable_checkpoints (
        run_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public storeSemanticCache(
    userId: string,
    question: string,
    answer: string,
    sourceLabel = 'Cérebro Local'
  ): void {
    const id = `sc_${crypto.createHash('sha256').update(`${userId}:${question}`).digest('hex').slice(0, 16)}`;
    this.db
      .prepare(
        `INSERT INTO offline_semantic_cache (id, user_id, question_norm, answer, source_label, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET answer = excluded.answer, source_label = excluded.source_label, updated_at = excluded.updated_at`
      )
      .run(id, userId, question.trim(), answer, sourceLabel, nowIso());
  }

  public querySemanticCache(
    userId: string,
    question: string,
    threshold = 0.42
  ): { answer: string; sourceLabel: string; similarity: number } | null {
    const rows = this.db
      .prepare(
        `SELECT question_norm, answer, source_label FROM offline_semantic_cache WHERE user_id = ?`
      )
      .all(userId) as Array<{ question_norm: string; answer: string; source_label: string }>;

    if (rows.length === 0) return null;
    const qNorm = normalizeCacheText(question);
    const qContent = contentTokens(question);
    const qSet = new Set(qContent);
    const qVec = trigramVec(qContent.join(' '));
    let best: { answer: string; sourceLabel: string; similarity: number } | null = null;

    for (const row of rows) {
      const rNorm = normalizeCacheText(row.question_norm);

      // Igualdade exata continua valendo mesmo para perguntas curtas/sem tokens úteis.
      if (rNorm && rNorm === qNorm) {
        return { answer: row.answer, sourceLabel: row.source_label, similarity: 1 };
      }

      const rContent = contentTokens(row.question_norm);
      if (qContent.length === 0 || rContent.length === 0) continue;
      const rSet = new Set(rContent);

      let overlap = 0;
      for (const t of qSet) {
        if (rSet.has(t)) overlap++;
      }
      // Sem nenhuma palavra de conteúdo em comum não há correspondência semântica
      // confiável, por mais parecido que o prefixo das frases seja.
      if (overlap === 0) continue;

      const triSim = cosine(qVec, trigramVec(rContent.join(' ')));
      const tokenSim = overlap / Math.max(qSet.size, rSet.size);
      const sim = Math.max(triSim, (triSim + tokenSim) / 2);

      if (sim >= threshold && (!best || sim > best.similarity)) {
        best = {
          answer: row.answer,
          sourceLabel: row.source_label,
          similarity: Number(sim.toFixed(4)),
        };
      }
    }
    return best;
  }

  public enqueueOfflineAction(
    userId: string,
    entityType: OfflineSyncQueueItem['entity_type'],
    payload: Record<string, unknown>
  ): OfflineSyncQueueItem {
    const id = `oq_${crypto.randomUUID().slice(0, 12)}`;
    const payloadJson = JSON.stringify(payload);
    const payloadSha256 = crypto.createHash('sha256').update(payloadJson).digest('hex');
    const createdAt = nowIso();

    this.db
      .prepare(
        `INSERT INTO offline_sync_queue (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`
      )
      .run(id, userId, entityType, payloadJson, payloadSha256, createdAt);

    return {
      id,
      user_id: userId,
      entity_type: entityType,
      payload_json: payloadJson,
      payload_sha256: payloadSha256,
      status: 'pending',
      created_at: createdAt,
      synced_at: null,
    };
  }

  public listPendingSync(userId: string, limit = 100, offset = 0): OfflineSyncQueueItem[] {
    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
    const safeOffset = Math.max(0, Number(offset) || 0);
    return this.db
      .prepare(
        `SELECT id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at
         FROM offline_sync_queue
         WHERE user_id = ? AND status = 'pending'
         ORDER BY created_at ASC
         LIMIT ? OFFSET ?`
      )
      .all(userId, safeLimit, safeOffset) as OfflineSyncQueueItem[];
  }

  public markSynced(userId: string, itemIds: string[]): number {
    if (itemIds.length === 0) return 0;
    const now = nowIso();
    let updated = 0;
    const stmt = this.db.prepare(
      `UPDATE offline_sync_queue SET status = 'synced', synced_at = ? WHERE id = ? AND user_id = ?`
    );
    for (const id of itemIds) {
      const res = stmt.run(now, id, userId);
      updated += Number(res.changes || 0);
    }
    return updated;
  }

  public getGovernancePrefs(userId: string): {
    autonomyLevel: AutonomyDialLevel;
    privacyMode: PrivacyMode;
  } {
    const row = this.db
      .prepare('SELECT autonomy_level, privacy_mode FROM assistant_governance_prefs WHERE user_id = ?')
      .get(userId) as { autonomy_level: AutonomyDialLevel; privacy_mode: PrivacyMode } | undefined;
    return {
      autonomyLevel: row?.autonomy_level || 'semi_autonomous',
      privacyMode: row?.privacy_mode || 'hybrid_redacted',
    };
  }

  public setGovernancePrefs(
    userId: string,
    autonomyLevel: AutonomyDialLevel,
    privacyMode: PrivacyMode
  ): void {
    this.db
      .prepare(
        `INSERT INTO assistant_governance_prefs (user_id, autonomy_level, privacy_mode, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET autonomy_level = excluded.autonomy_level, privacy_mode = excluded.privacy_mode, updated_at = excluded.updated_at`
      )
      .run(userId, autonomyLevel, privacyMode, nowIso());
    this.appendPrivacyAudit(userId, 'governance_updated', `autonomia=${autonomyLevel}, privacidade=${privacyMode}`);
  }

  public appendPrivacyAudit(userId: string, event: string, detail: string): void {
    this.db
      .prepare(
        `INSERT INTO assistant_privacy_audit (id, user_id, event, detail, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(`aud_${crypto.randomUUID().slice(0, 12)}`, userId, event, detail.slice(0, 300), nowIso());
  }

  public listPrivacyAudit(
    userId: string,
    limit = 30
  ): Array<{ id: string; event: string; detail: string; created_at: string }> {
    return this.db
      .prepare(
        `SELECT id, event, detail, created_at FROM assistant_privacy_audit WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(userId, limit) as Array<{ id: string; event: string; detail: string; created_at: string }>;
  }

  public listSemanticCache(
    userId: string
  ): Array<{ id: string; question_norm: string; answer: string; source_label: string; updated_at: string }> {
    return this.db
      .prepare(
        `SELECT id, question_norm, answer, source_label, updated_at FROM offline_semantic_cache WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100`
      )
      .all(userId) as Array<{
      id: string;
      question_norm: string;
      answer: string;
      source_label: string;
      updated_at: string;
    }>;
  }

  public clearSemanticCache(userId: string): number {
    const res = this.db.prepare('DELETE FROM offline_semantic_cache WHERE user_id = ?').run(userId);
    this.appendPrivacyAudit(userId, 'memories_cleared', `removidos=${Number(res.changes || 0)}`);
    return Number(res.changes || 0);
  }

  public exportBackupSnapshot(userId: string): {
    version: number;
    exportedAt: string;
    memories: ReturnType<OfflineBrainEngine['listSemanticCache']>;
    sha256: string;
  } {
    const memories = this.listSemanticCache(userId);
    const bodyJson = JSON.stringify(memories);
    const sha256 = crypto.createHash('sha256').update(bodyJson).digest('hex');
    return { version: 1, exportedAt: nowIso(), memories, sha256 };
  }

  public restoreBackupSnapshot(
    userId: string,
    snapshot: { memories: Array<{ question_norm: string; answer: string; source_label?: string }>; sha256: string }
  ): { ok: boolean; restoredCount: number; reason?: string } {
    const bodyJson = JSON.stringify(snapshot.memories || []);
    const computed = crypto.createHash('sha256').update(bodyJson).digest('hex');
    if (computed !== snapshot.sha256) {
      return { ok: false, restoredCount: 0, reason: 'Falha na verificação de integridade SHA-256 do backup.' };
    }
    let count = 0;
    for (const item of snapshot.memories || []) {
      this.storeSemanticCache(userId, item.question_norm, item.answer, item.source_label || 'Backup Restaurado');
      count += 1;
    }
    this.appendPrivacyAudit(userId, 'backup_restored', `itens=${count}`);
    return { ok: true, restoredCount: count };
  }

  public saveDurableCheckpoint(
    runId: string,
    userId: string,
    stepIndex: number,
    state: Record<string, unknown>
  ): void {
    this.db
      .prepare(
        `INSERT INTO assistant_durable_checkpoints (run_id, user_id, step_index, state_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET step_index = excluded.step_index, state_json = excluded.state_json, updated_at = excluded.updated_at`
      )
      .run(runId, userId, stepIndex, JSON.stringify(state), nowIso());
  }

  public getDurableCheckpoint(
    runId: string,
    userId: string
  ): { runId: string; stepIndex: number; state: Record<string, unknown>; updatedAt: string } | null {
    const row = this.db
      .prepare('SELECT run_id, step_index, state_json, updated_at FROM assistant_durable_checkpoints WHERE run_id = ? AND user_id = ?')
      .get(runId, userId) as
      | { run_id: string; step_index: number; state_json: string; updated_at: string }
      | undefined;
    if (!row) return null;
    return {
      runId: row.run_id,
      stepIndex: row.step_index,
      state: JSON.parse(row.state_json) as Record<string, unknown>,
      updatedAt: row.updated_at,
    };
  }
}

export function redactSensitivePiiForCloud(text: string): string {
  return (text || '')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF_OCULTO]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL_OCULTO]')
    .replace(/\b(?:sk-|ghp_|AIza|Bearer\s+)[A-Za-z0-9_\-]{10,}\b/g, '[TOKEN_OCULTO]')
    .replace(/\b(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/g, '[TELEFONE_OCULTO]');
}

export function evaluateFeatureShedding(
  ramRatio: number,
  cpuPercent: number
): { shedBackgroundIndexing: boolean; preferLocalFast: boolean; reasonPt?: string } {
  if (ramRatio >= 0.85 || cpuPercent >= 90) {
    return {
      shedBackgroundIndexing: true,
      preferLocalFast: true,
      reasonPt: 'Carga elevada detectada: indexação em segundo plano pausada para manter a conversa fluida.',
    };
  }
  return { shedBackgroundIndexing: false, preferLocalFast: false };
}

const OFFLINE_INTENT_PROTOTYPES: Array<{ intent: string; phrase: string }> = [
  { intent: 'clima', phrase: 'como esta o clima previsao do tempo temperatura hoje' },
  { intent: 'economia', phrase: 'cotacao do dolar euro taxa selic inflacao ipca economia' },
  { intent: 'noticias', phrase: 'quais as noticias manchetes de hoje jornal' },
  { intent: 'pomodoro', phrase: 'iniciar timer pomodoro alarme foco minutos' },
  { intent: 'sistema_ti', phrase: 'saude do pc drivers windows update bloquear computador' },
];

export function routeOfflineIntentBySimilarity(
  query: string,
  threshold = 0.25
): { intent: string; similarity: number } | null {
  const qVec = trigramVec(query);
  let best: { intent: string; similarity: number } | null = null;
  for (const proto of OFFLINE_INTENT_PROTOTYPES) {
    const sim = cosine(qVec, trigramVec(proto.phrase));
    if (sim >= threshold && (!best || sim > best.similarity)) {
      best = { intent: proto.intent, similarity: Number(sim.toFixed(4)) };
    }
  }
  return best;
}
