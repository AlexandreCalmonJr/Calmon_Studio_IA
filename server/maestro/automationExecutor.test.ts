import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { OfflineBrainEngine } from '../brain/offlineBrainEngine.ts';
import {
  ackAutomationOutboxItem,
  classifyAutomationAction,
  ensureAutomationExecutorSchema,
  executeAutomationRule,
  extractAutomationMediaKey,
  extractAutomationVolumeDirection,
  listAutomationOutbox,
} from './automationExecutor.ts';

function makeHarness() {
  const db = new DatabaseSync(':memory:');
  const brain = new OfflineBrainEngine(db);
  ensureAutomationExecutorSchema(db);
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
  `);
  const deps = {
    enqueueOfflineAction: (
      userId: string,
      entityType: 'nota' | 'tarefa' | 'lembrete' | 'memoria',
      payload: Record<string, unknown>
    ) => brain.enqueueOfflineAction(userId, entityType, payload),
  };
  return { db, deps };
}

test('classifyAutomationAction reconhece ações suportadas', () => {
  assert.equal(classifyAutomationAction('todo dia às 08:00 me lembre de beber água'), 'lembrete');
  assert.equal(classifyAutomationAction('adicionar na lista de compras às 18h'), 'tarefa');
  assert.equal(classifyAutomationAction('anote o resumo da reunião'), 'nota');
  assert.equal(classifyAutomationAction('memorize que meu café é sem açúcar'), 'memoria');
  assert.equal(classifyAutomationAction('me mande o resumo do dia'), 'resumo');
  assert.equal(classifyAutomationAction('abaixar o volume às 22h'), 'volume');
  assert.equal(classifyAutomationAction('tocar minha playlist favorita'), 'midia');
  assert.equal(classifyAutomationAction('bloquear o computador às 23h'), 'lock');
  assert.equal(classifyAutomationAction('abrir a calculadora às 09h'), 'app');
  assert.equal(classifyAutomationAction('fazer algo totalmente indefinido'), 'desconhecida');
});

test('extractAutomationVolumeDirection e extractAutomationMediaKey', () => {
  assert.equal(extractAutomationVolumeDirection('aumentar o som'), 'up');
  assert.equal(extractAutomationVolumeDirection('abaixar o volume'), 'down');
  assert.equal(extractAutomationVolumeDirection('silenciar'), 'mute');
  assert.equal(extractAutomationVolumeDirection('ajustar'), 'mute');

  assert.equal(extractAutomationMediaKey('próxima música'), 'next');
  assert.equal(extractAutomationMediaKey('voltar a música'), 'prev');
  assert.equal(extractAutomationMediaKey('tocar música'), 'play_pause');
});

test('lembrete executa no servidor enfileirando na fila offline', () => {
  const { db, deps } = makeHarness();
  const result = executeAutomationRule(db, deps, {
    automationId: 'auto_1',
    userId: 'admin',
    ruleText: 'todo dia às 08:00 me lembre de tomar café',
    now: new Date('2026-01-01T08:00:00.000Z'),
  });
  assert.equal(result.status, 'executed');
  assert.equal(result.actionKind, 'lembrete');

  const rows = db
    .prepare(`SELECT entity_type, payload_json, status FROM offline_sync_queue WHERE user_id = 'admin'`)
    .all() as Array<{ entity_type: string; payload_json: string; status: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entity_type, 'lembrete');
  assert.equal(rows[0].status, 'pending');
  assert.match(rows[0].payload_json, /tomar café/);
  db.close();
});

test('executor redige segredos antes de enfileirar', () => {
  const { db, deps } = makeHarness();
  executeAutomationRule(db, deps, {
    automationId: 'auto_secret',
    userId: 'admin',
    ruleText: 'me lembre de salvar a api_key=abcdef123456',
  });
  const row = db
    .prepare(`SELECT payload_json FROM offline_sync_queue WHERE user_id = 'admin' LIMIT 1`)
    .get() as { payload_json: string };
  assert.match(row.payload_json, /\[REDACTED\]/);
  assert.doesNotMatch(row.payload_json, /abcdef123456/);
  db.close();
});

test('ações de dispositivo vão para a outbox e exigem ack', () => {
  const { db, deps } = makeHarness();
  const result = executeAutomationRule(db, deps, {
    automationId: 'auto_lock',
    userId: 'admin',
    ruleText: 'todo dia às 23:00 bloquear o computador',
  });
  assert.equal(result.status, 'queued_for_client');
  assert.equal(result.actionKind, 'lock');
  assert.ok(result.outboxId);
  assert.equal(result.payload?.type, 'lockWorkstation');

  const pending = listAutomationOutbox(db, 'admin');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, result.outboxId);
  assert.equal(pending[0].payload?.type, 'lockWorkstation');

  // Outro usuário não enxerga nem confirma a ação.
  assert.equal(listAutomationOutbox(db, 'bob').length, 0);
  assert.equal(ackAutomationOutboxItem(db, 'bob', result.outboxId!, 'acked'), false);
  assert.equal(ackAutomationOutboxItem(db, 'admin', result.outboxId!, 'acked'), true);
  assert.equal(ackAutomationOutboxItem(db, 'admin', result.outboxId!, 'acked'), false);
  assert.equal(listAutomationOutbox(db, 'admin').length, 0);
  db.close();
});

test('volume e mídia carregam direção/tecla validadas', () => {
  const { db, deps } = makeHarness();
  const volume = executeAutomationRule(db, deps, {
    automationId: 'auto_vol',
    userId: 'admin',
    ruleText: 'aumentar o volume às 07:00',
  });
  assert.equal(volume.payload?.type, 'volume');
  assert.equal(volume.payload?.direction, 'up');

  const media = executeAutomationRule(db, deps, {
    automationId: 'auto_media',
    userId: 'admin',
    ruleText: 'pular música às 07:30',
  });
  assert.equal(media.payload?.type, 'mediaKey');
  assert.equal(media.payload?.key, 'next');
  db.close();
});

test('app allowlistado é enfileirado; app fora da lista é ignorado', () => {
  const { db, deps } = makeHarness();
  const allowed = executeAutomationRule(db, deps, {
    automationId: 'auto_app',
    userId: 'admin',
    ruleText: 'abrir a calculadora às 09:00',
  });
  assert.equal(allowed.status, 'queued_for_client');
  assert.equal(allowed.payload?.type, 'openApp');
  assert.equal(allowed.payload?.target, 'calc.exe');

  const unknown = executeAutomationRule(db, deps, {
    automationId: 'auto_app_bad',
    userId: 'admin',
    ruleText: 'executar algo aleatório',
  });
  assert.equal(unknown.status, 'skipped');
  db.close();
});

test('resumo executa no servidor com contagem das automações', () => {
  const { db, deps } = makeHarness();
  db.prepare(
    `INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at)
     VALUES ('a1', 'approved', 'cron', 'me lembre de algo', 'admin', ?)`
  ).run(new Date().toISOString());

  const result = executeAutomationRule(db, deps, {
    automationId: 'auto_summary',
    userId: 'admin',
    ruleText: 'me mande o resumo do dia',
    now: new Date('2026-03-05T12:00:00.000Z'),
  });
  assert.equal(result.status, 'executed');
  assert.equal(result.actionKind, 'resumo');
  assert.match(result.summaryPt, /1 automação/);
  db.close();
});
