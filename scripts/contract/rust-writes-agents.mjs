#!/usr/bin/env node
/**
 * Escritas do domínio `agents` sob flag (Lote N da Fase 4 / Fase 5).
 *
 * Prova, com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=agents`: as 5 escritas migradas são atendidas pelo
 *     Axum via proxy e confirmadas por leitura Express (memória recarregada);
 *  2. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  3. Axum morto → 503 `writer_unavailable`, sem fallback para o Express;
 *  4. flag desligada → o Node volta a atender e o Axum não expõe as rotas;
 *  5. `quick_check` ok no fim.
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
const children = [];
const log = (message) => console.log(`[contract:rust-writes:agents] ${message}`);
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
    if (predicate()) return;
    await delay(100);
  }
  throw new Error(`timeout esperando ${label}`);
}

async function waitExit(entry) {
  if (entry.child.exitCode !== null) return entry.child.exitCode;
  const [code] = await once(entry.child, 'exit');
  return code;
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function cargoBuild(args) {
  const build = spawnSync(cargoCommand(), args, { cwd: RUST_ROOT, stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
}

function ensureAxumBinary() {
  log('cargo build -p calmon-api');
  cargoBuild(['build', '--quiet', '-p', 'calmon-api']);
  const exe = process.platform === 'win32' ? 'calmon-api.exe' : 'calmon-api';
  return path.join(RUST_ROOT, 'target', 'debug', exe);
}

function ensureLeaseHolder() {
  log('cargo build --example writer-lease-hold');
  cargoBuild([
    'build',
    '--quiet',
    '-p',
    'calmon-storage',
    '--features',
    'test-writable',
    '--example',
    'writer-lease-hold',
  ]);
  const exe = process.platform === 'win32' ? 'writer-lease-hold.exe' : 'writer-lease-hold';
  return path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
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
    json = null;
  }
  return { status: response.status, json, text };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  return { token: json.session_token };
}

async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: ADMIN_PASSWORD, new_password: ADMIN_PASSWORD_NEW }),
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

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
  } finally {
    db.close();
  }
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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agents-writes-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');
  try {
    const binary = ensureAxumBinary();
    const leaseHolder = ensureLeaseHolder();
    const [expressPort, axumPort, expressOffPort, axumOffPort] = await freePorts(4);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const axumOffBase = `http://127.0.0.1:${axumOffPort}`;

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: dbFile,
      CALMON_RUST_WRITES: 'agents',
    };
    const expressOn = spawnTracked(
      'express-writes-on',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'agents',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 120_000, expressOn);
    let axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    const auth = { 'X-calmon-Session': session.token };
    await changePassword(expressBase, session.token);

    // (1) as 5 escritas migradas são do Axum e visíveis no Express.
    const created = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: auth,
      body: { title: 'memória G-agents' },
    });
    expectStatus(created, 201, 'POST memories via Axum');
    const memoryId = created.json.id;
    let memories = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', { headers: auth });
    expectStatus(memories, 200, 'GET memories via Axum');
    assert.equal(memories.json[0].title, 'memória G-agents');
    log('PASS POST memories 201 → GET memories (Axum) contém a memória');

    const removed = await fetchJson(
      expressBase,
      `/api/v1/agents/tutor/memories/${memoryId}`,
      { method: 'DELETE', headers: auth }
    );
    expectStatus(removed, 200, 'DELETE memories via Axum');
    memories = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', { headers: auth });
    assert.equal(memories.json.length, 0);
    log('PASS DELETE memories 200 → lista vazia');

    const routePut = await fetchJson(expressBase, '/api/v1/agent-routes/calmon_master', {
      method: 'PUT',
      headers: auth,
      body: { model: 'gpt-4.1-mini' },
    });
    expectStatus(routePut, 200, 'PUT agent-routes via Axum');
    assert.equal(routePut.json.provider, 'openai');
    const routes = await fetchJson(expressBase, '/api/v1/agent-routes', { headers: auth });
    expectStatus(routes, 200, 'GET agent-routes via Axum');
    assert.ok(routes.json.routes.some((route) => route.agent_role === 'calmon_master'));
    log('PASS PUT agent-routes 200 → GET agent-routes (Axum) contém a rota');

    const routeDelete = await fetchJson(expressBase, '/api/v1/agent-routes/calmon_master', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(routeDelete, 200, 'DELETE agent-routes via Axum');
    const routesAfter = await fetchJson(expressBase, '/api/v1/agent-routes', { headers: auth });
    assert.equal(routesAfter.json.routes.length, 0);
    log('PASS DELETE agent-routes 200 → lista vazia');

    const applied = await fetchJson(
      expressBase,
      '/api/v1/agents/apply-model-recommendations',
      {
        method: 'POST',
        headers: auth,
        body: { assignments: [{ role: 'calmon_master', model: 'modelo-g-agents' }] },
      }
    );
    expectStatus(applied, 200, 'POST apply-model-recommendations via Axum');
    assert.equal(applied.json.updated_count, 1);
    const master = await fetchJson(expressBase, '/api/v1/agents/calmon_master', { headers: auth });
    expectStatus(master, 200, 'GET /agents/calmon_master');
    assert.equal(master.json.preferred_model, 'modelo-g-agents');
    log('PASS apply-model-recommendations 200 → GET /agents/:role reflete o modelo');

    // (2) segunda instância/sessão: lease ocupado → recusa.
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
    const refused = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: auth,
      body: { title: 'recusada' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada, veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: auth,
      body: { title: 'após o lease' },
    });
    expectStatus(retried, 201, 'POST memories após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 201`);

    // (3) Axum morto → 503 sem fallback.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: auth,
      body: { title: 'sem axum' },
    });
    expectStatus(unavailable, 503, 'escrita com o Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    log('PASS Axum morto → 503 writer_unavailable (sem fallback)');

    // (4) flag desligada: Node volta a atender; Axum não expõe as rotas.
    await stopTracked(expressOn);
    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOffPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressOffPort, dataDir, {
          CALMON_USE_AXUM: '0',
          CALMON_RUST_WRITES: '',
        }),
      }
    );
    await waitForHttp(`${expressOffBase}/livez`, 120_000, expressOff);
    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_AXUM_PORT: String(axumOffPort), CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);

    const sessionOff = await localSession(expressOffBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    // A senha já foi trocada na fase com a flag; o novo login local já vem liberado.
    const nodeWrite = await fetchJson(expressOffBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: authOff,
      body: { title: 'volta ao Node' },
    });
    expectStatus(nodeWrite, 201, 'POST memories com a flag desligada (Node)');
    const axumOffWrite = await fetchJson(axumOffBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: authOff,
      body: { title: 'x' },
    });
    assert.ok(
      [404, 405].includes(axumOffWrite.status),
      `Axum sem flag deveria ser 404/405, veio ${axumOffWrite.status}`
    );
    log('PASS flag desligada → Node atende 201 · Axum 404/405');

    assert.equal(quickCheck(dbFile), 'ok', 'quick_check final');
    log('PASS quick_check final ok · domínio agents sob flag completo');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:rust-writes:agents] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
