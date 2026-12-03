/**
 * A5 — Executor real de automações.
 *
 * O scheduler e o webhook aprovam regras (`rule_text`), mas antes apenas
 * registravam um "run". Este módulo interpreta a regra e executa a ação:
 *
 * - Ações de dados (lembrete/tarefa/nota/memória/resumo) rodam no servidor via
 *   fila offline do cérebro local.
 * - Ações de dispositivo (volume/mídia/bloqueio/abrir app) são validadas e
 *   enfileiradas em `assistant_automation_outbox` para o cliente (HUD/desktop)
 *   executar e confirmar. Nunca há shell arbitrário.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '../security/redaction.ts';
import { resolveAllowedAppLaunch } from '../system/itTechEngine.ts';

export type AutomationActionKind =
  | 'lembrete'
  | 'tarefa'
  | 'nota'
  | 'memoria'
  | 'resumo'
  | 'volume'
  | 'midia'
  | 'lock'
  | 'app'
  | 'desconhecida';

export type AutomationRunStatus = 'executed' | 'queued_for_client' | 'skipped' | 'failed';

export interface AutomationOutboxPayload {
  type: 'openApp' | 'volume' | 'lockWorkstation' | 'mediaKey';
  target?: string;
  direction?: 'up' | 'down' | 'mute';
  key?: 'next' | 'prev' | 'play_pause';
}

export interface AutomationExecutionResult {
  status: AutomationRunStatus;
  actionKind: AutomationActionKind;
  summaryPt: string;
  outboxId?: string;
  payload?: AutomationOutboxPayload;
}

export interface AutomationExecutorDeps {
  enqueueOfflineAction: (
    userId: string,
    entityType: 'nota' | 'tarefa' | 'lembrete' | 'memoria',
    payload: Record<string, unknown>
  ) => unknown;
}

export interface AutomationOutboxItem {
  id: string;
  userId: string;
  automationId: string;
  actionKind: AutomationActionKind;
  payload: AutomationOutboxPayload | null;
  status: 'pending' | 'delivered' | 'acked' | 'failed';
  createdAt: string;
  updatedAt: string;
}

const MAX_RULE_CHARS = 4_000;

function normalizeText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanRuleText(ruleText: string): string {
  return redactSecrets(String(ruleText || '')).slice(0, MAX_RULE_CHARS).trim();
}

function newOutboxId(): string {
  try {
    return `aout_${crypto.randomUUID()}`;
  } catch {
    return `aout_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function ensureAutomationExecutorSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_automation_outbox (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      automation_id TEXT NOT NULL DEFAULT '',
      action_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_automation_outbox_user_status
      ON assistant_automation_outbox(user_id, status, created_at ASC);
  `);
}

export function classifyAutomationAction(ruleText: string): AutomationActionKind {
  const norm = normalizeText(ruleText);
  if (!norm) return 'desconhecida';

  const wantsLock =
    /\b(bloquear|bloqueie|lock)\b/.test(norm) &&
    /\b(computador|pc|tela|windows|maquina)\b/.test(norm);
  if (wantsLock) return 'lock';

  if (/\b(volume|silenciar|silencie|mudo|mutar|abaixar|aumentar o som)\b/.test(norm)) {
    return 'volume';
  }

  // Só vira ação de app quando o alvo está na allowlist de lançamento seguro.
  if (/\b(abrir|abre|open)\b/.test(norm) && resolveAllowedAppLaunch(norm).allowed) {
    return 'app';
  }

  if (/\b(musica|tocar|toca|playlist|spotify|youtube|podcast|media|pausar|pausa)\b/.test(norm)) {
    return 'midia';
  }

  if (/\b(lembrar|lembre|lembrete|avise|avisar|notifique|notificar|alarme)\b/.test(norm)) {
    return 'lembrete';
  }

  if (/\b(tarefa|tarefas|to-?do|afazer|lista de compras|adicionar na lista|por na lista)\b/.test(norm)) {
    return 'tarefa';
  }

  if (/\b(anotar|anote|anota|nota|bloco de notas|salve)\b/.test(norm)) {
    return 'nota';
  }

  if (/\b(memorize|memorizar|memoria|guardar na memoria|lembre-se disso)\b/.test(norm)) {
    return 'memoria';
  }

  if (/\b(resumo|resuma|briefing|relatorio do dia|balanco do dia)\b/.test(norm)) {
    return 'resumo';
  }

  return 'desconhecida';
}

export function extractAutomationVolumeDirection(ruleText: string): 'up' | 'down' | 'mute' {
  const norm = normalizeText(ruleText);
  if (/\b(silenciar|silencie|mudo|mutar|mute)\b/.test(norm)) return 'mute';
  if (/\b(abaixar|diminuir|baixar)\b/.test(norm)) return 'down';
  if (/\b(aumentar|subir|mais alto)\b/.test(norm)) return 'up';
  return 'mute';
}

export function extractAutomationMediaKey(ruleText: string): 'next' | 'prev' | 'play_pause' {
  const norm = normalizeText(ruleText);
  if (/\b(proxima|proximo|pular|avancar|next)\b/.test(norm)) return 'next';
  if (/\b(anterior|voltar|prev)\b/.test(norm)) return 'prev';
  return 'play_pause';
}

function insertOutboxItem(
  db: DatabaseSync,
  input: {
    userId: string;
    automationId: string;
    actionKind: AutomationActionKind;
    payload: AutomationOutboxPayload;
    nowIso: string;
  }
): string {
  const id = newOutboxId();
  db.prepare(
    `INSERT INTO assistant_automation_outbox
       (id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    id,
    input.userId,
    input.automationId,
    input.actionKind,
    JSON.stringify(input.payload),
    input.nowIso,
    input.nowIso
  );
  return id;
}

function buildDailySummary(
  db: DatabaseSync,
  userId: string,
  now: Date
): string {
  const count = (sql: string, ...params: unknown[]): number => {
    try {
      const row = db.prepare(sql).get(...(params as never[])) as { c?: number } | undefined;
      return Number(row?.c || 0);
    } catch {
      return 0;
    }
  };

  const approved = count(
    `SELECT COUNT(*) AS c FROM assistant_automations WHERE user_id = ? AND status = 'approved'`,
    userId
  );
  const pendingOutbox = count(
    `SELECT COUNT(*) AS c FROM assistant_automation_outbox WHERE user_id = ? AND status = 'pending'`,
    userId
  );
  const pendingQueue = count(
    `SELECT COUNT(*) AS c FROM offline_sync_queue WHERE user_id = ? AND status = 'pending'`,
    userId
  );
  const datePt = now.toLocaleDateString('pt-BR');
  return `Resumo de ${datePt}: ${approved} automação(ões) ativa(s), ${pendingOutbox} ação(ões) de dispositivo pendente(s) e ${pendingQueue} item(ns) na fila offline.`;
}

/**
 * Executa uma regra de automação já aprovada. Puro em relação a rede: nenhuma
 * chamada externa e nenhum shell. Ações de dispositivo vão para a outbox.
 */
