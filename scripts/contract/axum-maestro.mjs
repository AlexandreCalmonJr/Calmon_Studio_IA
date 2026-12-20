#!/usr/bin/env node
/**
 * Contrato do domínio `maestro` (Lote I): Express (proxy off/on) × Axum.
 *
 * Cobre as 11 rotas de `server/routes/maestroRouter.ts`:
 *  - 5 migradas nesta fase (leituras): `GET /maestro/playbooks`,
 *    `POST /maestro/route` (núcleo offline), `POST /maestro/excel-dashboard`,
 *    `POST /offline-brain/query` e `GET /offline-brain/queue`;
 *  - 3 migradas sob `CALMON_RUST_WRITES=maestro`: `POST /offline-brain/cache`,
 *    `POST /offline-brain/queue` e `POST /offline-brain/sync` (comportamento
 *    completo em `contract:rust-writes:maestro`);
 *  - 3 adiadas: os conectores externos `GET /domains/economy/selic`,
 *    `GET /domains/science/search` e `GET /domains/health/product/:barcode`
 *    (rede de terceiros).
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; 403 cookie-only sem CSRF no
 *    POST; sucesso autenticado comparado byte a byte (JSON) nos 3 backends;
 *  - adiada: 401 idêntico off/on, Axum 404 (405 em `POST /offline-brain/queue`,
 *    onde o caminho existe só para GET) e o Express autenticado mantém o
 *    contrato.
 *
 * Normalização declarada:
 *  - timestamps ISO-8601 (`updated_at`, `created_at`, `synced_at` e o
 *    `timestamp` dos cards externos) → `<ts>`;
 *  - ids aleatórios da fila offline `oq_<hex>-<hex>` → `<oq-id>`;
 *  - nos 3 conectores externos, só o status HTTP, `source`, `disclaimer` e o
 *    conjunto de chaves são comparados: os valores vêm de serviços de
 *    terceiros e não são contrato nosso.
 * O determinístico da cache semântica (`similarity` inclusive) é comparado
 * exato.
 *
 * Sobe 2 Express (um por modo, SQLite separados) + 1 Axum em portas livres e
 * encerra todos os processos no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';

const children = [];
const log = (message) => console.log(`[contract:axum:maestro] ${message}`);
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

/** O JSON embutido no Rust precisa ser idêntico ao dump do TS. */
function assertPlaybooksInSync() {
  const file = path.join(
    RUST_ROOT,
    'crates',
    'calmon-storage',
    'src',
    'maestro_playbooks.json'
  );
  const expected = fs.readFileSync(file, 'utf8').trim();
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/contract/maestro-playbooks.ts'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  if (run.status !== 0) {
    throw new Error(`maestro-playbooks.ts falhou: ${run.stderr || run.stdout}`);
  }
  assert.equal(
    run.stdout.trim(),
    expected,
    'maestro_playbooks.json divergiu de maestroEngine.ts; regenere com: npx tsx scripts/contract/maestro-playbooks.ts <arquivo>'
  );
  log('PASS playbooks Rust em sincronia com maestroEngine.ts');
}

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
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
const OQ_ID = /^oq_[0-9a-f]{8}-[0-9a-f]{3}$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (OQ_ID.test(value)) return '<oq-id>';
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

