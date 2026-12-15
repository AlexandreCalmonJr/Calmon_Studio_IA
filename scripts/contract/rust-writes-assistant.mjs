#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `assistant` (Fase 4/5, Lote S).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=assistant`: as 10 escritas migradas são atendidas
 *     pelo Axum via proxy, sem fallback, e a leitura seguinte (Express ou
 *     SQLite direto) confirma cada uma;
 *  2. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  3. Axum morto → 503 `writer_unavailable`, NENHUM fallback para o Express e
 *     nada gravado;
 *  4. flag desligada → o Node volta a escrever e o Axum não expõe as rotas;
 *  5. `quick_check` final.
 *
 * Encerra todos os processos no finally; nenhum banco real é tocado.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-A';

const children = [];
const log = (message) => console.log(`[rust-writes:assistant] ${message}`);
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
  for (const entry of [...children].reverse()) await stopTracked(entry);
}

async function waitExit(entry) {
  if (entry.child.exitCode !== null || entry.child.signalCode !== null) return entry.child.exitCode;
  const [code] = await once(entry.child, 'exit');
  return code;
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

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error(`timeout esperando: ${label}`);
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureCargoExample(example) {
  log(`cargo build -p calmon-storage --example ${example}`);
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', example],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? `${example}.exe` : example;
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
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

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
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

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.equal(json.status, 'authenticated', `auth/local inesperado: ${text}`);
  return json.session_token;
}

async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: ADMIN_PASSWORD, new_password: ADMIN_PASSWORD_NEW }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200, `change-password respondeu ${response.status}`);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function openDb(dbFile) {
  return new DatabaseSync(dbFile);
}

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
  } finally {
    db.close();
  }
}