export function executeAutomationRule(
  db: DatabaseSync,
  deps: AutomationExecutorDeps,
  input: {
    automationId: string;
    userId: string;
    ruleText: string;
    now?: Date;
  }
): AutomationExecutionResult {
  const now = input.now || new Date();
  const nowIso = now.toISOString();
  const userId = String(input.userId || 'admin').slice(0, 64);
  const automationId = String(input.automationId || '').slice(0, 128);
  const ruleText = cleanRuleText(input.ruleText);
  const actionKind = classifyAutomationAction(ruleText);

  if (!ruleText) {
    return {
      status: 'skipped',
      actionKind: 'desconhecida',
      summaryPt: 'Automação sem texto de ação; nada foi executado.',
    };
  }

  const enqueueDataAction = (
    entityType: 'nota' | 'tarefa' | 'lembrete' | 'memoria',
    summaryPt: string
  ): AutomationExecutionResult => {
    deps.enqueueOfflineAction(userId, entityType, {
      text: ruleText,
      source: 'automation',
      automationId,
      executedAt: nowIso,
    });
    return { status: 'executed', actionKind, summaryPt };
  };

  switch (actionKind) {
    case 'lembrete':
      return enqueueDataAction('lembrete', 'Lembrete registrado na sua fila local.');
    case 'tarefa':
      return enqueueDataAction('tarefa', 'Tarefa criada na sua fila local.');
    case 'nota':
      return enqueueDataAction('nota', 'Nota salva na sua fila local.');
    case 'memoria':
      return enqueueDataAction('memoria', 'Informação guardada na memória local.');
    case 'resumo':
      return {
        status: 'executed',
        actionKind,
        summaryPt: buildDailySummary(db, userId, now),
      };
    case 'volume': {
      const direction = extractAutomationVolumeDirection(ruleText);
      const payload: AutomationOutboxPayload = { type: 'volume', direction };
      const outboxId = insertOutboxItem(db, {
        userId,
        automationId,
        actionKind,
        payload,
        nowIso,
      });
      return {
        status: 'queued_for_client',
        actionKind,
        summaryPt: `Controle de volume (${direction}) enfileirado para o dispositivo.`,
        outboxId,
        payload,
      };
    }
    case 'midia': {
      const key = extractAutomationMediaKey(ruleText);
      const payload: AutomationOutboxPayload = { type: 'mediaKey', key };
      const outboxId = insertOutboxItem(db, {
        userId,
        automationId,
        actionKind,
        payload,
        nowIso,
      });
      return {
        status: 'queued_for_client',
        actionKind,
        summaryPt: `Comando de mídia (${key}) enfileirado para o dispositivo.`,
        outboxId,
        payload,
      };
    }
    case 'lock': {
      const payload: AutomationOutboxPayload = { type: 'lockWorkstation' };
      const outboxId = insertOutboxItem(db, {
        userId,
        automationId,
        actionKind,
        payload,
        nowIso,
      });
      return {
        status: 'queued_for_client',
        actionKind,
        summaryPt: 'Bloqueio do computador enfileirado para o dispositivo.',
        outboxId,
        payload,
      };
    }
    case 'app': {
      const resolved = resolveAllowedAppLaunch(ruleText);
      if (!resolved.allowed || !resolved.target) {
        return {
          status: 'skipped',
          actionKind,
          summaryPt: 'Aplicativo fora da lista segura; ação não executada.',
        };
      }
      const payload: AutomationOutboxPayload = { type: 'openApp', target: resolved.target };
      const outboxId = insertOutboxItem(db, {
        userId,
        automationId,
        actionKind,
        payload,
        nowIso,
      });
      return {
        status: 'queued_for_client',
        actionKind,
        summaryPt: `Abertura de "${resolved.target}" enfileirada para o dispositivo.`,
        outboxId,
        payload,
      };
    }
    default:
      return {
        status: 'skipped',
        actionKind: 'desconhecida',
        summaryPt: 'Ação não reconhecida pelo executor; nada foi executado.',
      };
  }
}

