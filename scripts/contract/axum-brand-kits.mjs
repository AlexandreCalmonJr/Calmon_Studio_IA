#!/usr/bin/env node
/**
 * Contrato de rotas do domínio `brand-kits` (Express off × on × Axum).
 *
 * Cobre as 5 rotas de `server/routes/brandKitsRouter.ts`:
 *
 *   GET    /brand-kits · GET /brand-kits/:id/export
 *   POST   /brand-kits · PUT/DELETE /brand-kits/:id
 *
 * Compara Express sem proxy × Express com proxy (Axum escritor) × Axum direto:
 * mesmo status e mesmo JSON (ids `kit_` e timestamps ISO normalizados), com o
 * namespace `brand_kits` semeado igual nos três. Também prova 401 sem
 * credencial e 403 do guard CSRF em cookie-only sem X-CSRF-Token.
 *
 * Sobe 2 Express (SQLite separados) + 1 Axum em portas livres e encerra tudo no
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

const T1 = '2026-01-01T00:00:00.000Z';
const KIT = '/api/v1/brand-kits/kit_seed';

const children = [];
const log = (message) => console.log(`[contract:axum:brand-kits] ${message}`);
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

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-K';

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.equal(json.status, 'authenticated', `auth/local inesperado: ${text}`);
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

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KIT_ID = /^kit_[0-9a-f]{10}$/;

/** Só o volátil entre processos: ids gerados e timestamps ISO. */
function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (KIT_ID.test(value)) return '<kit-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function same(actual, expected, label) {
  assert.deepEqual(normalize(actual), normalize(expected), `${label}: respostas divergem`);
}

function seedNamespace(dbFile, namespace, payload) {
  const db = new DatabaseSync(dbFile);
  try {
    db.prepare(
      `INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json,
                                           updated_at = excluded.updated_at`
    ).run(namespace, JSON.stringify(payload), T1);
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
    GEMINI_API_KEY: '',
    ...extra,
  };
}

/** Kit semeado igual nos três backends (nenhuma op muta este kit). */
const SEEDED_KITS = [
  {
    id: 'kit_seed',
    name: 'Kit Semeado',
    status: 'Ativo',
    description: 'descrição semeada',
    version: 'v1.4',
    colors: [{ name: 'Primária', role: 'acao', hex: '#ff0000' }],
    typography: [],
    components: [],
    createdAt: T1,
    updatedAt: T1,
  },
];

/**
 * Sequência autenticada idêntica em cada backend: cria um kit próprio,
 * exercita update/export/delete e o apaga no fim (o seed e a listagem voltam ao
 * estado inicial antes do próximo backend).
 */
