#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `studios` (Fase 4/5, Lote L).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=studios`: as 5 escritas (coding messages POST/DELETE,
 *     approvals decide, mock-server endpoints POST/DELETE) são atendidas pelo
 *     Axum via proxy do Express, sem fallback;
 *  2. escrita Axum → leitura via proxy confirma (messages GET, mock GET) e o
 *     snapshot do SQLite fica igual ao esperado;
 *  3. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  4. Axum morto → 503 `writer_unavailable`, NENHUM fallback e nada gravado;
 *  5. flag desligada → o Node volta a escrever e o Axum não expõe as rotas;
 *  6. `quick_check` final.
 *
 * Encerra todos os processos no finally; nenhum banco real é tocado.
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
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';

const children = [];
const log = (message) => console.log(`[rust-writes:studios] ${message}`);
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

function ensureLeaseHolderBinary() {
  log('cargo build -p calmon-storage --example writer-lease-hold');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'writer-lease-hold'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build do lease-holder falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'writer-lease-hold.exe' : 'writer-lease-hold';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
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

function readOnly(dbFile, fn) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function codingMessageCount(dbFile, sessionId) {
  return readOnly(dbFile, (db) =>
    db
      .prepare('SELECT COUNT(*) AS total FROM coding_session_messages WHERE session_id = ?')
      .get(sessionId).total
  );
}

function snapshot(dbFile, namespace) {
  return readOnly(dbFile, (db) => {
    const row = db
      .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
      .get(namespace);
    return row ? JSON.parse(row.payload_json) : null;
  });
}

function quickCheck(dbFile) {
  return readOnly(dbFile, (db) => Object.values(db.prepare('PRAGMA quick_check(1)').get())[0]);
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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-studios-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');

  try {
    const binary = ensureAxumBinary();
    const leaseHolder = ensureLeaseHolderBinary();
    const [expressPort, axumPort] = await freePorts(2);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: dbFile,
      CALMON_RUST_WRITES: 'studios',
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
          CALMON_RUST_WRITES: 'studios',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const token = await localSession(expressBase);
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };

    // (1) coding messages POST via Axum → GET via proxy confirma.
    const appended = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-flag/messages', {
      method: 'POST',
      headers: auth,
      body: { content: '  mensagem sob flag  ', project_id: 'proj-1', tool_calls: [{ id: 't1' }] },
    });
    expectStatus(appended, 201, 'POST coding message via Axum');
    assert.equal(appended.json.status, 'saved');
    assert.equal(appended.json.message.content, 'mensagem sob flag');
    const listed = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-flag/messages', {
      headers: auth,
    });
    expectStatus(listed, 200, 'GET coding messages');
    assert.equal(listed.json.messages.length, 1);
    assert.equal(listed.json.messages[0].content, 'mensagem sob flag');
    assert.deepEqual(listed.json.messages[0].tool_calls, [{ id: 't1' }]);
    assert.equal(codingMessageCount(dbFile, 'sess-flag'), 1);
    log('PASS coding message: POST Axum → GET confirma');

    // (2) mock endpoint POST via Axum → GET via proxy confirma (memória
    // recarregada do snapshot após 2xx).
    const createdMock = await fetchJson(expressBase, '/api/v1/mock-server/endpoints', {
      method: 'POST',
      headers: auth,
      body: { name: 'Sob flag', method: 'PUT', path: 'api/flag', status_code: 202 },
    });
    expectStatus(createdMock, 201, 'POST mock endpoint via Axum');
    const mockId = createdMock.json.id;
    const mockList = await fetchJson(expressBase, '/api/v1/mock-server/endpoints', {
      headers: auth,
    });
    expectStatus(mockList, 200, 'GET mock endpoints');
    assert.ok(mockList.json.some((entry) => entry.id === mockId), 'mock criado deve aparecer no GET');
    assert.ok(
      snapshot(dbFile, 'mock_endpoints').some((entry) => entry.id === mockId),
      'snapshot deve conter o mock criado'
    );
    log('PASS mock endpoint: POST Axum → GET/snapshot confirmam');

    // (3) approvals decide via Axum: o item é semeado direto no snapshot
    // (não há rota pública que crie approvals) e o decide persiste o status.
    {
      const db = new DatabaseSync(dbFile);
      try {
        db.exec('PRAGMA busy_timeout=5000;');
        const approvals = snapshot(dbFile, 'approvals') ?? [];
        approvals.push({ id: 'ap-contrato', status: 'pending' });
        db.prepare(
          `INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
           VALUES ('approvals', ?, ?)
           ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
        ).run(JSON.stringify(approvals), new Date().toISOString());
      } finally {
        db.close();
      }
      const decided = await fetchJson(expressBase, '/api/v1/coding/approvals/ap-contrato/decide', {
        method: 'POST',
        headers: auth,
        body: { action: 'approve' },
      });
      expectStatus(decided, 200, 'POST approval decide via Axum');
      assert.deepEqual(decided.json, { status: 'approved', id: 'ap-contrato' });
      assert.equal(
        snapshot(dbFile, 'approvals').find((entry) => entry.id === 'ap-contrato').status,
        'approved'
      );
      log('PASS approval decide: Axum persiste o status no snapshot');
    }

    // (4) DELETE mock e DELETE coding messages via Axum.
    const deletedMock = await fetchJson(
      expressBase,
      `/api/v1/mock-server/endpoints/${mockId}`,
      { method: 'DELETE', headers: auth }
    );
    expectStatus(deletedMock, 200, 'DELETE mock endpoint via Axum');
    assert.deepEqual(deletedMock.json, { deleted: true });
    assert.ok(
      !(snapshot(dbFile, 'mock_endpoints') ?? []).some((entry) => entry.id === mockId),
      'mock apagado não pode permanecer no snapshot'
    );
    const cleared = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-flag/messages', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(cleared, 200, 'DELETE coding messages via Axum');
    assert.deepEqual(cleared.json, { deleted: 1 });
    assert.equal(codingMessageCount(dbFile, 'sess-flag'), 0);
    log('PASS DELETEs: mock e coding messages pelo Axum');

    // (5) segunda instância: o lease está ocupado → escrita recusada.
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
    const refused = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-recusada/messages', {
      method: 'POST',
      headers: auth,
      body: { content: 'não deve gravar' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    assert.equal(codingMessageCount(dbFile, 'sess-recusada'), 0, 'a escrita recusada não pode gravar');
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-recusada/messages', {
      method: 'POST',
      headers: auth,
      body: { content: 'depois do lease' },
    });
    expectStatus(retried, 201, 'coding message após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 201`);

    // (6) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, '/api/v1/coding/sessions/sess-sem-axum/messages', {
      method: 'POST',
      headers: auth,
      body: { content: 'não deve gravar' },
    });
    expectStatus(unavailable, 503, 'POST com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(
      codingMessageCount(dbFile, 'sess-sem-axum'),
      0,
      'sem Axum a escrita NÃO pode cair no Express'
    );
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (7) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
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

    const nodeAppended = await fetchJson(
      expressBase,
      '/api/v1/coding/sessions/sess-node/messages',
      { method: 'POST', headers: authOff, body: { content: 'mensagem do node' } }
    );
    expectStatus(nodeAppended, 201, 'POST coding message pelo Express com a flag desligada');
    assert.equal(codingMessageCount(dbFile, 'sess-node'), 1);
    log('PASS flag desligada → Node atende e grava (201)');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundaryAppend = await fetchJson(axumBase, '/api/v1/coding/sessions/sess-x/messages', {
      method: 'POST',
      headers: authOff,
      body: { content: 'x' },
    });
    expectStatus(boundaryAppend, 405, 'POST coding messages no Axum sem flag');
    const boundaryMock = await fetchJson(axumBase, '/api/v1/mock-server/endpoints', {
      method: 'POST',
      headers: authOff,
      body: {},
    });
    expectStatus(boundaryMock, 405, 'POST mock endpoints no Axum sem flag');
    const boundaryDecide = await fetchJson(
      axumBase,
      '/api/v1/coding/approvals/ap-contrato/decide',
      { method: 'POST', headers: authOff, body: { action: 'approve' } }
    );
    expectStatus(boundaryDecide, 404, 'POST approval decide no Axum sem flag');
    const readOff = await fetchJson(axumBase, '/api/v1/coding/sessions/sess-node/messages', {
      headers: authOff,
    });
    expectStatus(readOff, 200, 'GET coding messages no Axum sem flag (leitura migrada)');
    assert.equal(readOff.json.messages.length, 1);
    log('PASS Axum sem flag → escritas 405/405/404, leitura 200');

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
    console.error(`[rust-writes:studios] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
