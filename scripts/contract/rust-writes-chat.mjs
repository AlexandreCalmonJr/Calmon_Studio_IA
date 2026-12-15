#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `chat` (Fase 4/5, Lote O).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=chat`: PATCH/DELETE de sessão e POST fork/branch são
 *     atendidos pelo Axum (proxy do Express, sem fallback);
 *  2. escrita via Axum → estado confirmado direto no SQLite (e leitura Express);
 *  3. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  4. Axum morto → 503 `writer_unavailable`, NENHUM fallback e nada gravado;
 *  5. flag desligada → o Node volta a escrever e o Axum não expõe as escritas;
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

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-C';

const children = [];
const log = (message) => console.log(`[rust-writes:chat] ${message}`);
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

function query(dbFile, sql, params = []) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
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

/** Semeia a sessão do admin e duas mensagens (uma inativa) antes do boot. */
function seedChatDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato de escrita chat',
    assistantName: 'calmon',
  });
  try {
    store.upsertChatSessionRecord({
      id: 'sess_flag_1',
      user_id: 'admin',
      title: 'Sessão da flag',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    for (const [id, role, content, parent, active, createdAt] of [
      ['m_flag_1', 'user', 'pergunta da flag', null, 1, '2026-01-01T00:00:01.000Z'],
      ['m_flag_2', 'assistant', 'resposta ativa', 'm_flag_1', 1, '2026-01-01T00:00:02.000Z'],
      ['m_flag_3', 'assistant', 'ramo alternativo', 'm_flag_1', 0, '2026-01-01T00:00:03.000Z'],
    ]) {
      store.appendChatMessageRecord({
        id,
        session_id: 'sess_flag_1',
        user_id: 'admin',
        role,
        content,
        parent_message_id: parent,
        is_active_branch: active,
        created_at: createdAt,
      });
    }
  } finally {
    store.close();
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-chat-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');

  try {
    seedChatDatabase(dataDir);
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
      CALMON_RUST_WRITES: 'chat',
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
          CALMON_RUST_WRITES: 'chat',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const token = await localSession(expressBase);
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };

    // (1) PATCH via Axum → (2) estado no SQLite e leitura via proxy.
    const patched = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: auth,
      body: { title: 'Renomeada pelo Axum', pinned: true },
    });
    expectStatus(patched, 200, 'PATCH /chat/sessions/:id via Axum');
    assert.equal(patched.json.session.title, 'Renomeada pelo Axum');
    const dbSession = query(dbFile, 'SELECT title, pinned FROM chat_sessions WHERE id = ?', [
      'sess_flag_1',
    ])[0];
    assert.equal(dbSession.title, 'Renomeada pelo Axum');
    assert.equal(Number(dbSession.pinned), 1);
    const readBack = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      headers: auth,
    });
    expectStatus(readBack, 200, 'GET /chat/sessions/:id após PATCH');
    assert.equal(readBack.json.title, 'Renomeada pelo Axum');
    log('PASS PATCH Axum → SQLite → leitura confirma');

    // (3) fork via Axum cria sessão + mensagens clonadas.
    const forked = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1/fork', {
      method: 'POST',
      headers: auth,
      body: { title: 'Cópia sob flag' },
    });
    expectStatus(forked, 201, 'POST /chat/sessions/:id/fork via Axum');
    const forkId = forked.json.session.session_id;
    assert.equal(forked.json.session.copied_messages, 2);
    const forkRow = query(dbFile, 'SELECT title FROM chat_sessions WHERE id = ?', [forkId])[0];
    assert.equal(forkRow.title, 'Cópia sob flag');
    assert.equal(
      query(dbFile, 'SELECT COUNT(*) AS total FROM chat_messages WHERE session_id = ?', [forkId])[0]
        .total,
      2
    );
    log('PASS fork Axum → 2 mensagens clonadas');

    // (4) branch via Axum alterna o ramo ativo.
    const branched = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1/branch', {
      method: 'POST',
      headers: auth,
      body: { message_id: 'm_flag_3' },
    });
    expectStatus(branched, 200, 'POST /chat/sessions/:id/branch via Axum');
    assert.equal(branched.json.switched, true);
    assert.equal(
      Number(
        query(dbFile, 'SELECT is_active_branch FROM chat_messages WHERE id = ?', ['m_flag_3'])[0]
          .is_active_branch
      ),
      1
    );
    log('PASS branch Axum → m_flag_3 ativa');

    // (5) DELETE via Axum remove a sessão do fork.
    const deleted = await fetchJson(expressBase, `/api/v1/chat/sessions/${forkId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deleted, 200, 'DELETE /chat/sessions/:id via Axum');
    assert.equal(deleted.json.deleted, true);
    assert.equal(
      query(dbFile, 'SELECT COUNT(*) AS total FROM chat_sessions WHERE id = ?', [forkId])[0].total,
      0
    );
    log('PASS DELETE Axum → sessão do fork removida');

    // (6) segunda instância: o lease está ocupado → escrita recusada.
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
    const refused = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: auth,
      body: { title: 'Não pode gravar' },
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
      query(dbFile, 'SELECT title FROM chat_sessions WHERE id = ?', ['sess_flag_1'])[0].title,
      'Renomeada pelo Axum',
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: auth,
      body: { title: 'Depois do lease' },
    });
    expectStatus(retried, 200, 'PATCH após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 200`);

    // (7) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: auth,
      body: { title: 'Sem Axum' },
    });
    expectStatus(unavailable, 503, 'PATCH com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(
      query(dbFile, 'SELECT title FROM chat_sessions WHERE id = ?', ['sess_flag_1'])[0].title,
      'Depois do lease',
      'sem Axum a escrita NÃO pode cair no Express'
    );
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (8) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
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

    const nodePatched = await fetchJson(expressBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: authOff,
      body: { title: 'Pelo Node' },
    });
    expectStatus(nodePatched, 200, 'PATCH pelo Express com a flag desligada');
    assert.equal(
      query(dbFile, 'SELECT title FROM chat_sessions WHERE id = ?', ['sess_flag_1'])[0].title,
      'Pelo Node'
    );
    log('PASS flag desligada → Node atende e grava (200)');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundaryPatch = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'PATCH',
      headers: authOff,
      body: { title: 'x' },
    });
    expectStatus(boundaryPatch, 405, 'PATCH no Axum sem flag');
    const boundaryFork = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_flag_1/fork', {
      method: 'POST',
      headers: authOff,
      body: {},
    });
    expectStatus(boundaryFork, 404, 'POST fork no Axum sem flag');
    const boundaryDelete = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_flag_1', {
      method: 'DELETE',
      headers: authOff,
    });
    expectStatus(boundaryDelete, 405, 'DELETE no Axum sem flag');
    log('PASS Axum sem flag → PATCH/DELETE 405 e fork 404');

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
    console.error(`[rust-writes:chat] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
