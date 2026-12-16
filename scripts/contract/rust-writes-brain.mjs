#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `brain` (Fase 5, Lote T).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=brain`: as 6 escritas SQLite do Cérebro (identidade,
 *     perfis e registro MCP) são atendidas pelo Axum via proxy do Express,
 *     sem fallback;
 *  2. escrita via Axum → leitura via Express confirma (SQLite direto);
 *  3. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  4. Axum morto → 503 `writer_unavailable`, NENHUM fallback para o Express e
 *     nada gravado;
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
const log = (message) => console.log(`[rust-writes:brain] ${message}`);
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

function readDb(dbFile, fn) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const profileIds = (dbFile) =>
  readDb(dbFile, (db) => db.prepare('SELECT id FROM brain_profiles').all().map((row) => row.id));
const mcpIds = (dbFile) =>
  readDb(dbFile, (db) => db.prepare('SELECT id FROM mcp_servers').all().map((row) => row.id));
const identityName = (dbFile) =>
  readDb(dbFile, (db) => db.prepare('SELECT name FROM brain_identity LIMIT 1').get()?.name ?? null);
const quickCheck = (dbFile) =>
  readDb(dbFile, (db) => Object.values(db.prepare('PRAGMA quick_check(1)').get())[0]);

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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-brain-'));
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
      CALMON_RUST_WRITES: 'brain',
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
          CALMON_RUST_WRITES: 'brain',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const token = await localSession(expressBase);
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };

    // (1) escrita via Axum (proxy) → (2) leitura confirma.
    const identity = await fetchJson(expressBase, '/api/v1/brain/identity', {
      method: 'PATCH',
      headers: auth,
      body: { name: 'Cérebro Flag', assistant_name: 'flag' },
    });
    expectStatus(identity, 200, 'PATCH /brain/identity via Axum');
    assert.equal(identityName(dbFile), 'Cérebro Flag');

    const created = await fetchJson(expressBase, '/api/v1/brain/profiles', {
      method: 'POST',
      headers: auth,
      body: { name: 'Perfil Flag', baseUrl: 'http://localhost:4444', mode: 'local_sqlite' },
    });
    expectStatus(created, 201, 'POST /brain/profiles via Axum');
    const profileId = created.json.created.id;
    assert.ok(profileIds(dbFile).includes(profileId), 'o perfil criado pelo Axum precisa estar no banco');
    const listed = await fetchJson(expressBase, '/api/v1/brain/profiles', { headers: auth });
    expectStatus(listed, 200, 'GET /brain/profiles via Axum');
    assert.ok(listed.json.profiles.some((profile) => profile.id === profileId));

    const mcp = await fetchJson(expressBase, '/api/v1/brain/mcp/servers', {
      method: 'POST',
      headers: auth,
      body: { name: 'MCP Flag', transport: 'stdio', endpoint: 'node mcp.js' },
    });
    expectStatus(mcp, 201, 'POST /brain/mcp/servers via Axum');
    const mcpId = mcp.json.created.id;
    const approved = await fetchJson(
      expressBase,
      `/api/v1/brain/mcp/servers/${mcpId}/approval`,
      { method: 'PATCH', headers: auth, body: { is_approved: true } }
    );
    expectStatus(approved, 200, 'PATCH approval via Axum');
    assert.equal(approved.json.server.is_approved, true);
    log('PASS escritas Axum → leitura Express (identidade, perfil, MCP)');

    // (3) segunda instância: o lease está ocupado → escrita recusada.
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
    const before = profileIds(dbFile).length;
    const refused = await fetchJson(expressBase, '/api/v1/brain/profiles', {
      method: 'POST',
      headers: auth,
      body: { name: 'Perfil Lease', baseUrl: 'http://localhost:4445' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    assert.equal(profileIds(dbFile).length, before, 'a escrita recusada não pode gravar');
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/brain/profiles', {
      method: 'POST',
      headers: auth,
      body: { name: 'Perfil Lease', baseUrl: 'http://localhost:4445' },
    });
    expectStatus(retried, 201, 'create após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 201`);

    // (4) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const beforeDead = profileIds(dbFile).length;
    const unavailable = await fetchJson(expressBase, '/api/v1/brain/profiles', {
      method: 'POST',
      headers: auth,
      body: { name: 'Perfil Sem Axum', baseUrl: 'http://localhost:4446' },
    });
    expectStatus(unavailable, 503, 'POST com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(profileIds(dbFile).length, beforeDead, 'sem Axum a escrita NÃO pode cair no Express');
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (5) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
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

    const nodeCreate = await fetchJson(expressBase, '/api/v1/brain/profiles', {
      method: 'POST',
      headers: authOff,
      body: { name: 'Perfil Node', baseUrl: 'http://localhost:4447' },
    });
    expectStatus(nodeCreate, 201, 'POST pelo Express com a flag desligada');
    assert.ok(profileIds(dbFile).includes(nodeCreate.json.created.id));
    log('PASS flag desligada → Node atende e grava (201)');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundary = [
      ['PATCH', '/api/v1/brain/identity', 404, { name: 'X' }],
      ['POST', '/api/v1/brain/profiles', 405, { name: 'X', baseUrl: 'http://localhost:1' }],
      ['DELETE', `/api/v1/brain/profiles/${profileId}`, 404, undefined],
      ['POST', '/api/v1/brain/mcp/servers', 405, { name: 'MCP X', endpoint: 'node x.js' }],
      ['PATCH', `/api/v1/brain/mcp/servers/${mcpId}/approval`, 404, { is_approved: true }],
      ['DELETE', `/api/v1/brain/mcp/servers/${mcpId}`, 404, undefined],
    ];
    for (const [method, route, expected, body] of boundary) {
      const response = await fetchJson(axumBase, route, { method, headers: authOff, body });
      expectStatus(response, expected, `${method} ${route} no Axum sem flag`);
    }
    const readOff = await fetchJson(axumBase, '/api/v1/brain/profiles', { headers: authOff });
    expectStatus(readOff, 200, 'GET /brain/profiles no Axum sem flag (leitura migrada)');
    log('PASS Axum sem flag → escritas 404/405, leitura 200');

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
    console.error(`[rust-writes:brain] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
