#!/usr/bin/env node
/**
 * Contrato do domínio `integrations` (Lote U): Express (proxy off/on) × Axum.
 *
 * Cobre as 18 rotas de `server/routes/integrationsRouter.ts`:
 *  - 2 migradas de leitura (default): `GET /integrations`, `GET /github/history`;
 *  - 4 migradas de escrita sob CALMON_RUST_WRITES=integrations:
 *    `PUT /integrations/:id`, `POST /integrations/context-sets`,
 *    `PUT /integrations/context-sets/:id/agents`,
 *    `DELETE /integrations/context-sets/:id`;
 *  - 12 adiadas: GitHub inspect/import-skill, Figma sync, GitHub inspect,
 *    GitHub incorporate e os endpoints de OAuth (status/credentials/start e
 *    callbacks).
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; 403 cookie-only sem CSRF;
 *    sequência autenticada (sucesso/404/400) idêntica no Express sem proxy, no
 *    Express com proxy (Axum) e no Axum direto;
 *  - adiada: 401 idêntico com proxy off/on e Axum 404 (não exposta). As que
 *    respondem antes de rede/estado são executadas autenticadas (incorporate
 *    sem confirmação, OAuth start sem client id); as demais ficam no 401.
 *  - callbacks OAuth (públicos): 400 "State inválido." idêntico off/on e Axum 404.
 *
 * Normalização declarada: timestamps ISO-8601 → `<ts>` e ids de context set
 * `ctx_<10 hex>` → `<ctx-id>`. Nada mais é normalizado.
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
const log = (message) => console.log(`[contract:axum:integrations] ${message}`);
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
const CONTEXT_SET_ID = /^ctx_[0-9a-f]{10}$/;
function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (CONTEXT_SET_ID.test(value)) return '<ctx-id>';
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
 * As 15 rotas. `migrated` = servida pelo Axum (leitura sempre; escrita só com a
 * flag, que este contrato liga no Axum e no Express com proxy).
 */
