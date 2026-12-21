#!/usr/bin/env node
/**
 * Contrato do domínio `brain` (Lote T): Express (proxy off/on) × Axum.
 *
 * Cobre as 51 rotas de `server/brain/brainRouter.ts`:
 *  - 45 migradas (várias sob CALMON_RUST_WRITES=brain): perfis, workspaces,
 *    memória Markdown/entradas/search, python status/reindex/extract-facts,
 *    MCP, backups, export/import, sandbox, agendador e canais (exceto envio
 *    externo), health/schema/mcp runtime e webhook de canal;
 *  - 6 adiadas: GET /info (adaptadores de infra do Node), POST
 *    /profiles/:id/ping (rede externa), POST /bundle/preview e /bundle.zip
 *    (ZIP), GET /infra/diagnostics (adaptadores do Node) e POST
 *    /infra/postgres/migrate (driver PostgreSQL).
 *
 * Para cada rota:
 *  - comum: 401 sem credencial idêntico Express off × on (rotas públicas
 *    exceto) e Axum 404 quando adiada;
 *  - migrada: 401 no Axum idêntico; 403 cookie-only sem CSRF; sequência
 *    autenticada (sucesso, 200/201, 400, 404) comparada entre os 3 backends.
 *
 * Normalização declarada: timestamps ISO-8601 → `<ts>` e ids gerados
 * (`brain_*`, `mcp_*`, `aud_*`, `mcplog_*`) → `<id>`. Nada mais.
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
const log = (message) => console.log(`[contract:axum:brain] ${message}`);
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

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_ID = /^(brain|mcp|aud|mcplog)_[a-z0-9]+_[0-9a-f]+$/;
// Origens dos dois Express: o perfil local padrão grava a própria origem.
let volatileOrigins = [];
function normalize(value) {
  if (typeof value === 'string') {
    for (const origin of volatileOrigins) {
      if (value === origin || value.startsWith(`${origin}/`)) {
        return value.replace(origin, '<origin>');
      }
    }
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    const id = GENERATED_ID.exec(value);
    if (id) return `<${id[1]}-id>`;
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

/**
 * As 51 rotas: método, caminho, se foi migrada e se é pública.
 * Ids de path são placeholders: as rotas adiadas nunca chegam ao handler.
 */
const ALL_ROUTES = [
  { method: 'GET', route: '/api/v1/brain/health', public: true, migrated: true },
  { method: 'GET', route: '/api/v1/brain/info' },
  { method: 'PATCH', route: '/api/v1/brain/identity', migrated: true },
  { method: 'GET', route: '/api/v1/brain/schema', migrated: true },
  { method: 'GET', route: '/api/v1/brain/profiles', migrated: true },
  { method: 'POST', route: '/api/v1/brain/profiles', migrated: true },
  { method: 'POST', route: '/api/v1/brain/profiles/brain_x/activate', migrated: true },
  { method: 'POST', route: '/api/v1/brain/profiles/brain_x/ping' },
  { method: 'DELETE', route: '/api/v1/brain/profiles/brain_x', migrated: true },
  { method: 'GET', route: '/api/v1/brain/workspaces', migrated: true },
  { method: 'POST', route: '/api/v1/brain/workspaces', migrated: true },
  { method: 'POST', route: '/api/v1/brain/workspaces/default/activate', migrated: true },
  { method: 'GET', route: '/api/v1/brain/memory/markdown', migrated: true },
  { method: 'PUT', route: '/api/v1/brain/memory/markdown/SOUL.md', migrated: true },
  { method: 'GET', route: '/api/v1/brain/memory/entries', migrated: true },
  { method: 'POST', route: '/api/v1/brain/memory/entries', migrated: true },
  { method: 'DELETE', route: '/api/v1/brain/memory/entries/mem_x', migrated: true },
  { method: 'POST', route: '/api/v1/brain/memory/search', migrated: true },
  { method: 'GET', route: '/api/v1/brain/python/status', migrated: true },
  { method: 'POST', route: '/api/v1/brain/python/reindex', migrated: true },
  { method: 'POST', route: '/api/v1/brain/python/extract-facts', migrated: true },
  { method: 'GET', route: '/api/v1/brain/lanes', migrated: true },
  { method: 'GET', route: '/api/v1/brain/mcp/servers', migrated: true },
  { method: 'POST', route: '/api/v1/brain/mcp/servers', migrated: true },
  { method: 'PATCH', route: '/api/v1/brain/mcp/servers/mcp_x/approval', migrated: true },
  { method: 'POST', route: '/api/v1/brain/mcp/servers/mcp_x/discover', migrated: true },
  { method: 'POST', route: '/api/v1/brain/mcp/servers/mcp_x/invoke', migrated: true },
  { method: 'DELETE', route: '/api/v1/brain/mcp/servers/mcp_x', migrated: true },
  { method: 'POST', route: '/api/v1/brain/export', migrated: true },
  { method: 'POST', route: '/api/v1/brain/import', migrated: true },
  { method: 'GET', route: '/api/v1/brain/backups', migrated: true },
  { method: 'POST', route: '/api/v1/brain/backup', migrated: true },
  { method: 'POST', route: '/api/v1/brain/bundle/preview' },
  { method: 'POST', route: '/api/v1/brain/bundle.zip' },
  { method: 'GET', route: '/api/v1/brain/infra/diagnostics' },
  { method: 'POST', route: '/api/v1/brain/infra/postgres/migrate' },
  { method: 'GET', route: '/api/v1/brain/sandbox/sessions', migrated: true },
  { method: 'POST', route: '/api/v1/brain/sandbox/exec', migrated: true },
  { method: 'GET', route: '/api/v1/brain/mcp/runtime', migrated: true },
  { method: 'GET', route: '/api/v1/brain/scheduler/status', migrated: true },
  { method: 'POST', route: '/api/v1/brain/scheduler/tick', migrated: true },
  { method: 'POST', route: '/api/v1/brain/scheduler/toggle', migrated: true },
  { method: 'GET', route: '/api/v1/brain/scheduler/jobs', migrated: true },
  { method: 'POST', route: '/api/v1/brain/scheduler/jobs', migrated: true },
  { method: 'POST', route: '/api/v1/brain/scheduler/jobs/job_x/run', migrated: true },
  { method: 'DELETE', route: '/api/v1/brain/scheduler/jobs/job_x', migrated: true },
  { method: 'GET', route: '/api/v1/brain/channels/bindings', migrated: true },
  { method: 'POST', route: '/api/v1/brain/channels/bindings', migrated: true },
  { method: 'POST', route: '/api/v1/brain/channels/bindings/ch_x/test-reply', migrated: true },
  { method: 'DELETE', route: '/api/v1/brain/channels/bindings/ch_x', migrated: true },
  { method: 'POST', route: '/api/v1/brain/channels/webhook/telegram', public: true, migrated: true },
];

