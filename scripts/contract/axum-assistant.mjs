#!/usr/bin/env node
/**
 * Contrato único do domínio `assistant` (46 rotas, Lote S da Fase 4).
 *
 * Migradas (19 leituras + 11 escritas sob flag):
 *   GET  /api/v1/assistant/playbooks
 *   GET  /api/v1/assistant/metrics
 *   GET  /api/v1/assistant/sessions
 *   GET  /api/v1/assistant/sessions/:sessionId
 *   GET  /api/v1/assistant/governance
 *   GET  /api/v1/assistant/brain/memories
 *   GET  /api/v1/assistant/brain/audit
 *   GET  /api/v1/assistant/brain/backup
 *   GET  /api/v1/assistant/offline/queue
 *   GET  /api/v1/assistant/meta/support
 *   POST /api/v1/assistant/system/app-check
 *   POST /api/v1/assistant/system/volume-clamp
 *   GET  /api/v1/assistant/system/lock-command
 *   POST /api/v1/assistant/mobile/action-card
 *   GET  /api/v1/assistant/notifications
 *   GET  /api/v1/assistant/automations
 *   GET  /api/v1/assistant/automations/runs
 *   GET  /api/v1/assistant/automations/outbox
 *   POST /api/v1/assistant/automations/webhook/:id (público, HMAC opcional)
 *   (+ as 11 escritas sob flag, provadas em rust-writes-assistant)
 * Migradas sob runtime (`CALMON_RUST_ASSISTANT_LOOP` + provedor; neste contrato
 * o runtime não é configurado, então o Axum responde 404):
 *   POST /api/v1/assistant/command · POST /api/v1/assistant/command/stream
 * Adiadas (14): xlsx, rede externa, SO, cofre/PIN, estado do Node e companion
 * (listadas em DEFERRED).
 *
 * Semeia o MESMO banco (SQLite direto, após o boot) nos dois Express e compara
 * Express sem proxy × Express com proxy × Axum direto. As 14 adiadas comparam
 * off/on e exigem Axum 404; as 11 escritas sob flag comparam off/on e exigem
 * Axum 401 sem credencial. Nenhum aviso [axum-proxy] é aceito. Encerra tudo no
 * finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const PLAYBOOKS = '/api/v1/assistant/playbooks';
const METRICS = '/api/v1/assistant/metrics';
const SESSIONS = '/api/v1/assistant/sessions';
const SESSION_1 = '/api/v1/assistant/sessions/sess_hud_1';
const SESSION_MISSING = '/api/v1/assistant/sessions/sess_inexistente';
const GOVERNANCE = '/api/v1/assistant/governance';
const MEMORIES = '/api/v1/assistant/brain/memories';
const AUDIT = '/api/v1/assistant/brain/audit';
const BACKUP = '/api/v1/assistant/brain/backup';
const OFFLINE_QUEUE = '/api/v1/assistant/offline/queue';
const META_SUPPORT = '/api/v1/assistant/meta/support';
const APP_CHECK = '/api/v1/assistant/system/app-check';
const VOLUME = '/api/v1/assistant/system/volume-clamp';
const LOCK_COMMAND = '/api/v1/assistant/system/lock-command';
const ACTION_CARD = '/api/v1/assistant/mobile/action-card';
const NOTIFICATIONS = '/api/v1/assistant/notifications';
const AUTOMATIONS = '/api/v1/assistant/automations';
const AUTOMATION_RUNS = '/api/v1/assistant/automations/runs';
const OUTBOX = '/api/v1/assistant/automations/outbox';

/** As 14 rotas adiadas (método, caminho, status esperado no Axum). */
const DEFERRED = [
  ['POST', '/api/v1/assistant/excel-dashboard', 404],
  ['POST', '/api/v1/assistant/connectors/home-assistant', 404],
  ['POST', '/api/v1/assistant/connectors/youtube-search', 404],
  ['POST', '/api/v1/assistant/system/winget-validate', 404],
  ['GET', '/api/v1/assistant/system/diagnostics', 404],
  ['GET', '/api/v1/assistant/system/winget-search', 404],
  ['GET', '/api/v1/assistant/briefing/live', 404],
  ['POST', '/api/v1/assistant/security/pin', 404],
  ['POST', '/api/v1/assistant/security/pin/verify', 404],
  ['POST', '/api/v1/assistant/mobile/pair/ticket', 404],
  ['POST', '/api/v1/assistant/mobile/pair/exchange', 404],
  ['GET', '/api/v1/assistant/mobile/devices', 404],
  ['POST', '/api/v1/assistant/mobile/devices/revoke', 404],
  ['POST', '/api/v1/assistant/mobile/upload-to-folder', 404],
];

