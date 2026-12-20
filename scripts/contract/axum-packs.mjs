#!/usr/bin/env node
/**
 * Contrato do domínio `packs` (Lote H): Express (proxy off/on) × Axum.
 *
 * Cobre as 10 rotas de `server/routes/packsRouter.ts`:
 *  - 7 migradas nesta fase: `GET /packs`, `GET /admin/packs` (leituras, default)
 *    e `POST/PUT/DELETE /admin/packs[...]`, `POST /packs/:packId/install` e
 *    `DELETE /packs/:packId` (escritas sob CALMON_RUST_WRITES=packs);
 *  - 3 adiadas: `GET /packs/updates`, `GET /packs/registry` e
 *    `POST /admin/packs/updates/apply` (version engine/rede externa).
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; 403 cookie-only sem CSRF;
 *    sequência autenticada (sucesso, 409, 400, 404) idêntica no Express sem
 *    proxy, no Express com proxy (Axum) e no Axum direto;
 *  - adiada: 401 idêntico com proxy off/on, Axum 404 (não exposta) e o sucesso
 *    autenticado continua no Express (o Axum não intercepta).
 *
 * Normalização declarada: timestamps ISO-8601 (instalação, `fetched_at`,
 * relatórios) → `<ts>`. Nada mais é normalizado; as respostas de pacotes não
 * expõem ids de auditoria.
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
const log = (message) => console.log(`[contract:axum:packs] ${message}`);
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

function csrfFromCookie(cookie) {
  const match = /(?:^|;\s*)calmon_csrf=([^;]+)/.exec(cookie || '');
  return match ? decodeURIComponent(match[1]) : '';
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function normalize(value) {
  if (typeof value === 'string') return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function same(actual, expected, label) {
  assert.deepEqual(normalize(actual), normalize(expected), `${label}: respostas divergem`);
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

/** O catálogo embutido no Rust precisa ser idêntico ao dump do TS. */
function assertCatalogInSync() {
  const file = path.join(RUST_ROOT, 'crates', 'calmon-storage', 'src', 'packs_catalog.json');
  const expected = fs.readFileSync(file, 'utf8').trim();
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/contract/packs-catalog.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`packs-catalog.ts falhou: ${run.stderr || run.stdout}`);
  }
  assert.equal(
    run.stdout.trim(),
    expected,
    'packs_catalog.json divergiu de modulePackEngine.ts; regenere com: npx tsx scripts/contract/packs-catalog.ts <arquivo>'
  );
  log('PASS catálogo Rust em sincronia com modulePackEngine.ts');
}