async function main() {
  assert.equal(ALL_ROUTES.length, 51, 'o contrato precisa cobrir as 51 rotas');
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-brain-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-brain-on-'));

  try {
    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort] = await freePorts(3);
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const expressOnBase = `http://127.0.0.1:${expressOnPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    // O perfil local padrão guarda a origem do próprio Express (porta).
    volatileOrigins = [
      expressOffBase,
      expressOnBase,
      expressOffBase.replace('127.0.0.1', 'localhost'),
      expressOnBase.replace('127.0.0.1', 'localhost'),
    ];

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
          CALMON_RUST_WRITES: 'brain',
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
        CALMON_RUST_WRITES: 'brain',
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

    // ---------------- 401/404/borda pública das 51 rotas ----------------
    for (const { method, route, migrated, public: isPublic } of ALL_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      if (isPublic) {
        assert.ok(off.status < 500 && on.status < 500, `pública ${method} ${route}: ${off.status}/${on.status}`);
        if (migrated) {
          // Payload público pode ser dinâmico (uptime, tamanho do banco): compara status e,
          // quando é erro, o envelope JSON.
          assert.equal(
            axum.status,
            on.status,
            `pública migrada ${method} ${route}: Axum ${axum.status} × Express ${on.status}`
          );
          if (on.status >= 400) same(axum.json, on.json, `pública migrada ${method} ${route}`);
        } else {
          expectStatus(axum, 404, `Axum pública adiada ${method} ${route}`);
          assert.equal(axum.json.code, 'not_found');
        }
        continue;
      }
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      if (migrated) {
        expectStatus(axum, 401, `401 Axum ${method} ${route}`);
        same(axum.json, off.json, `401 Axum ${method} ${route}`);
      } else {
        expectStatus(axum, 404, `404 Axum (adiada) ${method} ${route}`);
        assert.equal(axum.json.code, 'not_found', `envelope do Axum em ${method} ${route}`);
      }
    }
    log(`PASS 401/404 das 51 rotas (Express off/on idênticos; Axum só expõe as ${ALL_ROUTES.filter((r) => r.migrated).length} migradas)`);

    // ---------------- leituras migradas: 200 nos 3 backends ----------------
    for (const route of ['/api/v1/brain/profiles', '/api/v1/brain/mcp/servers']) {
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      const axum = await fetchJson(axumBase, route, { headers: hOn });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 200, `200 ${route} (${label})`);
      }
      same(on.json, off.json, `200 ${route} off × on`);
      same(axum.json, on.json, `200 ${route} Axum × on`);
    }
    log('PASS leituras migradas 200 × 3 backends');

    // ---------------- 403 cookie-only sem CSRF nas 6 escritas ----------------
    const WRITE_ROUTES = ALL_ROUTES.filter((route) => route.migrated && !route.public && route.method !== 'GET');
    for (const { method, route } of WRITE_ROUTES) {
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
      const axum = await fetchJson(axumBase, route, {
        method,
        headers: { cookie: sessionOn.cookie },
        body: {},
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 cookie sem CSRF ${method} ${route} (${label})`);
        assert.equal(response.json.code, 'forbidden');
      }
      same(on.json, off.json, `403 CSRF ${method} ${route}`);
      same(axum.json, off.json, `403 CSRF Axum ${method} ${route}`);
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- sequência autenticada das escritas ----------------
    const sequence = async (call, headers, label) => {
      const responses = [];
      const push = (response) => {
        responses.push(response);
        return response;
      };

      push(
        await call('/api/v1/brain/identity', {
          method: 'PATCH',
          headers,
          body: { name: 'Cérebro Contrato', assistant_name: 'axum' },
        })
      );
      expectStatus(responses.at(-1), 200, `${label} PATCH identity`);

      const createdProfile = push(
        await call('/api/v1/brain/profiles', {
          method: 'POST',
          headers,
          body: { name: 'Perfil Contrato', baseUrl: 'http://localhost:4444/', mode: 'local_sqlite' },
        })
      );
      expectStatus(createdProfile, 201, `${label} POST profile`);
      const profileId = createdProfile.json.created.id;

      push(await call('/api/v1/brain/profiles', { headers }));
      expectStatus(responses.at(-1), 200, `${label} GET profiles`);

      push(await call(`/api/v1/brain/profiles/${profileId}`, { method: 'DELETE', headers }));
      expectStatus(responses.at(-1), 200, `${label} DELETE profile`);
      push(await call(`/api/v1/brain/profiles/${profileId}`, { method: 'DELETE', headers }));
      expectStatus(responses.at(-1), 404, `${label} DELETE profile ausente`);

      const createdMcp = push(
        await call('/api/v1/brain/mcp/servers', {
          method: 'POST',
          headers,
          body: { name: 'MCP Contrato', transport: 'http', endpoint: 'http://localhost:5555/' },
        })
      );
      expectStatus(createdMcp, 201, `${label} POST mcp`);
      const mcpId = createdMcp.json.created.id;

      push(
        await call(`/api/v1/brain/mcp/servers/${mcpId}/approval`, {
          method: 'PATCH',
          headers,
          body: { is_approved: true },
        })
      );
      expectStatus(responses.at(-1), 200, `${label} PATCH approval`);
      push(
        await call(`/api/v1/brain/mcp/servers/${mcpId}/approval`, {
          method: 'PATCH',
          headers,
          body: { is_approved: false },
        })
      );
      expectStatus(responses.at(-1), 200, `${label} PATCH revoke`);

      push(await call(`/api/v1/brain/mcp/servers/${mcpId}`, { method: 'DELETE', headers }));
      expectStatus(responses.at(-1), 200, `${label} DELETE mcp`);
      push(await call(`/api/v1/brain/mcp/servers/${mcpId}`, { method: 'DELETE', headers }));
      expectStatus(responses.at(-1), 400, `${label} DELETE mcp ausente`);

      push(
        await call('/api/v1/brain/profiles', {
          method: 'POST',
          headers,
          body: { name: 'x', baseUrl: 'http://localhost:1' },
        })
      );
      expectStatus(responses.at(-1), 400, `${label} POST profile inválido`);

      return responses;
    };

    const offSequence = await sequence(
      (route, options) => fetchJson(expressOffBase, route, options),
      hOff,
      'Express sem proxy'
    );
    const onSequence = await sequence(
      (route, options) => fetchJson(expressOnBase, route, options),
      hOn,
      'Express com proxy (Axum)'
    );
    const axumSequence = await sequence(
      (route, options) => fetchJson(axumBase, route, options),
      hOn,
      'Axum direto'
    );
    assert.equal(onSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      same(onSequence[index].json, offSequence[index].json, `sequência ON#${index}`);
      assert.equal(onSequence[index].status, offSequence[index].status, `status ON#${index}`);
      same(axumSequence[index].json, offSequence[index].json, `sequência Axum#${index}`);
      assert.equal(axumSequence[index].status, offSequence[index].status, `status Axum#${index}`);
    }
    log('PASS sequência autenticada (200/201/200/200/404/201/200/200/200/400/400) idêntica nos 3 backends');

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
    console.error(`[contract:axum:brain] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