export function listAutomationOutbox(
  db: DatabaseSync,
  userId: string,
  limit = 20
): AutomationOutboxItem[] {
  const owner = String(userId || 'admin').slice(0, 64);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 20)));
  const rows = db
    .prepare(
      `SELECT id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at
       FROM assistant_automation_outbox
       WHERE user_id = ? AND status = 'pending'
       ORDER BY created_at ASC
       LIMIT ?`
    )
    .all(owner, safeLimit) as Array<{
    id: string;
    user_id: string;
    automation_id: string;
    action_kind: string;
    payload_json: string;
    status: string;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((row) => {
    let payload: AutomationOutboxPayload | null = null;
    try {
      payload = JSON.parse(row.payload_json) as AutomationOutboxPayload;
    } catch {
      payload = null;
    }
    return {
      id: String(row.id),
      userId: String(row.user_id),
      automationId: String(row.automation_id || ''),
      actionKind: String(row.action_kind) as AutomationActionKind,
      payload,
      status: String(row.status) as AutomationOutboxItem['status'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  });
}

export function ackAutomationOutboxItem(
  db: DatabaseSync,
  userId: string,
  id: string,
  status: 'delivered' | 'acked' | 'failed'
): boolean {
  const owner = String(userId || 'admin').slice(0, 64);
  if (!/^aout_[A-Za-z0-9_-]{1,96}$/.test(String(id || ''))) return false;
  if (status !== 'delivered' && status !== 'acked' && status !== 'failed') return false;
  const result = db
    .prepare(
      `UPDATE assistant_automation_outbox
       SET status = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND status = 'pending'`
    )
    .run(status, new Date().toISOString(), id, owner) as { changes?: number };
  return Number(result?.changes || 0) > 0;
}
