#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `assistant` (Fase 4/5, Lote S).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o MESMO schema dos módulos reais
 *     (`ensureAssistantSessionsSchema`, `OfflineBrainEngine`,
 *     `ensureAssistantIntentSchema`, `ensureAutomationExecutorSchema` +
 *     `assistant_automations`/`assistant_automation_runs` do router) e semeia
 *     sessões/turns, memórias, governança/auditoria, fila offline,
 *     notificações, automações/execuções/outbox;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (módulos reais; SQL do router
 *     espelhado onde a rota é SQL cru) e no Rust (example
 *     `assistant-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico das
 *     tabelas (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO (`updated_at`, `created_at`, `delivered_at`, `decided_at`,
 *    `exportedAt`) → `<ts>`;
 *  - ids gerados (`aud_*` e `oq_*`) → `<id>`;
 *  - nada mais: textos, contagens, booleanos e ordem das consultas são exatos.
 *
 * O runtime do calmon-storage continua READ-ONLY: o binário Rust só abre
 * CÓPIAS temporárias, via feature `test-writable`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  deleteAssistantSession,
  ensureAssistantSessionsSchema,
  getAssistantSession,
  listAssistantSessions,
} from '../../server/maestro/assistantSessions.ts';
import { OfflineBrainEngine } from '../../server/brain/offlineBrainEngine.ts';
import { ensureAssistantIntentSchema } from '../../server/routes/assistantIntents/schema.ts';
import {
  ackAllIntentNotifications,
  ackIntentNotification,
  listIntentNotifications,
} from '../../server/routes/assistantIntents/notifier.ts';
import {
  ackAutomationOutboxItem,
  ensureAutomationExecutorSchema,
  listAutomationOutbox,
} from '../../server/maestro/automationExecutor.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';

const PRAGMAS = [
  'PRAGMA journal_mode=WAL;',
  'PRAGMA foreign_keys=ON;',
  'PRAGMA synchronous=NORMAL;',
  'PRAGMA busy_timeout=5000;',
].join(' ');

const log = (message) => console.log(`[sqlite-assistant] ${message}`);

const RESTORE_MEMORIES = [
  { question_norm: 'q restaurada', answer: 'a restaurada', source_label: 'Backup' },
];
const RESTORE_SHA = crypto
  .createHash('sha256')
  .update(JSON.stringify(RESTORE_MEMORIES))
  .digest('hex');

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example assistant-equivalence --features test-writable');
  const build = spawnSync(
    cargoCommand(),
    [
      'build',
      '--quiet',
      '-p',
      'calmon-storage',
      '--features',
      'test-writable',
      '--example',
      'assistant-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'assistant-equivalence.exe' : 'assistant-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(PRAGMAS);
  return db;
}

function createSchemaDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  try {
    ensureAssistantSessionsSchema(db);
    ensureAutomationExecutorSchema(db);
    new OfflineBrainEngine(db);
    ensureAssistantIntentSchema(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_automations (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        trigger_type TEXT DEFAULT 'cron',
        rule_text TEXT DEFAULT '',
        user_id TEXT DEFAULT 'admin',
        last_run_at TEXT,
        decided_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assistant_automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        rule_text TEXT NOT NULL,
        fired_at TEXT NOT NULL,
        user_id TEXT DEFAULT 'admin',
        status TEXT DEFAULT 'executed',
        action_kind TEXT DEFAULT '',
        summary_pt TEXT DEFAULT '',
        outbox_id TEXT
      );
    `);
  } finally {
    db.close();
  }
}