const ALL_ROUTES = [
  { method: 'GET', route: '/api/v1/integrations', migrated: true },
  { method: 'PUT', route: '/api/v1/integrations/github', migrated: true },
  { method: 'POST', route: '/api/v1/integrations/github/inspect', migrated: false },
  { method: 'POST', route: '/api/v1/integrations/github/import-skill', migrated: false },
  { method: 'POST', route: '/api/v1/integrations/figma/sync', migrated: false },
  { method: 'POST', route: '/api/v1/integrations/context-sets', migrated: true },
  { method: 'PUT', route: '/api/v1/integrations/context-sets/ctx_x/agents', migrated: true },
  { method: 'DELETE', route: '/api/v1/integrations/context-sets/ctx_x', migrated: true },
  { method: 'GET', route: '/api/v1/github/history', migrated: true },
  { method: 'POST', route: '/api/v1/github/inspect', migrated: false },
  { method: 'POST', route: '/api/v1/github/incorporate', migrated: false },
  { method: 'GET', route: '/api/v1/integrations/oauth/github/status', migrated: false },
  { method: 'POST', route: '/api/v1/integrations/oauth/github/credentials', migrated: false },
  { method: 'DELETE', route: '/api/v1/integrations/oauth/github/credentials', migrated: false },
  { method: 'GET', route: '/api/v1/integrations/oauth/github/start', migrated: false },
  { method: 'GET', route: '/api/v1/integrations/oauth/google/start', migrated: false },
];

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-integrations-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-integrations-on-'));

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
          CALMON_RUST_WRITES: 'integrations',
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
        CALMON_RUST_WRITES: 'integrations',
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

    // ---------------- 401 das 16 rotas com requireAuth ----------------
    for (const { method, route, migrated } of ALL_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method });
      if (migrated) {
        expectStatus(axum, 401, `401 Axum ${method} ${route}`);
        same(axum.json, off.json, `401 Axum ${method} ${route}`);
      } else {
        expectStatus(axum, 404, `404 Axum (adiada) ${method} ${route}`);
        assert.equal(axum.json.code, 'not_found', `envelope inesperado do Axum em ${method} ${route}`);
      }
    }
    log('PASS 401/404 das 16 rotas com auth (Express off/on idênticos; Axum só expõe as 6 migradas)');

    // ---------------- callbacks OAuth (públicos) ----------------
    for (const provider of ['github', 'google']) {
      const route = `/api/v1/integrations/oauth/${provider}/callback?code=x&state=y`;
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      expectStatus(off, 400, `callback sem proxy ${provider}`);
      expectStatus(on, 400, `callback com proxy ${provider}`);
      assert.equal(off.text, 'State inválido.');
      assert.equal(on.text, off.text);
      const axum = await fetchJson(axumBase, route);
      expectStatus(axum, 404, `Axum não expõe o callback ${provider}`);
    }
    log('PASS callbacks OAuth: 400 "State inválido." off/on, Axum 404');

    // ---------------- 403 cookie-only sem CSRF na escrita migrada ----------------
    {
      const off = await fetchJson(expressOffBase, '/api/v1/integrations/context-sets', {
        method: 'POST',
        headers: { cookie: sessionOff.cookie },
        body: { name: 'csrf', content: 'csrf' },
      });
      const on = await fetchJson(expressOnBase, '/api/v1/integrations/context-sets', {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body: { name: 'csrf', content: 'csrf' },
      });
      const axum = await fetchJson(axumBase, '/api/v1/integrations/context-sets', {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body: { name: 'csrf', content: 'csrf' },
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 cookie sem CSRF (${label})`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
      }
      same(on.json, off.json, '403 CSRF');
      same(axum.json, off.json, '403 CSRF Axum');
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- leitura GET /integrations ----------------
    {
      const off = await fetchJson(expressOffBase, '/api/v1/integrations', { headers: hOff });
      const on = await fetchJson(expressOnBase, '/api/v1/integrations', { headers: hOn });
      expectStatus(off, 200, 'GET /integrations sem proxy');
      expectStatus(on, 200, 'GET /integrations com proxy');
      same(on.json, off.json, 'GET /integrations off × on');
      assert.ok(off.json.connectors.length >= 2);
      assert.ok(Array.isArray(off.json.context_sets));

      const connectors = JSON.stringify([
        { id: 'github', name: 'GitHub', connected: false },
        { id: 'huggingface', name: 'Hugging Face', connected: false },
      ]);
      const contextSets = JSON.stringify([{ id: 'ctx_direto', name: 'Direto' }]);
      const axum = await fetchJson(axumBase, '/api/v1/integrations', {
        headers: {
          ...hOn,
          'X-Calmon-Integration-Connectors': connectors,
          'X-Calmon-Hf-Connected': '1',
          'X-Calmon-Context-Sets': contextSets,
        },
      });
      expectStatus(axum, 200, 'GET /integrations Axum direto');
      assert.equal(axum.json.connectors[1].connected, true);
      assert.equal(axum.json.context_sets[0].id, 'ctx_direto');

      const missing = await fetchJson(axumBase, '/api/v1/integrations', { headers: hOn });
      expectStatus(missing, 503, 'GET /integrations Axum sem estado');
      const invalid = await fetchJson(axumBase, '/api/v1/integrations', {
        headers: {
          ...hOn,
          'X-Calmon-Integration-Connectors': 'nao-json',
          'X-Calmon-Hf-Connected': '0',
          'X-Calmon-Context-Sets': '[]',
        },
      });
      expectStatus(invalid, 400, 'GET /integrations Axum com header inválido');
    }
    log('PASS GET /integrations: 200 off/on, 200/503/400 no Axum, sync do Hugging Face');

    // ---------------- leitura GET /github/history ----------------
    {
      const off = await fetchJson(expressOffBase, '/api/v1/github/history', { headers: hOff });
      const on = await fetchJson(expressOnBase, '/api/v1/github/history', { headers: hOn });
      expectStatus(off, 200, 'GET /github/history sem proxy');
      expectStatus(on, 200, 'GET /github/history com proxy');
      same(on.json, off.json, 'GET /github/history off × on');
      assert.equal(off.json.examples.length, 4);
      assert.deepEqual(off.json.items, []);

      const inspections = JSON.stringify([
        { id: 'a', inspectedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'c', inspectedAt: '2026-01-03T00:00:00.000Z' },
        { id: 'b', inspectedAt: '2026-01-02T00:00:00.000Z' },
      ]);
      const axum = await fetchJson(axumBase, '/api/v1/github/history', {
        headers: { ...hOn, 'X-Calmon-Github-Inspections': inspections },
      });
      expectStatus(axum, 200, 'GET /github/history Axum direto');
      assert.equal(axum.json.examples[0].label, 'n8n-io/n8n');
      assert.deepEqual(
        axum.json.items.map((item) => item.id),
        ['c', 'b', 'a']
      );
    }
    log('PASS GET /github/history: 200 off/on, ordenação e exemplos no Axum');

    // ---------------- sequência autenticada das 4 escritas ----------------
    // `reads=false` no Axum direto: as leituras exigem os headers de estado que
    // só o proxy injeta; elas já são cobertas por off × on acima.
    const runSequence = async (call, headers, label, { reads = true } = {}) => {
      const responses = [];
      const push = (step, response) => {
        responses.push({ step, response });
        return response;
      };
      push(
        'put-connector',
        await call('/api/v1/integrations/github', {
          method: 'PUT',
          headers,
          body: {
            connected: true,
            token: 'ghp_contract_12345',
            target_ref: '  acme/contract  ',
            allowed_agents: ['agente_a', 'agente_b'],
          },
        })
      );
      if (reads) push('get-after-put', await call('/api/v1/integrations', { headers }));
      const created = push(
        'create-context',
        await call('/api/v1/integrations/context-sets', {
          method: 'POST',
          headers,
          body: { name: 'Contrato', content: 'conteúdo do contrato' },
        })
      );
      const id = created.json.id;
      push(
        'assign-agents',
        await call(`/api/v1/integrations/context-sets/${id}/agents`, {
          method: 'PUT',
          headers,
          body: { allowed_agents: ['x', 'y'] },
        })
      );
      push(
        'assign-missing',
        await call('/api/v1/integrations/context-sets/ctx_inexistente/agents', {
          method: 'PUT',
          headers,
          body: {},
        })
      );
      push(
        'delete-context',
        await call(`/api/v1/integrations/context-sets/${id}`, { method: 'DELETE', headers })
      );
      push(
        'delete-context-again',
        await call(`/api/v1/integrations/context-sets/${id}`, { method: 'DELETE', headers })
      );
      push(
        'create-invalid',
        await call('/api/v1/integrations/context-sets', {
          method: 'POST',
          headers,
          body: { name: 'só nome' },
        })
      );
      push(
        'put-missing-connector',
        await call('/api/v1/integrations/nao_existe', { method: 'PUT', headers, body: {} })
      );
      if (reads) push('get-final', await call('/api/v1/integrations', { headers }));
      return responses;
    };

    const callExpressOff = (route, options) => fetchJson(expressOffBase, route, options);
    const callExpressOn = (route, options) => fetchJson(expressOnBase, route, options);
    const callAxum = (route, options) => fetchJson(axumBase, route, options);

    const offSequence = await runSequence(callExpressOff, hOff, 'Express sem proxy');
    expectStatus(offSequence[0].response, 200, 'off PUT connector');
    expectStatus(offSequence[2].response, 201, 'off POST context set');
    expectStatus(offSequence[5].response, 200, 'off DELETE context set');
    expectStatus(offSequence[7].response, 400, 'off POST context set inválido');
    expectStatus(offSequence[8].response, 404, 'off PUT conector inexistente');

    const onSequence = await runSequence(callExpressOn, hOn, 'Express com proxy (Axum)');
    assert.equal(onSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      same(onSequence[index].response.json, offSequence[index].response.json, `sequência ON#${index}`);
      assert.equal(
        onSequence[index].response.status,
        offSequence[index].response.status,
        `status ON#${index}`
      );
    }
    log('PASS sequência das 4 escritas idêntica off × on (200/200/201/200/404/200/200/400/404/200)');

    const axumSequence = await runSequence(callAxum, hOn, 'Axum direto', { reads: false });
    const axumByStep = new Map(axumSequence.map((entry) => [entry.step, entry.response]));
    for (const { step, response } of offSequence) {
      const direct = axumByStep.get(step);
      if (!direct) continue;
      same(direct.json, response.json, `sequência Axum ${step}`);
      assert.equal(direct.status, response.status, `status Axum ${step}`);
    }
    log('PASS sequência das 4 escritas idêntica no Axum direto');

    // ---------------- adiadas executáveis sem rede/estado ----------------
    {
      const incorporate = await fetchJson(expressOffBase, '/api/v1/github/incorporate', {
        method: 'POST',
        headers: hOff,
        body: {},
      });
      const incorporateOn = await fetchJson(expressOnBase, '/api/v1/github/incorporate', {
        method: 'POST',
        headers: hOn,
        body: {},
      });
      expectStatus(incorporate, 400, 'incorporate sem aprovação (off)');
      expectStatus(incorporateOn, 400, 'incorporate sem aprovação (on)');
      same(incorporateOn.json, incorporate.json, 'incorporate off × on');

      for (const provider of ['github', 'google']) {
        const off = await fetchJson(expressOffBase, `/api/v1/integrations/oauth/${provider}/start`, {
          headers: hOff,
        });
        const on = await fetchJson(expressOnBase, `/api/v1/integrations/oauth/${provider}/start`, {
          headers: hOn,
        });
        expectStatus(off, 501, `oauth start ${provider} (off, sem client id)`);
        expectStatus(on, 501, `oauth start ${provider} (on, sem client id)`);
        same(on.json, off.json, `oauth start ${provider} off × on`);
      }
    }
    log('PASS adiadas executáveis: incorporate 400 e OAuth start 501 idênticos off/on');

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
    console.error(`[contract:axum:integrations] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