function readScalar(dbFile, sql, params = []) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db.prepare(sql).get(...params);
    return row ? Object.values(row)[0] : null;
  } finally {
    db.close();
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

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

/** Semeia as linhas que as escritas vão mutar (mesmo banco do Express/Axum). */
function seedDomain(dbFile) {
  const db = openDb(dbFile);
  try {
    db.exec(`
      -- O schema de intents é criado sob demanda pelo notifier no Express.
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
      INSERT INTO assistant_sessions (id, user_id, title, created_at, updated_at) VALUES
        ('sess_write', 'admin', 'Para apagar', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO assistant_session_messages (id, session_id, user_id, role, content, created_at) VALUES
        ('amsg_write', 'sess_write', 'admin', 'user', 'oi', '2026-01-01T00:00:00.000Z');
      INSERT INTO offline_semantic_cache (id, user_id, question_norm, answer, source_label, updated_at) VALUES
        ('sc_write', 'admin', 'pergunta antiga', 'resposta antiga', 'Local', '2026-01-01T00:00:00.000Z');
      INSERT INTO assistant_intent_notifications (id, user_id, kind, title, body, status, created_at) VALUES
        ('ntf_write', 'admin', 'tarefa', 'Ack', 'Corpo', 'unread', '2026-01-01T00:00:00.000Z');
      INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at) VALUES
        ('auto_write', 'approved', 'cron', 'regra antiga', 'admin', '2026-01-01T00:00:00.000Z');
      INSERT INTO assistant_automation_outbox (id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at) VALUES
        ('aout_write', 'admin', 'auto_write', 'app', '{"type":"openApp"}', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
  } finally {
    db.close();
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-assistant-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');

  try {
    const binary = ensureAxumBinary();
    const leaseHolder = ensureCargoExample('writer-lease-hold');
    const [expressPort, axumPort] = await freePorts(2);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: dbFile,
      CALMON_RUST_WRITES: 'assistant',
      CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
      CALMON_WRITER_LEASE_STALE_MS: '1500',
    };

    // --- flag LIGADA: Express (proxy de escrita) + Axum escritor ---
    const expressOn = spawnTracked(
      'express-writes-on',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'assistant',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const token = await localSession(expressBase);
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };
    seedDomain(dbFile);

    // (1) DELETE /assistant/sessions/:sessionId via Axum → 404 na repetição.
    const deleted = await fetchJson(expressBase, '/api/v1/assistant/sessions/sess_write', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deleted, 200, 'DELETE /assistant/sessions/:id via Axum');
    assert.deepEqual(deleted.json, { deleted: true, sessionId: 'sess_write' });
    assert.equal(
      readScalar(dbFile, "SELECT COUNT(*) FROM assistant_sessions WHERE id = 'sess_write'"),
      0,
      'sessão apagada no SQLite'
    );
    assert.equal(
      readScalar(dbFile, "SELECT COUNT(*) FROM assistant_session_messages WHERE session_id = 'sess_write'"),
      0,
      'mensagens apagadas no SQLite'
    );
    const deletedAgain = await fetchJson(expressBase, '/api/v1/assistant/sessions/sess_write', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedAgain, 404, 'DELETE repetido');
    assert.equal(deletedAgain.json.error, 'session_not_found');
    log('PASS DELETE /assistant/sessions/:id (Axum → SQLite; repetição 404)');

    // (2) PUT /assistant/governance.
    const governance = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: auth,
      body: { autonomyLevel: 'policy_autonomous' },
    });
    expectStatus(governance, 200, 'PUT /assistant/governance');
    assert.deepEqual(governance.json, {
      autonomyLevel: 'policy_autonomous',
      privacyMode: 'hybrid_redacted',
    });
    assert.equal(
      readScalar(dbFile, "SELECT autonomy_level FROM assistant_governance_prefs WHERE user_id = 'admin'"),
      'policy_autonomous',
      'governança gravada no SQLite'
    );
    const governanceInvalid = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: auth,
      body: { autonomyLevel: 'invalido' },
    });
    expectStatus(governanceInvalid, 422, 'PUT /assistant/governance inválido');
    log('PASS PUT /assistant/governance (200 grava; 422 valida)');

    // (3) DELETE /assistant/brain/memories.
    const cleared = await fetchJson(expressBase, '/api/v1/assistant/brain/memories', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(cleared, 200, 'DELETE /assistant/brain/memories');
    assert.deepEqual(cleared.json, { cleared: 1 });
    assert.equal(
      readScalar(dbFile, "SELECT COUNT(*) FROM offline_semantic_cache WHERE user_id = 'admin'"),
      0,
      'cache limpa no SQLite'
    );
    log('PASS DELETE /assistant/brain/memories (Axum → SQLite)');

    // (4) POST /assistant/brain/restore.
    const restoreMemories = [
      { question_norm: 'restaurada', answer: 'a', source_label: 'Backup' },
    ];
    const restoreSha = crypto.createHash('sha256').update(JSON.stringify(restoreMemories)).digest('hex');
    const restored = await fetchJson(expressBase, '/api/v1/assistant/brain/restore', {
      method: 'POST',
      headers: auth,
      body: { memories: restoreMemories, sha256: restoreSha },
    });
    expectStatus(restored, 200, 'POST /assistant/brain/restore');
    assert.deepEqual(restored.json, { ok: true, restoredCount: 1 });
    const mismatched = await fetchJson(expressBase, '/api/v1/assistant/brain/restore', {
      method: 'POST',
      headers: auth,
      body: { memories: restoreMemories, sha256: 'errado' },
    });
    expectStatus(mismatched, 400, 'POST /assistant/brain/restore sha errado');
    assert.equal(mismatched.json.code, 'BACKUP_SHA256_MISMATCH');
    log('PASS POST /assistant/brain/restore (SHA-256 confere; mismatch 400)');

    // (5) Fila offline: POST enfileira e POST sync marca.
    const enqueued = await fetchJson(expressBase, '/api/v1/assistant/offline/queue', {
      method: 'POST',
      headers: auth,
      body: { entityType: 'nota', payload: { titulo: 'rascunho' } },
    });
    expectStatus(enqueued, 201, 'POST /assistant/offline/queue');
    const itemId = enqueued.json.item.id;
    assert.ok(itemId.startsWith('oq_'));
    const synced = await fetchJson(expressBase, '/api/v1/assistant/offline/sync', {
      method: 'POST',
      headers: auth,
      body: { ids: [itemId] },
    });
    expectStatus(synced, 200, 'POST /assistant/offline/sync');
    assert.deepEqual(synced.json, { synced: 1 });
    assert.equal(
      readScalar(dbFile, "SELECT status FROM offline_sync_queue WHERE id = ?", [itemId]),
      'synced',
      'fila sincronizada no SQLite'
    );
    log('PASS POST /assistant/offline/queue + /sync (Axum → SQLite)');

    // (6) Notificações: ack individual e ack-all.
    const acked = await fetchJson(expressBase, '/api/v1/assistant/notifications/ack', {
      method: 'POST',
      headers: auth,
      body: { id: 'ntf_write' },
    });
    expectStatus(acked, 200, 'POST /assistant/notifications/ack');
    assert.deepEqual(acked.json, { acked: true });
    const ackedAgain = await fetchJson(expressBase, '/api/v1/assistant/notifications/ack', {
      method: 'POST',
      headers: auth,
      body: { id: 'ntf_write' },
    });
    expectStatus(ackedAgain, 404, 'POST ack repetido');
    {
      const db = openDb(dbFile);
      try {
        db.exec(
          "INSERT INTO assistant_intent_notifications (id, user_id, kind, title, body, status, created_at) VALUES ('ntf_write_2','admin','tarefa','Ack 2','Corpo','unread','2026-01-02T00:00:00.000Z')"
        );
      } finally {
        db.close();
      }
    }
    const ackAll = await fetchJson(expressBase, '/api/v1/assistant/notifications/ack-all', {
      method: 'POST',
      headers: auth,
    });
    expectStatus(ackAll, 200, 'POST /assistant/notifications/ack-all');
    assert.deepEqual(ackAll.json, { cleared: 1 });
    log('PASS POST /assistant/notifications/ack + /ack-all (Axum → SQLite)');

    // (7) Outbox ack.
    const outboxAck = await fetchJson(
      expressBase,
      '/api/v1/assistant/automations/outbox/aout_write/ack',
      { method: 'POST', headers: auth, body: { status: 'delivered' } }
    );
    expectStatus(outboxAck, 200, 'POST outbox ack');
    assert.deepEqual(outboxAck.json, { id: 'aout_write', status: 'delivered' });
    assert.equal(
      readScalar(dbFile, "SELECT status FROM assistant_automation_outbox WHERE id = 'aout_write'"),
      'delivered',
      'outbox atualizado no SQLite'
    );
    log('PASS POST /assistant/automations/outbox/:id/ack (Axum → SQLite)');

    // (8) Decide.
    const decide = await fetchJson(expressBase, '/api/v1/assistant/automations/decide', {
      method: 'POST',
      headers: auth,
      body: { id: 'auto_decide', decision: 'approve', rule: { triggerType: 'cron', actionPt: 'nova' } },
    });
    expectStatus(decide, 200, 'POST /assistant/automations/decide');
    assert.equal(decide.json.status, 'approved');
    assert.equal(
      readScalar(dbFile, "SELECT status FROM assistant_automations WHERE id = 'auto_decide'"),
      'approved',
      'automação decidida no SQLite'
    );
    log('PASS POST /assistant/automations/decide (Axum → SQLite)');

    // (9) segunda instância: o lease está ocupado → escrita recusada.
    const holder = spawnTracked('lease-holder', leaseHolder, ['--dir', dataDir, '--ms', '6000']);
    await waitFor(
      () => {
        try {
          const meta = JSON.parse(fs.readFileSync(leaseFile, 'utf8'));
          return meta.released === false && meta.owner?.pid === holder.child.pid;
        } catch {
          return false;
        }
      },
      15_000,
      'segundo escritor adquirir o lease'
    );
    const refused = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: auth,
      body: { privacyMode: 'cloud_full' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    assert.equal(
      readScalar(dbFile, "SELECT privacy_mode FROM assistant_governance_prefs WHERE user_id = 'admin'"),
      'hybrid_redacted',
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: auth,
      body: { privacyMode: 'cloud_full' },
    });
    expectStatus(retried, 200, 'PUT /assistant/governance após liberar o lease');
    assert.equal(retried.json.privacyMode, 'cloud_full');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 200`);

    // (10) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: auth,
      body: { privacyMode: 'air_gapped' },
    });
    expectStatus(unavailable, 503, 'PUT /assistant/governance com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(
      readScalar(dbFile, "SELECT privacy_mode FROM assistant_governance_prefs WHERE user_id = 'admin'"),
      'cloud_full',
      'sem Axum a escrita NÃO pode cair no Express'
    );
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (11) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
    await stopTracked(expressOn);
    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, { CALMON_USE_AXUM: '0', CALMON_RUST_WRITES: '' }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const tokenOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': tokenOff };

    const nodeWrite = await fetchJson(expressBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: authOff,
      body: { privacyMode: 'air_gapped' },
    });
    expectStatus(nodeWrite, 200, 'PUT pelo Express com a flag desligada');
    assert.equal(nodeWrite.json.privacyMode, 'air_gapped');
    assert.equal(
      readScalar(dbFile, "SELECT privacy_mode FROM assistant_governance_prefs WHERE user_id = 'admin'"),
      'air_gapped'
    );
    log('PASS flag desligada → Node atende e grava (200)');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundaryPut = await fetchJson(axumBase, '/api/v1/assistant/governance', {
      method: 'PUT',
      headers: authOff,
      body: {},
    });
    expectStatus(boundaryPut, 405, 'PUT /assistant/governance no Axum sem flag');
    const boundaryDelete = await fetchJson(axumBase, '/api/v1/assistant/sessions/sess_x', {
      method: 'DELETE',
      headers: authOff,
    });
    expectStatus(boundaryDelete, 405, 'DELETE /assistant/sessions/:id no Axum sem flag');
    const boundarySync = await fetchJson(axumBase, '/api/v1/assistant/offline/sync', {
      method: 'POST',
      headers: authOff,
      body: {},
    });
    expectStatus(boundarySync, 404, 'POST /assistant/offline/sync no Axum sem flag');
    const readOff = await fetchJson(axumBase, '/api/v1/assistant/governance', {
      headers: authOff,
    });
    expectStatus(readOff, 200, 'GET /assistant/governance no Axum sem flag (leitura migrada)');
    log('PASS Axum sem flag → escritas 405/404, leitura 200');

    assert.equal(quickCheck(dbFile), 'ok', 'quick_check final');
    log('PASS quick_check final ok');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:assistant] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