function seedDatabase(file) {
  const db = openDatabase(file);
  try {
    db.exec(`
      INSERT INTO assistant_sessions (id, user_id, title, created_at, updated_at) VALUES
        ('s1', 'admin', 'Resumo do dia', '${T1}', '${T2}'),
        ('s2', 'admin', 'Planejamento', '${T1}', '${T1}'),
        ('s3', 'outro', 'De outro dono', '${T1}', '${T3}');
      INSERT INTO assistant_session_messages (id, session_id, user_id, role, content, created_at) VALUES
        ('m1', 's1', 'admin', 'user', 'Como está o dia?', '${T1}'),
        ('m2', 's1', 'admin', 'assistant', '${'x'.repeat(200)}', '${T2}'),
        ('m3', 's2', 'admin', 'user', 'Planeje a semana', '${T1}');
      INSERT INTO offline_semantic_cache (id, user_id, question_norm, answer, source_label, updated_at) VALUES
        ('sc_a', 'admin', 'qual a selic', '15% ao ano', 'BCB', '${T2}'),
        ('sc_b', 'admin', 'o que e ipca', '4,5%', 'IBGE', '${T3}'),
        ('sc_c', 'outro', 'segredo', 'x', 'y', '${T4}');
      INSERT INTO assistant_governance_prefs (user_id, autonomy_level, privacy_mode, updated_at) VALUES
        ('admin', 'assisted', 'air_gapped', '${T2}');
      INSERT INTO assistant_privacy_audit (id, user_id, event, detail, created_at) VALUES
        ('aud_seed_1', 'admin', 'governance_updated', 'autonomia=assisted', '${T2}'),
        ('aud_seed_2', 'admin', 'memories_cleared', 'removidos=2', '${T3}');
      INSERT INTO offline_sync_queue (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at) VALUES
        ('oq_1', 'admin', 'nota', '{"titulo":"rascunho"}', 'sha1', 'pending', '${T1}', NULL),
        ('oq_2', 'admin', 'tarefa', '{"titulo":"enviar"}', 'sha2', 'pending', '${T2}', NULL),
        ('oq_3', 'admin', 'nota', '{"titulo":"velho"}', 'sha3', 'synced', '${T3}', '${T4}'),
        ('oq_4', 'outro', 'nota', '{}', 'sha4', 'pending', '${T1}', NULL);
      INSERT INTO assistant_intent_notifications (id, user_id, kind, title, body, source_type, source_id, dedupe_key, status, scheduled_for, created_at, delivered_at) VALUES
        ('ntf_1', 'admin', 'lembrete', 'Beber água', 'Hidrate-se', NULL, NULL, 'd1', 'unread', NULL, '${T1}', NULL),
        ('ntf_2', 'admin', 'tarefa', 'Revisar PR', 'PR 42', NULL, NULL, 'd2', 'unread', NULL, '${T2}', NULL),
        ('ntf_3', 'admin', 'sistema', 'Backup ok', 'Concluído', NULL, NULL, 'd3', 'read', NULL, '${T3}', '${T4}'),
        ('ntf_4', 'outro', 'tarefa', 'De outro', 'x', NULL, NULL, 'd4', 'unread', NULL, '${T4}', NULL);
      INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, last_run_at, decided_at) VALUES
        ('auto_1', 'approved', 'cron', 'abrir calculadora às 09:00', 'admin', '${T4}', '${T1}'),
        ('auto_2', 'rejected', 'manual', 'tocar música', 'admin', NULL, '${T2}'),
        ('auto_3', 'approved', 'cron', 'de outro', 'outro', NULL, '${T3}');
      INSERT INTO assistant_automation_runs (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id) VALUES
        ('run_1', 'auto_1', 'abrir calculadora', '${T4}', 'admin', 'queued_for_client', 'app', 'Abertura enfileirada.', 'aout_1'),
        ('run_2', 'auto_1', 'bloquear pc', '${T3}', 'admin', 'executed', 'lock', 'Bloqueou.', NULL),
        ('run_3', 'auto_3', 'de outro', '${T2}', 'outro', 'executed', 'volume', 'x', NULL);
      INSERT INTO assistant_automation_outbox (id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at) VALUES
        ('aout_1', 'admin', 'auto_1', 'app', '{"type":"openApp","target":"calc.exe"}', 'pending', '${T1}', '${T1}'),
        ('aout_2', 'admin', 'auto_1', 'lock', '{"type":"lock"}', 'pending', '${T2}', '${T2}'),
        ('aout_3', 'admin', 'auto_1', 'app', '{"type":"openApp"}', 'acked', '${T3}', '${T3}');
    `);
  } finally {
    db.close();
  }
}