/** Conectores externos: só a forma estável (status/fonte/chaves) é contrato. */
function externalShape(response) {
  const card = response.json;
  if (response.status !== 200 || !card || typeof card !== 'object') {
    return { status: response.status, source: card?.source ?? null };
  }
  return {
    status: response.status,
    source: card.source,
    keys: Object.keys(card),
    itemKeys: Array.isArray(card.items) && card.items[0] ? Object.keys(card.items[0]).sort() : [],
    disclaimer: card.disclaimer ?? null,
  };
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
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-maestro-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-maestro-on-'));

  try {
    const binary = ensureAxumBinary();
    assertPlaybooksInSync();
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
        // Expõe as escritas do domínio (o proxy segue sem a flag e a
        // semeadura da cache/fila continua no Express).
        CALMON_RUST_WRITES: 'maestro',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    const MIGRATED = [
      { method: 'GET', route: '/api/v1/maestro/playbooks' },
      { method: 'POST', route: '/api/v1/maestro/route', body: { prompt: 'olá' } },
      { method: 'POST', route: '/api/v1/maestro/excel-dashboard', body: { title: 'Contrato', rows: [{ l: 'A', v: 3 }] } },
      { method: 'POST', route: '/api/v1/offline-brain/query', body: { question: 'qual a selic' } },
      { method: 'GET', route: '/api/v1/offline-brain/queue' },
    ];
    // Escritas migradas sob flag: sem credencial o Axum autentica antes do
    // handler (o fluxo autenticado fica em rust-writes-maestro.mjs).
    const FLAG_WRITES = [
      { method: 'POST', route: '/api/v1/offline-brain/cache', body: { question: 'q', answer: 'a' } },
      { method: 'POST', route: '/api/v1/offline-brain/queue', body: { entityType: 'nota' } },
      { method: 'POST', route: '/api/v1/offline-brain/sync', body: { ids: [] } },
    ];
    const DEFERRED = [
      { method: 'GET', route: '/api/v1/domains/economy/selic', external: true },
      { method: 'GET', route: '/api/v1/domains/science/search?q=selic', external: true },
      { method: 'GET', route: '/api/v1/domains/health/product/3017620422003', external: true },
    ];

    // ---------------- 401 das 11 rotas nos 3 backends ----------------
    for (const { method, route, body } of [...MIGRATED, ...FLAG_WRITES, ...DEFERRED]) {
      const off = await fetchJson(expressOffBase, route, { method, body });
      const on = await fetchJson(expressOnBase, route, { method, body });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method, body });
      const migrated = [...MIGRATED, ...FLAG_WRITES].some(
        (entry) => entry.method === method && entry.route === route
      );
      if (migrated) {
        expectStatus(axum, 401, `401 Axum ${method} ${route}`);
        same(axum.json, off.json, `401 Axum ${method} ${route}`);
      } else {
        // Rota adiada: caminho inexistente no Axum → 404; caminho que existe
        // só para outro método (POST /offline-brain/queue) → 405, mas sem
        // credencial o middleware de sessão responde 401 antes. A fronteira
        // autenticada é conferida na seção das adiadas.
        assert.ok(
          [401, 404, 405].includes(axum.status),
          `Axum não deveria atender ${method} ${route} (veio ${axum.status})`
        );
      }
    }
    log('PASS 401 das 11 rotas (Express off/on idênticos; Axum expõe só as 8 migradas)');

    // ---------------- 403 cookie-only sem CSRF nas leituras POST migradas ----------------
    for (const route of ['/api/v1/maestro/excel-dashboard', '/api/v1/offline-brain/query']) {
      const options = {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body: { title: 'x', question: 'q' },
      };
      const off = await fetchJson(expressOffBase, route, { ...options, headers: { cookie: sessionOff.cookie } });
      const on = await fetchJson(expressOnBase, route, options);
      const axum = await fetchJson(axumBase, route, options);
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 cookie sem CSRF (${label}) ${route}`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
      }
      same(on.json, off.json, `403 CSRF ${route}`);
      same(axum.json, off.json, `403 CSRF Axum ${route}`);
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- 400 dos validadores existentes ----------------
    {
      const cases = [
        { method: 'POST', route: '/api/v1/offline-brain/cache', body: { question: '  ', answer: 'a' } },
        { method: 'POST', route: '/api/v1/maestro/route', body: { prompt: '' } },
        { method: 'GET', route: '/api/v1/domains/science/search', body: undefined },
        { method: 'GET', route: '/api/v1/domains/health/product/abc', body: undefined },
      ];
      for (const { method, route, body } of cases) {
        const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
        const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
        expectStatus(off, 400, `400 sem proxy ${method} ${route}`);
        expectStatus(on, 400, `400 com proxy ${method} ${route}`);
        same(on.json, off.json, `400 ${method} ${route}`);
      }
    }
    log('PASS 400 de cache vazia, prompt vazio, ciência sem q e código de barras inválido');

    // ---------------- sucesso autenticado das 5 migradas ----------------
    // Semeia cache e fila pelos próprios handlers Express (flag desligada):
    // cada banco recebe as mesmas linhas determinísticas da cache.
    for (const base of [expressOffBase, expressOnBase]) {
      const session = base === expressOffBase ? hOff : hOn;
      const cached = await fetchJson(base, '/api/v1/offline-brain/cache', {
        method: 'POST',
        headers: session,
        body: { question: 'Qual a taxa Selic?', answer: '15% ao ano', sourceLabel: 'BCB' },
      });
      expectStatus(cached, 201, `seed cache ${base}`);
      const queued = await fetchJson(base, '/api/v1/offline-brain/queue', {
        method: 'POST',
        headers: session,
        body: { entityType: 'nota', payload: { titulo: 'semente' } },
      });
      expectStatus(queued, 201, `seed fila ${base}`);
    }

    for (const { method, route, body } of MIGRATED) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
      const axum = await fetchJson(axumBase, route, { method, headers: hOn, body });
      expectStatus(off, 200, `Express sem proxy ${route}`);
      expectStatus(on, 200, `Express com proxy ${route}`);
      expectStatus(axum, 200, `Axum ${route}`);
      same(on.json, off.json, `sucesso ${route} (off × on)`);
      same(axum.json, off.json, `sucesso ${route} (off × Axum)`);
    }
    log('PASS sucesso das 5 leituras idêntico nos 3 backends (cache/fila semeadas)');

    // ---------------- 3 adiadas: Express autenticado × Axum 404 ----------------
    for (const { method, route, body, external } of DEFERRED) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
      if (external) {
        assert.deepEqual(externalShape(on), externalShape(off), `adiada externa ${route}`);
      } else {
        same(on.json, off.json, `adiada ${method} ${route} (off × on)`);
      }
      assert.ok(off.status < 500, `Express deveria atender ${route} (veio ${off.status})`);
      const axum = await fetchJson(axumBase, route, { method, headers: hOn, body });
      assert.ok([404, 405].includes(axum.status), `Axum não deveria expor ${route}`);
    }
    log('PASS 3 rotas adiadas (Express atende; Axum 404)');

    // Nenhum fallback silencioso: o Axum esteve de pé durante todo o contrato.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(fallbackWarnings, [], 'não deveria haver fallback do Axum neste contrato');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:maestro] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