/** As 11 escritas sob flag: sem credencial o Axum responde 401. */
const FLAG_WRITES = [
  ['DELETE', '/api/v1/assistant/sessions/sess_hud_1'],
  ['PUT', GOVERNANCE],
  ['DELETE', MEMORIES],
  ['POST', '/api/v1/assistant/brain/restore'],
  ['POST', OFFLINE_QUEUE],
  ['POST', '/api/v1/assistant/offline/sync'],
  ['POST', '/api/v1/assistant/notifications/ack'],
  ['POST', '/api/v1/assistant/notifications/ack-all'],
  ['POST', '/api/v1/assistant/automations/outbox/aout_x/ack'],
  ['POST', '/api/v1/assistant/automations/decide'],
  ['POST', '/api/v1/assistant/automations/auto_x/run'],
];

/** Sob runtime de IA: sem provedor o Axum não registra as rotas. */
const RUNTIME_ROUTES = [
  ['POST', '/api/v1/assistant/command'],
  ['POST', '/api/v1/assistant/command/stream'],
];

const children = [];
const log = (message) => console.log(`[contract:axum:assistant] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePorts(count) {
  const servers = [];
  const ports = new Set();
  try {
    while (ports.size < count) {
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      ports.add(server.address().port);
      servers.push(server);
    }
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  }
  return [...ports];
}

function spawnTracked(name, command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const lines = [];
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      lines.push(line);
      if (lines.length > 400) lines.shift();
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);
  const entry = { name, child, lines };
  children.push(entry);
  return entry;
}

async function stopTracked(entry) {
  if (!entry) return;
  const { child, name } = entry;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  log(`encerrando ${name} (pid ${child.pid})`);
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
  await Promise.race([exited, delay(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([exited, delay(2000)]);
  }
}

async function stopAll() {
  for (const entry of [...children].reverse()) {
    await stopTracked(entry);
  }
}

async function waitForHttp(url, timeoutMs, entry) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (entry.child.exitCode !== null) {
      throw new Error(`${entry.name} encerrou antes de responder (code=${entry.child.exitCode})`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.status < 500) return;
    } catch {
      // ainda subindo
    }
    await delay(250);
  }
  throw new Error(`timeout esperando ${entry.name} responder em ${url}`);
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureAxumBinary() {
  log('cargo build -p calmon-api');
  const build = spawnSync(cargoCommand(), ['build', '--quiet', '-p', 'calmon-api'], {
    cwd: RUST_ROOT,
    stdio: 'inherit',
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'calmon-api.exe' : 'calmon-api';
  const binary = path.join(RUST_ROOT, 'target', 'debug', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json, text };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-V';

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.ok(typeof json.session_token === 'string' && json.session_token.length > 0);
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
}

async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      current_password: ADMIN_PASSWORD,
      new_password: ADMIN_PASSWORD_NEW,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `change-password respondeu ${response.status}: ${text}`);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

function expressEnv(port, dataDir, extra) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    SQLITE_DATA_DIR: dataDir,
    STATIC_DIST_DIR: path.join(dataDir, 'static'),
    CALMON_ENABLE_PYTHON_WORKER: '0',
    ADMIN_PASSWORD,
    ...extra,
  };
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Normalização declarada: timestamps ISO viram `<ts>`. */
function normalize(value) {
  if (typeof value === 'string') return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/** Normalização declarada do 422: só o code e as chaves dos campos. */
function normalizeValidation(response) {
  if (response.status !== 422) return response.json;
  const fields = response.json?.error?.fields;
  return {
    code: response.json?.error?.code,
    keys: fields && typeof fields === 'object' ? Object.keys(fields).sort() : [],
  };
}

/** Semeia o mesmo estado determinístico no SQLite já aberto pelo Express. */
function seedDatabase(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'brain.db'));
  try {
    db.exec(`
      -- O schema de intents é criado sob demanda pelo notifier; aqui a tabela
      -- nasce com o MESMO DDL de server/routes/assistantIntents/schema.ts.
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
      INSERT INTO assistant_sessions (id, user_id, title, created_at, updated_at) VALUES
        ('sess_hud_1', 'admin', 'Resumo do dia', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
        ('sess_hud_2', 'admin', 'Planejamento', '2026-01-01T12:00:00.000Z', '2026-01-01T13:00:00.000Z'),
        ('sess_hud_outro', 'outro', 'De outro dono', '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
      INSERT INTO assistant_session_messages (id, session_id, user_id, role, content, created_at) VALUES
        ('amsg_1', 'sess_hud_1', 'admin', 'user', 'Como está o dia?', '2026-01-02T00:00:00.000Z'),
        ('amsg_2', 'sess_hud_1', 'admin', 'assistant', 'Tudo em ordem.', '2026-01-02T00:00:01.000Z'),
        ('amsg_3', 'sess_hud_2', 'admin', 'user', 'Planeje a semana', '2026-01-01T13:00:00.000Z');
      INSERT INTO offline_semantic_cache (id, user_id, question_norm, answer, source_label, updated_at) VALUES
        ('sc_a', 'admin', 'qual a selic', '15% ao ano', 'BCB', '2026-01-03T00:00:00.000Z'),
        ('sc_b', 'admin', 'o que e ipca', '4,5%', 'IBGE', '2026-01-04T00:00:00.000Z'),
        ('sc_c', 'outro', 'segredo', 'x', 'y', '2026-01-05T00:00:00.000Z');
      INSERT INTO assistant_governance_prefs (user_id, autonomy_level, privacy_mode, updated_at) VALUES
        ('admin', 'assisted', 'air_gapped', '2026-01-02T00:00:00.000Z');
      INSERT INTO assistant_privacy_audit (id, user_id, event, detail, created_at) VALUES
        ('aud_1', 'admin', 'governance_updated', 'autonomia=assisted', '2026-01-02T00:00:00.000Z'),
        ('aud_2', 'admin', 'memories_cleared', 'removidos=2', '2026-01-03T00:00:00.000Z');
      INSERT INTO offline_sync_queue (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at) VALUES
        ('oq_1', 'admin', 'nota', '{"titulo":"rascunho"}', 'sha1', 'pending', '2026-01-01T00:00:00.000Z', NULL),
        ('oq_2', 'admin', 'tarefa', '{"titulo":"enviar"}', 'sha2', 'pending', '2026-01-02T00:00:00.000Z', NULL),
        ('oq_3', 'admin', 'nota', '{"titulo":"velho"}', 'sha3', 'synced', '2026-01-03T00:00:00.000Z', '2026-01-04T00:00:00.000Z'),
        ('oq_4', 'outro', 'nota', '{}', 'sha4', 'pending', '2026-01-01T00:00:00.000Z', NULL);
      INSERT INTO assistant_intent_notifications (id, user_id, kind, title, body, source_type, source_id, dedupe_key, status, scheduled_for, created_at, delivered_at) VALUES
        ('ntf_1', 'admin', 'lembrete', 'Beber água', 'Hidrate-se', NULL, NULL, 'd1', 'unread', NULL, '2026-01-01T00:00:00.000Z', NULL),
        ('ntf_2', 'admin', 'tarefa', 'Revisar PR', 'PR 42', NULL, NULL, 'd2', 'unread', NULL, '2026-01-02T00:00:00.000Z', NULL),
        ('ntf_3', 'admin', 'sistema', 'Backup ok', 'Concluído', NULL, NULL, 'd3', 'read', NULL, '2026-01-03T00:00:00.000Z', '2026-01-03T01:00:00.000Z'),
        ('ntf_4', 'outro', 'tarefa', 'De outro', 'x', NULL, NULL, 'd4', 'unread', NULL, '2026-01-04T00:00:00.000Z', NULL);
      INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, last_run_at, decided_at) VALUES
        ('auto_1', 'approved', 'cron', 'abrir calculadora às 09:00', 'admin', '2026-01-05T09:00:00.000Z', '2026-01-01T00:00:00.000Z'),
        ('auto_2', 'rejected', 'manual', 'tocar música', 'admin', NULL, '2026-01-02T00:00:00.000Z'),
        ('auto_3', 'approved', 'cron', 'de outro', 'outro', NULL, '2026-01-03T00:00:00.000Z');
      INSERT INTO assistant_automation_runs (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id) VALUES
        ('run_1', 'auto_1', 'abrir calculadora às 09:00', '2026-01-05T09:00:00.000Z', 'admin', 'queued_for_client', 'app', 'Abertura enfileirada.', 'aout_1'),
        ('run_2', 'auto_1', 'abrir calculadora às 10:00', '2026-01-06T09:00:00.000Z', 'admin', 'executed', 'lock', 'Bloqueou.', NULL),
        ('run_3', 'auto_3', 'de outro', '2026-01-07T09:00:00.000Z', 'outro', 'executed', 'volume', 'x', NULL);
      INSERT INTO assistant_automation_outbox (id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at) VALUES
        ('aout_1', 'admin', 'auto_1', 'app', '{"type":"openApp","target":"calc.exe"}', 'pending', '2026-01-05T09:00:00.000Z', '2026-01-05T09:00:00.000Z'),
        ('aout_2', 'admin', 'auto_1', 'lock', '{"type":"lock"}', 'pending', '2026-01-06T09:00:00.000Z', '2026-01-06T09:00:00.000Z'),
        ('aout_3', 'admin', 'auto_1', 'app', '{"type":"openApp"}', 'acked', '2026-01-07T09:00:00.000Z', '2026-01-07T09:00:00.000Z');
    `);
  } finally {
    db.close();
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-assistant-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-assistant-on-'));

  try {
    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort] = await freePorts(3);
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const expressOnBase = `http://127.0.0.1:${expressOnPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    const expressOffEntry = spawnTracked(
      'express-sem-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOffPort)],
      { cwd: ROOT, env: expressEnv(expressOffPort, dataDirOff, { CALMON_USE_AXUM: '0' }) }
    );
    const expressOnEntry = spawnTracked(
      'express-com-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOnPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressOnPort, dataDirOn, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          // Sem CALMON_RUST_WRITES: as 10 escritas continuam no Express.
        }),
      }
    );
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        // Expõe as escritas do domínio (o proxy segue sem a flag).
        CALMON_RUST_WRITES: 'assistant',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    seedDatabase(dataDirOff);
    seedDatabase(dataDirOn);

    const backends = (route, method = 'GET', options = {}) =>
      Promise.all([
        fetchJson(expressOffBase, route, { method, headers: hOff, ...options }),
        fetchJson(expressOnBase, route, { method, headers: hOn, ...options }),
        fetchJson(axumBase, route, { method, headers: hOn, ...options }),
      ]);

    const assertSame = (responses, label, { normalizeJson = normalize, status = 200 } = {}) => {
      for (const [index, response] of responses.entries()) {
        expectStatus(response, status, `${['Express sem proxy', 'Express com proxy', 'Axum'][index]} ${label}`);
      }
      const [off, on, axum] = responses;
      assert.deepEqual(normalizeJson(on.json), normalizeJson(off.json), `${label}: divergente (proxy × Express)`);
      assert.deepEqual(normalizeJson(axum.json), normalizeJson(off.json), `${label}: divergente (Axum × Express)`);
    };

    // ===================== leituras migradas =====================

    assertSame(await backends(PLAYBOOKS), 'GET playbooks');
    log(`PASS GET ${PLAYBOOKS} → 200 × 3 backends`);

    // Métricas do assistente (admin): snapshot + texto Prometheus.
    assertSame(await backends(METRICS), 'GET metrics');
    log(`PASS GET ${METRICS} → 200 × 3 backends`);

    assertSame(await backends(SESSIONS), 'GET sessions');
    const sessions = (await backends(SESSIONS))[0].json;
    assert.deepEqual(
      sessions.sessions.map((session) => session.id),
      ['sess_hud_1', 'sess_hud_2'],
      'sessões devem vir só do dono, ordenadas por updated_at DESC'
    );
    log(`PASS GET ${SESSIONS} → 200 × 3 backends`);

    assertSame(await backends(SESSION_1), 'GET session detail');
    assertSame(await backends(`${SESSION_1}?messageLimit=1`), 'GET session detail limit=1');
    assertSame(await backends(SESSION_MISSING), 'GET session inexistente', { status: 404 });
    log(`PASS GET ${SESSION_1} → 200/404 × 3 backends`);

    assertSame(await backends(GOVERNANCE), 'GET governance');
    assertSame(await backends(MEMORIES), 'GET brain memories');
    assertSame(await backends(AUDIT), 'GET brain audit');
    assertSame(await backends(BACKUP), 'GET brain backup');
    assertSame(await backends(OFFLINE_QUEUE), 'GET offline queue');
    log('PASS governance/memories/audit/backup/offline-queue → 200 × 3 backends');

    for (const type of ['pessoal', 'profissional', 'pagina']) {
      assertSame(await backends(`${META_SUPPORT}?type=${type}`), `GET meta support ${type}`);
    }
    log(`PASS GET ${META_SUPPORT} → 200 × 3 backends`);

    for (const appName of ['calculadora', 'Calc', 'bloco de notas', 'VS Code', 'vscode', 'spotify', 'navegador', 'cmd', '', '  Explorer  ']) {
      const responses = await backends(APP_CHECK, 'POST', { body: { app: appName } });
      assertSame(responses, `POST app-check ${JSON.stringify(appName)}`);
    }
    log(`PASS POST ${APP_CHECK} → 10 apps × 3 backends`);

    for (const volume of [0, 33.6, 100, 50.5]) {
      const responses = await backends(VOLUME, 'POST', { body: { volume } });
      assertSame(responses, `POST volume-clamp ${volume}`);
    }
    for (const body of [{ volume: -3 }, { volume: 101 }, { volume: 'abc' }, {}, { volume: 10, extra: 1 }]) {
      const responses = await backends(VOLUME, 'POST', { body });
      for (const response of responses) {
        expectStatus(response, 422, `POST volume-clamp ${JSON.stringify(body)}`);
        assert.equal(response.json.error.code, 'validation_error');
      }
      assert.deepEqual(
        normalizeValidation(responses[1]),
        normalizeValidation(responses[0]),
        `422 divergente (proxy × Express): ${JSON.stringify(body)}`
      );
      assert.deepEqual(
        normalizeValidation(responses[2]),
        normalizeValidation(responses[0]),
        `422 divergente (Axum × Express): ${JSON.stringify(body)}`
      );
    }
    log(`PASS POST ${VOLUME} → 200/422 × 3 backends`);

    assertSame(await backends(LOCK_COMMAND), 'GET lock-command');
    log(`PASS GET ${LOCK_COMMAND} → 200 × 3 backends`);

    const card = await backends(ACTION_CARD, 'POST', {
      body: { id: 'act_fixed', title: 'Aprovar', body: 'Confirma?' },
    });
    assertSame(card, 'POST action-card');
    const cardDefault = await backends(ACTION_CARD, 'POST', { body: {} });
    const normalizeCard = (payload) => ({ ...payload, id: '<id>' });
    assert.deepEqual(normalizeCard(cardDefault[1].json), normalizeCard(cardDefault[0].json));
    assert.deepEqual(normalizeCard(cardDefault[2].json), normalizeCard(cardDefault[0].json));
    log(`PASS POST ${ACTION_CARD} → 200 × 3 backends`);

    assertSame(await backends(NOTIFICATIONS), 'GET notifications unread');
    assertSame(await backends(`${NOTIFICATIONS}?status=all`), 'GET notifications all');
    assertSame(await backends(AUTOMATIONS), 'GET automations');
    assertSame(await backends(AUTOMATION_RUNS), 'GET automation runs');
    assertSame(await backends(OUTBOX), 'GET outbox');
    assertSame(await backends(`${OUTBOX}?limit=1`), 'GET outbox limit=1');
    log('PASS notifications/automations/runs/outbox → 200 × 3 backends');

    // --- 401 das 17 leituras migradas (off/on/Axum) ---
    for (const [method, route, body] of [
      ['GET', PLAYBOOKS],
      ['GET', METRICS],
      ['GET', SESSIONS],
      ['GET', SESSION_1],
      ['GET', GOVERNANCE],
      ['GET', MEMORIES],
      ['GET', AUDIT],
      ['GET', BACKUP],
      ['GET', OFFLINE_QUEUE],
      ['GET', META_SUPPORT],
      ['POST', APP_CHECK, { app: 'calc' }],
      ['POST', VOLUME, { volume: 10 }],
      ['GET', LOCK_COMMAND],
      ['POST', ACTION_CARD, {}],
      ['GET', NOTIFICATIONS],
      ['GET', AUTOMATIONS],
      ['GET', AUTOMATION_RUNS],
      ['GET', OUTBOX],
    ]) {
      const responses = await Promise.all([
        fetchJson(expressOffBase, route, { method, ...(body ? { body } : {}) }),
        fetchJson(expressOnBase, route, { method, ...(body ? { body } : {}) }),
        fetchJson(axumBase, route, { method, ...(body ? { body } : {}) }),
      ]);
      for (const response of responses) expectStatus(response, 401, `${method} ${route} sem sessão`);
      assert.deepEqual(responses[1].json, responses[0].json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(responses[2].json, responses[0].json, `401 divergente (Axum × Express) em ${route}`);
    }
    log('PASS 401 nas 17 leituras migradas (Express off/on e Axum idênticos)');

    // --- 403 CSRF cookie-only num POST migrado ---
    const csrf = await Promise.all([
      fetchJson(expressOffBase, VOLUME, { method: 'POST', headers: { cookie: sessionOff.cookie }, body: { volume: 10 } }),
      fetchJson(expressOnBase, VOLUME, { method: 'POST', headers: { cookie: sessionOn.cookie }, body: { volume: 10 } }),
      fetchJson(axumBase, VOLUME, { method: 'POST', headers: { cookie: sessionOn.cookie }, body: { volume: 10 } }),
    ]);
    for (const response of csrf) expectStatus(response, 403, `POST ${VOLUME} cookie sem CSRF`);
    assert.deepEqual(csrf[1].json, csrf[0].json, '403 CSRF divergente (proxy × Express)');
    assert.deepEqual(csrf[2].json, csrf[0].json, '403 CSRF divergente (Axum × Express)');
    log(`PASS POST ${VOLUME} → 403 CSRF × 3 backends`);

    // ===================== escritas sob flag + adiadas + runtime =====================
    // Sem credencial o Axum autentica antes do handler: prova que as rotas
    // existem sob a flag sem disparar a escrita.
    for (const [method, route] of FLAG_WRITES) {
      const hasBody = method !== 'GET' && method !== 'DELETE';
      const off = await fetchJson(expressOffBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      const on = await fetchJson(expressOnBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      assert.equal(off.status, on.status, `${method} ${route}: status divergente (proxy × Express)`);
      assert.deepEqual(on.json, off.json, `${method} ${route}: corpo divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      expectStatus(axum, 401, `Axum ${method} ${route} sem credencial`);
    }
    for (const [method, route, axumStatus] of [...DEFERRED, ...RUNTIME_ROUTES.map(([m, r]) => [m, r, 404])]) {
      const hasBody = method !== 'GET' && method !== 'DELETE';
      const off = await fetchJson(expressOffBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      const on = await fetchJson(expressOnBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      assert.equal(off.status, on.status, `${method} ${route}: status divergente (proxy × Express)`);
      assert.deepEqual(on.json, off.json, `${method} ${route}: corpo divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, route, {
        method,
        headers: hOn,
        ...(hasBody ? { body: {} } : {}),
      });
      assert.equal(
        axum.status,
        axumStatus,
        `Axum ${method} ${route}: esperado ${axumStatus}, veio ${axum.status}: ${axum.text}`
      );
    }
    // Webhook público migrado: o Express mantém o contrato e o Axum registra a
    // rota (o status autenticado do Axum depende do executor e não é comparado).
    {
      const route = '/api/v1/assistant/automations/webhook/auto_x';
      const off = await fetchJson(expressOffBase, route, { method: 'POST', body: {} });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', body: {} });
      const axum = await fetchJson(axumBase, route, { method: 'POST', body: {} });
      assert.equal(on.status, off.status, `webhook status divergente (proxy × Express)`);
      assert.deepEqual(on.json, off.json, 'webhook corpo divergente (proxy × Express)');
      assert.notEqual(axum.status, 404, 'webhook deveria estar registrado no Axum');
    }
    log(
      `PASS ${FLAG_WRITES.length} escritas sob flag (Axum 401) + ${DEFERRED.length} adiadas e ${RUNTIME_ROUTES.length} de IA (Axum 404) + webhook`
    );

    // Nenhum fallback silencioso durante o contrato inteiro.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio assistant completo (46 rotas: 19 leituras + 11 sob flag + 2 de IA; 14 adiadas documentadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:assistant] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