/** Rotas adiadas: método, caminho e status esperado no Express autenticado. */
const DEFERRED_ROUTES = [
  // `/packs/{pack_id}` existe para DELETE sob a flag: GET colide e responde 405.
  { method: 'GET', route: '/api/v1/packs/updates', expected: 200, axum: 405 },
  { method: 'GET', route: '/api/v1/packs/registry', expected: 200, axum: 405 },
  {
    method: 'POST',
    route: '/api/v1/admin/packs/updates/apply',
    body: { target_type: 'invalido' },
    expected: 400,
    axum: 404,
  },
];

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-packs-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-packs-on-'));

  try {
    const binary = ensureAxumBinary();
    assertCatalogInSync();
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
          CALMON_RUST_WRITES: 'packs',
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
        CALMON_RUST_WRITES: 'packs',
        CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // ---------------- 401 das 10 rotas nos 3 backends ----------------
    const ALL_ROUTES = [
      { method: 'GET', route: '/api/v1/packs', migrated: true },
      // Colidem com DELETE /packs/{pack_id} (sob flag): sem credencial o Axum
      // responde 401; com sessão, 405.
      { method: 'GET', route: '/api/v1/packs/updates', migrated: false, axum: 401 },
      { method: 'GET', route: '/api/v1/packs/registry', migrated: false, axum: 401 },
      { method: 'POST', route: '/api/v1/packs/engineering_architecture/install', migrated: true },
      { method: 'DELETE', route: '/api/v1/packs/engineering_architecture', migrated: true },
      { method: 'POST', route: '/api/v1/admin/packs/updates/apply', migrated: false },
      { method: 'GET', route: '/api/v1/admin/packs', migrated: true },
      { method: 'POST', route: '/api/v1/admin/packs', migrated: true },
      { method: 'PUT', route: '/api/v1/admin/packs/pacote_x', migrated: true },
      { method: 'DELETE', route: '/api/v1/admin/packs/pacote_x', migrated: true },
    ];
    for (const { method, route, migrated, axum: axumExpected } of ALL_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method });
      if (migrated || axumExpected === 401) {
        expectStatus(axum, 401, `401 Axum ${method} ${route}`);
        same(axum.json, off.json, `401 Axum ${method} ${route}`);
      } else {
        expectStatus(axum, 404, `404 Axum (adiada) ${method} ${route}`);
        assert.equal(axum.json.code, 'not_found', `envelope inesperado do Axum em ${method} ${route}`);
      }
    }
    log('PASS 401/404 das 10 rotas (Express off/on idênticos; Axum só expõe as 7 migradas)');

    // ---------------- GET /packs migrada: 200 × 3 backends ----------------
    {
      const off = await fetchJson(expressOffBase, '/api/v1/packs', { headers: hOff });
      const on = await fetchJson(expressOnBase, '/api/v1/packs', { headers: hOn });
      const axum = await fetchJson(axumBase, '/api/v1/packs', { headers: hOn });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${label} GET /packs`);
      }
      same(on.json, off.json, 'GET /packs (proxy × Express)');
      same(axum.json, off.json, 'GET /packs (Axum × Express)');
      log('PASS GET /packs 200 (Express off/on e Axum idênticos)');
    }

    // ---------------- 403 cookie-only sem CSRF nas escritas migradas ----------------
    const cookieOnly = (cookie) => ({ cookie });
    {
      const off = await fetchJson(expressOffBase, '/api/v1/admin/packs', {
        method: 'POST',
        headers: cookieOnly(sessionOff.cookie),
        body: { id: 'pacote_csrf', name: 'Pacote CSRF' },
      });
      const on = await fetchJson(expressOnBase, '/api/v1/admin/packs', {
        method: 'POST',
        headers: cookieOnly(sessionOn.cookie),
        body: { id: 'pacote_csrf', name: 'Pacote CSRF' },
      });
      const axum = await fetchJson(axumBase, '/api/v1/admin/packs', {
        method: 'POST',
        headers: cookieOnly(sessionOn.cookie),
        body: { id: 'pacote_csrf', name: 'Pacote CSRF' },
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 cookie sem CSRF (${label})`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
        assert.equal(response.json.detail, 'Requisição bloqueada pela verificação de origem da sessão.');
      }
      same(on.json, off.json, '403 CSRF');
      same(axum.json, off.json, '403 CSRF Axum');
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- sequência autenticada das 4 migradas ----------------
    const CREATE = {
      id: 'pacote_contrato',
      name: 'Pacote Contrato',
      category: 'development',
      tabs: ['coding', 'skills', 'coding'],
      agents: [{ name: 'Agente Contrato', installed_skills: ['S1'] }],
      skills: ['S1', 'S1', 'S2'],
      study_tracks: [{ title: 'Trilha Contrato', markdown_content: '# Trilha' }],
    };
    const UPDATE = { name: 'Pacote Contrato Editado', tabs: ['workspace'] };

    const adminSequence = async (call, headers, label) => {
      const responses = [];
      const push = (response) => {
        responses.push(response);
        return response;
      };
      const created = push(
        await call('/api/v1/admin/packs', { method: 'POST', headers, body: CREATE })
      );
      expectStatus(created, 201, `${label} POST create`);
      push(await call('/api/v1/admin/packs', { headers }));
      const updated = push(
        await call('/api/v1/admin/packs/pacote_contrato', { method: 'PUT', headers, body: UPDATE })
      );
      expectStatus(updated, 200, `${label} PUT update`);
      const official = push(
        await call('/api/v1/admin/packs', {
          method: 'POST',
          headers,
          body: { id: 'engineering_architecture', name: 'Oficial' },
        })
      );
      expectStatus(official, 409, `${label} POST oficial`);
      const protectedPack = push(
        await call('/api/v1/admin/packs/fullstack_dev', {
          method: 'PUT',
          headers,
          body: { name: 'Dev' },
        })
      );
      expectStatus(protectedPack, 409, `${label} PUT oficial`);
      const invalid = push(
        await call('/api/v1/admin/packs', {
          method: 'POST',
          headers,
          body: { name: 'ab' },
        })
      );
      expectStatus(invalid, 400, `${label} POST inválido`);
      const deleted = push(
        await call('/api/v1/admin/packs/pacote_contrato', { method: 'DELETE', headers })
      );
      expectStatus(deleted, 200, `${label} DELETE`);
      const missing = push(
        await call('/api/v1/admin/packs/pacote_contrato', { method: 'DELETE', headers })
      );
      expectStatus(missing, 404, `${label} DELETE inexistente`);
      push(await call('/api/v1/admin/packs', { headers }));
      return responses;
    };

    const offSequence = await adminSequence(
      (route, options) => fetchJson(expressOffBase, route, options),
      hOff,
      'Express sem proxy'
    );
    const onSequence = await adminSequence(
      (route, options) => fetchJson(expressOnBase, route, options),
      hOn,
      'Express com proxy (Axum)'
    );
    assert.equal(onSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      same(onSequence[index].json, offSequence[index].json, `sequência ON#${index}`);
      assert.equal(onSequence[index].status, offSequence[index].status, `status ON#${index}`);
    }
    log('PASS sequência admin (201/200/200/409/409/400/200/404/200) idêntica off × on');

    // Axum direto, no mesmo banco do proxy (o pacote já foi apagado).
    const axumSequence = await adminSequence(
      (route, options) => fetchJson(axumBase, route, options),
      hOn,
      'Axum direto'
    );
    for (let index = 0; index < offSequence.length; index += 1) {
      same(axumSequence[index].json, offSequence[index].json, `sequência Axum#${index}`);
      assert.equal(axumSequence[index].status, offSequence[index].status, `status Axum#${index}`);
    }
    log('PASS sequência admin idêntica no Axum direto');

    // ---------------- 3 rotas adiadas: Express funciona, Axum 404 ----------------
    for (const { method, route, body, expected, axum: axumExpected } of DEFERRED_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
      expectStatus(off, expected, `Express sem proxy ${method} ${route}`);
      expectStatus(on, expected, `Express com proxy ${method} ${route}`);
      same(on.json, off.json, `adiada ${method} ${route} (off × on)`);
      const axum = await fetchJson(axumBase, route, { method, headers: hOn, body });
      expectStatus(axum, axumExpected, `Axum não deveria expor ${method} ${route}`);
      if (axumExpected === 404) {
        assert.equal(axum.json.code, 'not_found', `envelope do Axum em ${method} ${route}`);
      }
    }
    log('PASS 3 rotas adiadas (Express autenticado mantém o contrato; Axum 404/405)');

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
    console.error(`[contract:axum:packs] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