async function runSequence(call, headers, label) {
  const entries = [];
  const record = (name, response, status) => {
    expectStatus(response, status, `${label} ${name}`);
    entries.push({ name, status: response.status, json: normalize(response.json) });
    return response;
  };

  record('GET lista', await call('/api/v1/brand-kits', { headers }), 200);
  record('GET export semeado', await call(`${KIT}/export`, { headers }), 200);
  record('GET export ausente', await call('/api/v1/brand-kits/kit_nada/export', { headers }), 404);

  const created = record(
    'POST cria',
    await call('/api/v1/brand-kits', {
      method: 'POST',
      headers,
      body: {
        name: '  Kit Contrato  ',
        status: 'Ativo',
        description: '  desc  ',
        colors: [
          { name: '  Primária  ', role: ' brand ', hex: '#ABCDEF' },
          { name: 'Inválida', hex: 'zzz' },
          { name: '', hex: '#fff' },
        ],
        typography: [{ label: '  Título  ', spec: ' 32/40 ', sample: ' Aa ' }],
        components: [{ name: '  Botão  ', kind: '', files: '3.9' }],
      },
    }),
    201
  );
  const kitId = created.json.kit.id;
  assert.match(kitId, KIT_ID, `${label}: id do kit criado`);
  assert.equal(created.json.kit.name, 'Kit Contrato');
  assert.equal(created.json.kit.colors.length, 2);
  assert.equal(created.json.kit.colors[1].hex, '#000000');

  record(
    'POST inválido',
    await call('/api/v1/brand-kits', { method: 'POST', headers, body: { name: '   ' } }),
    400
  );

  record(
    'PUT atualiza',
    await call(`/api/v1/brand-kits/${kitId}`, {
      method: 'PUT',
      headers,
      body: { name: '  Renomeado  ', description: '', status: 'Arquivado' },
    }),
    200
  );
  record(
    'PUT ausente',
    await call('/api/v1/brand-kits/kit_nada', {
      method: 'PUT',
      headers,
      body: { name: 'x' },
    }),
    404
  );

  record(
    'DELETE kit',
    await call(`/api/v1/brand-kits/${kitId}`, { method: 'DELETE', headers }),
    200
  );
  record(
    'DELETE repetido',
    await call(`/api/v1/brand-kits/${kitId}`, { method: 'DELETE', headers }),
    404
  );
  record('GET lista final', await call('/api/v1/brand-kits', { headers }), 200);

  const finalList = entries.at(-1).json.kits;
  assert.equal(finalList.length, 1, `${label}: lista final deveria ter só o seed`);
  assert.equal(finalList[0].id, 'kit_seed', `${label}: seed preservado`);
  return entries;
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-brand-kits-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-brand-kits-on-'));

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
          CALMON_RUST_WRITES: 'brand-kits',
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
        CALMON_RUST_WRITES: 'brand-kits',
        CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    for (const dataDir of [dataDirOff, dataDirOn]) {
      seedNamespace(path.join(dataDir, 'brain.db'), 'brand_kits', SEEDED_KITS);
    }

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // ---------- 401 sem credencial nas 5 rotas ----------
    const routes = [
      ['GET', '/api/v1/brand-kits'],
      ['GET', `${KIT}/export`],
      ['POST', '/api/v1/brand-kits'],
      ['PUT', KIT],
      ['DELETE', KIT],
    ];
    for (const [method, route] of routes) {
      const options = method === 'GET' ? { method } : { method, body: {} };
      const off = await fetchJson(expressOffBase, route, options);
      const on = await fetchJson(expressOnBase, route, options);
      const axum = await fetchJson(axumBase, route, options);
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      same(on.json, off.json, `401 proxy × Express ${method} ${route}`);
      same(axum.json, off.json, `401 Axum × Express ${method} ${route}`);
    }
    log('PASS 401 nas 5 rotas (Express off/on e Axum idênticos)');

    // ---------- 403 do CSRF em cookie-only sem X-CSRF-Token ----------
    for (const [method, route] of routes.filter(([method]) => method !== 'GET')) {
      const off = await fetchJson(expressOffBase, route, {
        method,
        headers: { cookie: sessionOff.cookie },
        body: {},
      });
      const on = await fetchJson(expressOnBase, route, {
        method,
        headers: { cookie: sessionOn.cookie },
        body: {},
      });
      expectStatus(off, 403, `Express sem proxy CSRF ${method} ${route}`);
      same(on.json, off.json, `403 CSRF proxy × Express ${method} ${route}`);
    }
    log('PASS 403 do guard CSRF (cookie sem X-CSRF-Token) nas 3 escritas');

    // ---------- sequência autenticada nos 3 backends ----------
    const offSequence = await runSequence(
      (route, options) => fetchJson(expressOffBase, route, options),
      hOff,
      'Express sem proxy'
    );
    const onSequence = await runSequence(
      (route, options) => fetchJson(expressOnBase, route, options),
      hOn,
      'Express com proxy (Axum)'
    );
    const axumSequence = await runSequence(
      (route, options) => fetchJson(axumBase, route, options),
      hOn,
      'Axum direto'
    );
    assert.equal(onSequence.length, offSequence.length);
    assert.equal(axumSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      const expected = offSequence[index];
      for (const [label, actual] of [
        ['proxy', onSequence[index]],
        ['Axum', axumSequence[index]],
      ]) {
        assert.equal(actual.name, expected.name, `${label}#${index}: etapa divergente`);
        assert.equal(actual.status, expected.status, `${label}#${index} ${expected.name}`);
        assert.deepEqual(
          actual.json,
          expected.json,
          `${label}#${index} ${expected.name}: respostas divergem`
        );
      }
    }
    log(`PASS sequência de ${offSequence.length} etapas idêntica nos 3 backends`);

    await delay(250);
    const proxyWarnings = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(proxyWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio brand-kits: 5 rotas');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:brand-kits] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