function copyDatabase(from, to) {
  const db = openDatabase(from);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

// ------------------------------------------------------------------ Node

function runNodeOp(ctx, op) {
  const { db, offline } = ctx;
  switch (op.op) {
    case 'listSessions':
      return plain(listAssistantSessions(db, op.userId, op.limit));
    case 'getSession':
      return plain(getAssistantSession(db, op.userId, op.sessionId, op.messageLimit));
    case 'deleteSession':
      return deleteAssistantSession(db, op.userId, op.sessionId);
    case 'getGovernance':
      return offline.getGovernancePrefs(op.userId);
    case 'setGovernance':
      offline.setGovernancePrefs(op.userId, op.autonomyLevel, op.privacyMode);
      return offline.getGovernancePrefs(op.userId);
    case 'listMemories':
      return plain(offline.listSemanticCache(op.userId));
    case 'clearMemories':
      return offline.clearSemanticCache(op.userId);
    case 'listAudit':
      return plain(offline.listPrivacyAudit(op.userId, op.limit));
    case 'exportBackup':
      return plain(offline.exportBackupSnapshot(op.userId));
    case 'restoreBackup':
      return plain(offline.restoreBackupSnapshot(op.userId, op.snapshot));
    case 'listOfflineQueue':
      return plain(offline.listPendingSync(op.userId, op.limit, op.offset));
    case 'enqueueOffline':
      return plain(offline.enqueueOfflineAction(op.userId, op.entityType, op.payload));
    case 'markSynced':
      return offline.markSynced(op.userId, op.ids);
    case 'listNotifications':
      return plain(listIntentNotifications(db, op.userId, { status: op.status, limit: 50 }));
    case 'ackNotification':
      return ackIntentNotification(db, op.userId, op.id);
    case 'ackAllNotifications':
      return ackAllIntentNotifications(db, op.userId);
    case 'listAutomations':
      // Espelho do corpo de GET /assistant/automations (SQL do router).
      return plain(
        db
          .prepare(
            `SELECT id, status, trigger_type, rule_text, user_id, last_run_at, decided_at
             FROM assistant_automations
             WHERE user_id = ?
             ORDER BY decided_at DESC
             LIMIT 50`
          )
          .all(op.userId)
      );
    case 'listAutomationRuns':
      return plain(
        db
          .prepare(
            `SELECT id, automation_id, rule_text, fired_at, status, action_kind, summary_pt, outbox_id
             FROM assistant_automation_runs
             WHERE user_id = ?
             ORDER BY fired_at DESC
             LIMIT 30`
          )
          .all(op.userId)
      );
    case 'listOutbox':
      return plain(listAutomationOutbox(db, op.userId, op.limit));
    case 'ackOutbox':
      return ackAutomationOutboxItem(db, op.userId, op.id, op.status);
    case 'decideAutomation':
      // Espelho do corpo de POST /assistant/automations/decide.
      db.prepare(
        `INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           trigger_type = excluded.trigger_type,
           rule_text = excluded.rule_text,
           user_id = excluded.user_id,
           decided_at = excluded.decided_at`
      ).run(op.id, op.decision, op.triggerType, op.ruleText, op.userId, new Date().toISOString());
      return null;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function runNodeOps(ctx, ops) {
  return ops.map((op) => {
    try {
      return { op: op.op, ok: true, result: plain(runNodeOp(ctx, op)) };
    } catch (error) {
      return { op: op.op, ok: false, error: { kind: 'sql' } };
    }
  });
}

// ------------------------------------------------------------------ Rust

function runRust(binary, dbFile, ops, workDir) {
  const opsFile = path.join(workDir, 'ops.json');
  const outFile = path.join(workDir, 'out.json');
  fs.writeFileSync(opsFile, JSON.stringify({ ops }, null, 2));
  const run = spawnSync(binary, ['--db', dbFile, '--ops', opsFile, '--out', outFile], {
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`Rust falhou (code=${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
}

// ------------------------------------------------------------- comparação

const TABLES = [
  ['assistant_sessions', 'id'],
  ['assistant_session_messages', 'id'],
  ['offline_semantic_cache', 'id'],
  ['offline_sync_queue', 'id'],
  ['assistant_governance_prefs', 'user_id'],
  ['assistant_privacy_audit', 'id'],
  ['assistant_intent_notifications', 'id'],
  ['assistant_automations', 'id'],
  ['assistant_automation_runs', 'id'],
  ['assistant_automation_outbox', 'id'],
];

function dumpTables(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const dump = {};
    for (const [table, order] of TABLES) {
      dump[table] = db
        .prepare(`SELECT * FROM ${table} ORDER BY ${order}`)
        .all()
        .map((row) => plain(row));
    }
    dump.quick_check = Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
    return dump;
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_ID = /^(aud|oq)_/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (GENERATED_ID.test(value)) return '<id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/**
 * Dump canônico: normaliza e ORDENA cada tabela pela representação normalizada
 * (ids aleatórios e timestamps empatados não têm ordem estável no SQLite).
 * A ordem das consultas da API é comparada nos resultados das operações.
 */
function canonicalDump(file) {
  const dump = dumpTables(file);
  const { quick_check, ...tables } = dump;
  const canonical = {};
  for (const [table, rows] of Object.entries(tables)) {
    canonical[table] = rows
      .map(normalize)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  canonical.quick_check = quick_check;
  return canonical;
}

const OPS = [
  { op: 'listSessions', userId: 'admin', limit: 30 },
  { op: 'listSessions', userId: 'admin', limit: 1 },
  { op: 'listSessions', userId: 'admin', limit: 0 },
  { op: 'listSessions', userId: 'admin', limit: -5 },
  { op: 'getSession', userId: 'admin', sessionId: 's1', messageLimit: 200 },
  { op: 'getSession', userId: 'admin', sessionId: 's1', messageLimit: 1 },
  { op: 'getSession', userId: 'admin', sessionId: 's1', messageLimit: 0 },
  { op: 'getSession', userId: 'admin', sessionId: 'a/b' },
  { op: 'getSession', userId: 'admin', sessionId: 's_inexistente' },
  { op: 'getGovernance', userId: 'admin' },
  { op: 'listMemories', userId: 'admin' },
  { op: 'listAudit', userId: 'admin', limit: 30 },
  { op: 'exportBackup', userId: 'admin' },
  { op: 'listOfflineQueue', userId: 'admin', limit: 100, offset: 0 },
  { op: 'listNotifications', userId: 'admin', status: 'unread' },
  { op: 'listNotifications', userId: 'admin', status: 'all' },
  { op: 'listAutomations', userId: 'admin' },
  { op: 'listAutomationRuns', userId: 'admin' },
  { op: 'listOutbox', userId: 'admin', limit: 20 },
  { op: 'listOutbox', userId: 'admin', limit: 1 },
  // ------------------------------------------------------------- escritas
  { op: 'deleteSession', userId: 'admin', sessionId: 's2' },
  { op: 'deleteSession', userId: 'admin', sessionId: 's2' },
  { op: 'deleteSession', userId: 'outro', sessionId: 's1' },
  { op: 'setGovernance', userId: 'admin', autonomyLevel: 'assisted', privacyMode: 'air_gapped' },
  { op: 'getGovernance', userId: 'admin' },
  { op: 'clearMemories', userId: 'admin' },
  { op: 'restoreBackup', userId: 'admin', snapshot: { memories: RESTORE_MEMORIES, sha256: RESTORE_SHA } },
  { op: 'restoreBackup', userId: 'admin', snapshot: { memories: RESTORE_MEMORIES, sha256: 'errado' } },
  { op: 'enqueueOffline', userId: 'admin', entityType: 'nota', payload: { n: 1 } },
  { op: 'markSynced', userId: 'admin', ids: ['oq_1', 'oq_inexistente'] },
  { op: 'ackNotification', userId: 'admin', id: 'ntf_1' },
  { op: 'ackNotification', userId: 'admin', id: 'ntf_1' },
  { op: 'ackAllNotifications', userId: 'admin' },
  { op: 'ackOutbox', userId: 'admin', id: 'aout_1', status: 'acked' },
  { op: 'ackOutbox', userId: 'admin', id: 'aout_1', status: 'acked' },
  { op: 'ackOutbox', userId: 'admin', id: 'invalido', status: 'acked' },
  { op: 'decideAutomation', userId: 'admin', id: 'auto_new', decision: 'approved', triggerType: 'cron', ruleText: 'nova regra' },
  { op: 'listAutomations', userId: 'admin' },
  { op: 'listOutbox', userId: 'admin', limit: 20 },
  { op: 'listOfflineQueue', userId: 'admin', limit: 100, offset: 0 },
];

function runScenario(binary, name, ops) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-assistant-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile);
    copyDatabase(nodeFile, rustFile);

    const db = openDatabase(nodeFile);
    let nodeResults;
    try {
      nodeResults = runNodeOps({ db, offline: new OfflineBrainEngine(db) }, ops);
    } finally {
      db.close();
    }
    const rustResults = runRust(binary, rustFile, ops, dir);

    assert.deepEqual(
      normalize(rustResults),
      normalize(nodeResults),
      `${name}: resultados das operações divergem`
    );
    assert.deepEqual(
      canonicalDump(rustFile),
      canonicalDump(nodeFile),
      `${name}: estado final do banco diverge`
    );
    return ops.length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const binary = ensureRustBinary();
  const count = runScenario(binary, 'assistant: leituras, sessões, memórias, automações e escritas', OPS);
  log(`PASS 1 cenário, ${count} operações equivalentes`);
}

main();
