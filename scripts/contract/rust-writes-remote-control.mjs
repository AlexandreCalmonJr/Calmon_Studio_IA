#!/usr/bin/env node
/**
 * Migração controlada da escrita do domínio `remote-control` (Fase 4/5, Lote K).
 *
 * O domínio tem UMA escrita sem estado insubstituível do Node: `POST
 * /remote/wol` (magic packet UDP montado nativamente no Axum). Prova, com
 * Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=remote-control`: `POST /remote/wol` é atendida pelo
 *     Axum via proxy do Express (sem fallback), com o mesmo 200/400 do Node;
 *  2. 403 de papel idêntico entre Axum e Express (flag desligada) e 403 de
 *     CSRF para sessão cookie-only sem `X-CSRF-Token`;
 *  3. segunda instância/sessão tentando executar é recusada pelo lease (503);
 *  4. Axum morto → 503 `writer_unavailable`, NENHUM fallback para o Express;
 *  5. flag desligada → o Node volta a atender e o Axum não expõe a rota (404);
 *  6. o banco não muda (o WOL não grava no SQLite): quick_check e contagem de
 *     linhas por tabela idênticos antes/depois das chamadas ao Axum.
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
const DEV_PASSWORD = 'Contract@Dev#2026';

const children = [];
const log = (message) => console.log(`[rust-writes:remote-control] ${message}`);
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
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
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

async function developerSession(baseUrl, adminToken, username) {
  const created = await fetchJson(baseUrl, '/api/v1/auth/users', {
    method: 'POST',
    headers: { 'X-calmon-Session': adminToken },
    body: { username, display_name: username, password: DEV_PASSWORD, role: 'developer' },
  });
  assert.equal(created.status, 201, `criação de @${username}: ${created.text}`);
  const login = await fetchJson(baseUrl, '/api/v1/auth/password-login', {
    method: 'POST',
    body: { username, password: DEV_PASSWORD },
  });
  assert.equal(login.status, 200, `login de @${username}: ${login.text}`);
  return login.json.session_token;
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

/** Contagem de linhas por tabela + quick_check: prova que nada foi gravado. */
function dbSnapshot(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);
    const counts = Object.fromEntries(
      tables.map((table) => [
        table,
        db.prepare(`SELECT COUNT(*) AS total FROM "${table}"`).get().total,
      ])
    );
    const quickCheck = Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
    return { tables, counts, quickCheck };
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

const WOL = '/api/v1/remote/wol';

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-remote-'));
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
      CALMON_RUST_WRITES: 'remote-control',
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
          CALMON_RUST_WRITES: 'remote-control',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };
    const developer = await developerSession(expressBase, session.token, 'devremote');

    // (1) escrita via Axum (proxy) com 200 e 400 iguais aos do Axum direto.
    const ok = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(ok, 200, 'POST /remote/wol via Axum');
    assert.deepEqual(ok.json, { ok: true, mac: 'AABBCCDDEEFF' });
    const direct = await fetchJson(axumBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(direct, 200, 'POST /remote/wol direto no Axum');
    assert.deepEqual(direct.json, ok.json);
    const bad = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'nope' },
    });
    expectStatus(bad, 400, 'POST /remote/wol inválido via Axum');
    assert.deepEqual(bad.json, {
      detail: 'MAC Address inválido (esperado AA:BB:CC:DD:EE:FF).',
      code: 'api_error',
    });
    log('PASS wol 200/400 pelo Axum (proxy), idênticos ao Axum direto');

    // (2) 403 de papel e 403 de CSRF cookie-only.
    const devAxum = await fetchJson(axumBase, WOL, {
      method: 'POST',
      headers: { 'X-calmon-Session': developer },
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(devAxum, 403, '403 papel no Axum');
    assert.deepEqual(devAxum.json, {
      detail: 'Permissão insuficiente. Esta ação requer perfil: admin.',
      code: 'forbidden',
    });
    const devProxy = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: { 'X-calmon-Session': developer },
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(devProxy, 403, '403 papel via proxy');
    assert.deepEqual(devProxy.json, devAxum.json);

    const csrf = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: { cookie: session.cookie },
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(csrf, 403, '403 CSRF cookie-only');
    assert.equal(csrf.json.code, 'forbidden');
    log('PASS 403 de papel (Axum × proxy) e 403 de CSRF cookie-only');

    // Snapshot do banco antes das chamadas que NÃO podem gravar.
    const before = dbSnapshot(dbFile);

    // (3) segunda instância: o lease está ocupado → recusa.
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
    const refused = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(retried, 200, 'wol após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 200`);

    // (4) Axum morto: 503 sem fallback.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: auth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(unavailable, 503, 'POST com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    log('PASS Axum morto → 503 writer_unavailable, sem fallback');

    const after = dbSnapshot(dbFile);
    assert.deepEqual(after, before, 'o WOL no Axum não pode alterar o banco');
    assert.equal(after.quickCheck, 'ok');
    log('PASS banco intacto (quick_check + contagem por tabela) após as chamadas Axum');

    // (5) flag DESLIGADA: Node volta a atender; Axum sem flag não expõe.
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
    const offSession = await localSession(expressBase);
    // A senha já foi trocada na primeira instância (persistida no SQLite).
    const offAuth = { 'X-calmon-Session': offSession.token };
    const offDev = await developerSession(expressBase, offSession.token, 'devremote2');

    const nodeHandled = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: offAuth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(nodeHandled, 200, 'POST /remote/wol pelo Express com a flag desligada');
    assert.deepEqual(nodeHandled.json, { ok: true, mac: 'AABBCCDDEEFF' });

    const devExpress = await fetchJson(expressBase, WOL, {
      method: 'POST',
      headers: { 'X-calmon-Session': offDev },
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(devExpress, 403, '403 papel no Express');
    assert.deepEqual(devExpress.json, devAxum.json, '403 de papel Express × Axum');
    log('PASS flag desligada → Node atende (200) e 403 de papel idêntico ao Axum');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundary = await fetchJson(axumBase, WOL, {
      method: 'POST',
      headers: offAuth,
      body: { mac: 'AA:BB:CC:DD:EE:FF' },
    });
    expectStatus(boundary, 404, 'POST /remote/wol no Axum sem flag');
    log('PASS Axum sem flag → POST /remote/wol 404');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:remote-control] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
