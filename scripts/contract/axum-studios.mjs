#!/usr/bin/env node
/**
 * Contrato do domínio `studios` (Lote L): Express (proxy off/on) × Axum.
 *
 * Cobre as 26 rotas registradas em `server/routes/studiosRouter.ts`:
 *  - 17 migradas nesta fase (leituras e funções puras): coding tools,
 *    mcp/reload, coding messages GET, mock-server endpoints GET, o catch-all
 *    `ALL /mock(/*)?` (lê o snapshot `mock_endpoints` do SQLite),
 *    backend-studio (5), quality-studio (4), design-studio (3) e apps
 *    (GET/scaffold/download/delete, com store próprio do Axum);
 *  - 6 migradas sob flag/runtime: `POST /coding/run/stream` (IA) e as 5
 *    escritas (`CALMON_RUST_WRITES=studios`): coding messages POST/DELETE,
 *    approvals decide, mock-server endpoints POST/DELETE (comportamento
 *    completo em `contract:rust-writes:studios`).
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; 403 cookie-only sem CSRF nos
 *    POST; sucesso autenticado comparado nos 3 backends (apps: mesma sequência
 *    em cada store, comparando status e forma estável).
 *
 * Normalização declarada:
 *  - timestamps ISO-8601 (`created_at`, `updated_at`, `reloaded_at`) → `<ts>`;
 *  - ids aleatórios `mock_<hex8>` → `<mock-id>`;
 *  - caminhos absolutos dos diretórios de dados temporários → `<data-dir>`;
 *  - `duration_ms` (tempo de execução de SQL) → `<ms>`;
 *  - nas rotas de apps (memória POR PROCESSO no Node, SQLite no Axum),
 *    compara-se só o status e a forma estável (`deleted=true`, Content-Type do
 *    ZIP): o id do blueprint é aleatório e o store não é compartilhado.
 * Nada mais é normalizado: strings de templates, códigos de SQL/QA/WCAG e
 * shades da paleta são comparados exatos.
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
const log = (message) => console.log(`[contract:axum:studios] ${message}`);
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
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json, text, contentType: response.headers.get('content-type') };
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
const MOCK_ID = /^mock_[0-9a-f]{8}$/;
// Diretórios temporários dos dois Express: cada processo tem o seu e o Axum lê
// o do proxy. Caminhos absolutos de banco saem neles, então são normalizados
// (declarado no cabeçalho do contrato).
let volatileDataDirs = [];

function normalize(value) {
  if (typeof value === 'string') {
    for (const dir of volatileDataDirs) {
      if (value === dir || value.startsWith(`${dir}${path.sep}`)) {
        return `<data-dir>${value.slice(dir.length).split(path.sep).join('/')}`;
      }
    }
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (MOCK_ID.test(value)) return '<mock-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        // Duração medida do SQL/execução varia entre processos.
        key === 'duration_ms' ? '<ms>' : normalize(item),
      ])
    );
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

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-studios-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-studios-on-'));
  volatileDataDirs = [dataDirOff, dataDirOn];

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
        // semeadura continua no Express).
        CALMON_RUST_WRITES: 'studios',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // Semeia mensagens de código e mock endpoints pelo Express (flag de
    // escrita desligada): as leituras migradas do Axum leem o MESMO SQLite
    // (dataDirOn) ou recebem o estado em memória pelo header.
    for (const [base, auth] of [
      [expressOffBase, hOff],
      [expressOnBase, hOn],
    ]) {
      for (const content of ['primeira mensagem', 'segunda mensagem']) {
        const seeded = await fetchJson(base, '/api/v1/coding/sessions/sess-contrato/messages', {
          method: 'POST',
          headers: auth,
          body: { content, project_id: 'proj-contrato' },
        });
        expectStatus(seeded, 201, `seed coding message ${base}`);
      }
      const created = await fetchJson(base, '/api/v1/mock-server/endpoints', {
        method: 'POST',
        headers: auth,
        body: { name: 'Contrato', method: 'PATCH', path: 'api/contrato', latency_ms: 0 },
      });
      expectStatus(created, 201, `seed mock endpoint ${base}`);
    }

    const MIGRATED = [
      { method: 'GET', route: '/api/v1/coding/tools' },
      { method: 'POST', route: '/api/v1/mcp/reload' },
      { method: 'GET', route: '/api/v1/coding/sessions/sess-contrato/messages' },
      { method: 'GET', route: '/api/v1/mock-server/endpoints', stateHeader: 'X-Calmon-Mock-Endpoints' },
      { method: 'GET', route: '/api/v1/backend-studio/databases/proj-contrato' },
      { method: 'POST', route: '/api/v1/backend-studio/sql/inspect', body: { db_path: 'brain.db' } },
      { method: 'POST', route: '/api/v1/backend-studio/sql/query', body: { query: 'SELECT * FROM tasks WHERE status = "in_progress"' } },
      { method: 'POST', route: '/api/v1/backend-studio/sql/query', body: { query: 'DROP TABLE users' } },
      { method: 'POST', route: '/api/v1/backend-studio/sql/audit', body: { db_path: 'brain.db', query: 'SELECT * FROM auth_users' } },
      { method: 'POST', route: '/api/v1/backend-studio/sql/audit', body: { db_path: 'brain.db', query: "SELECT username FROM auth_users WHERE username = 'ana'" } },
      { method: 'GET', route: '/api/v1/quality-studio/tests/proj-contrato' },
      { method: 'POST', route: '/api/v1/quality-studio/run', body: { project_id: 'proj-contrato' } },
      { method: 'POST', route: '/api/v1/quality-studio/generate-playwright', body: { target_url: 'https://exemplo.dev', scenario_name: 'Login de usuário!' } },
      { method: 'GET', route: '/api/v1/quality-studio/chaos-edge-cases' },
      { method: 'POST', route: '/api/v1/design-studio/palette', body: { hex_primary: '#0ea5e9', name: 'Oceano Studio' } },
      { method: 'POST', route: '/api/v1/design-studio/palette', body: {} },
      { method: 'POST', route: '/api/v1/design-studio/audit-wcag', body: { markup: '<img src="x">\n<button></button>\n<input type="text">\n<a href="#">clique aqui</a>\n<div>ok</div>' } },
      { method: 'GET', route: '/api/v1/design-studio/components/navbar' },
      { method: 'GET', route: '/api/v1/design-studio/components/feature_card' },
      { method: 'GET', route: '/api/v1/design-studio/components/stats_grid' },
      // Catch-all do servidor simulado: o Axum lê o MESMO snapshot
      // `mock_endpoints` do SQLite do proxy (o seed acima persiste os defaults).
      { method: 'GET', route: '/api/v1/mock/api/users' },
      { method: 'GET', route: '/api/v1/mock/api/inexistente', expect: 404 },
    ];

    // ---------------- 401 sem credencial ----------------
    for (const { method, route, body } of MIGRATED) {
      const off = await fetchJson(expressOffBase, route, { method, body });
      const on = await fetchJson(expressOnBase, route, { method, body });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method, body });
      expectStatus(axum, 401, `401 Axum ${method} ${route}`);
      same(axum.json, off.json, `401 Axum ${method} ${route}`);
    }
    log(`PASS 401 das ${MIGRATED.length} chamadas migradas nos 3 backends`);

    // ---------------- 403 cookie-only sem CSRF nos POST migrados ----------------
    for (const route of [
      '/api/v1/mcp/reload',
      '/api/v1/backend-studio/sql/query',
      '/api/v1/design-studio/palette',
    ]) {
      const body = { query: 'SELECT 1', hex_primary: '#fff' };
      const off = await fetchJson(expressOffBase, route, {
        method: 'POST',
        headers: { cookie: sessionOff.cookie },
        body,
      });
      const on = await fetchJson(expressOnBase, route, {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body,
      });
      const axum = await fetchJson(axumBase, route, {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body,
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 cookie sem CSRF (${label}) ${route}`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
      }
      same(on.json, off.json, `403 CSRF ${route}`);
      same(axum.json, off.json, `403 CSRF Axum ${route}`);
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- sucesso autenticado das migradas ----------------
    for (const { method, route, body, stateHeader, expect = 200 } of MIGRATED) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
      const axumHeaders = stateHeader
        ? { ...hOn, [stateHeader]: JSON.stringify(on.json) }
        : hOn;
      const axum = await fetchJson(axumBase, route, { method, headers: axumHeaders, body });
      expectStatus(off, expect, `Express sem proxy ${method} ${route}`);
      expectStatus(on, expect, `Express com proxy ${method} ${route}`);
      expectStatus(axum, expect, `Axum ${method} ${route}`);
      same(on.json, off.json, `sucesso ${method} ${route} (off × on)`);
      same(axum.json, off.json, `sucesso ${method} ${route} (off × Axum)`);
    }
    log(`PASS sucesso das ${MIGRATED.length} chamadas migradas idêntico nos 3 backends`);

    // ---------------- apps: store por backend (migrado com semântica própria) ----------------
    // O Node mantém `appProjectStore` em memória (por processo); o Axum persiste
    // em `app_state_snapshots['app_projects_rust']` sob o lease `studios`. Não há
    // estado compartilhado, então cada backend roda a MESMA sequência no próprio
    // store e a comparação é de status + forma estável (ids são aleatórios).
    const scaffold = (base, auth) =>
      fetchJson(base, '/api/v1/apps/scaffold', {
        method: 'POST',
        headers: auth,
        body: { presetId: 'habitos_diarios', name: 'Contrato', platform: 'both', useAi: false },
      });

    const exerciseApps = async (base, auth, label) => {
      const created = await scaffold(base, auth);
      expectStatus(created, 200, `${label} POST /apps/scaffold`);
      const id = created.json.blueprint?.id;
      assert.ok(typeof id === 'string' && id, `${label}: scaffold sem blueprint.id`);
      assert.equal(created.json.blueprint.platform, 'both', `${label}: plataforma`);
      assert.ok(Array.isArray(created.json.files) && created.json.files.length > 0, `${label}: arquivos`);
      assert.equal(typeof created.json.preview_html, 'string', `${label}: preview_html`);
      assert.ok(created.json.zip_size_bytes > 0, `${label}: zip vazio`);

      const listed = await fetchJson(base, '/api/v1/apps', { headers: auth });
      expectStatus(listed, 200, `${label} GET /apps`);
      assert.ok(Array.isArray(listed.json.presets), `${label}: presets`);
      assert.ok(
        listed.json.items.some((item) => item.blueprint?.id === id),
        `${label}: app criado não aparece na listagem`
      );

      const download = await fetchJson(base, `/api/v1/apps/${encodeURIComponent(id)}/download`, {
        headers: auth,
      });
      expectStatus(download, 200, `${label} GET /apps/:id/download`);
      assert.match(String(download.contentType), /application\/zip/, `${label}: content-type do ZIP`);
      assert.ok(download.text.length > 0, `${label}: ZIP vazio`);

      const deleted = await fetchJson(base, `/api/v1/apps/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: auth,
      });
      expectStatus(deleted, 200, `${label} DELETE /apps/:id`);
      assert.equal(deleted.json.deleted, true, `${label}: deleted`);
      assert.equal(deleted.json.id, id, `${label}: id devolvido`);
      const after = await fetchJson(base, '/api/v1/apps', { headers: auth });
      assert.ok(
        !after.json.items.some((item) => item.blueprint?.id === id),
        `${label}: app continua listado após o delete`
      );
    };

    await exerciseApps(expressOffBase, hOff, 'Express sem proxy');
    await exerciseApps(expressOnBase, hOn, 'Express com proxy');
    await exerciseApps(axumBase, hOn, 'Axum');
    log('PASS apps (scaffold/lista/download/delete) nos 3 backends, cada um no próprio store');

    // ---------------- migradas sob flag/runtime: validação antes do efeito ----------------
    for (const [label, route, body] of [
      [
        'POST coding messages',
        '/api/v1/coding/sessions/sess-contrato/messages',
        { content: '   ' },
      ],
      ['POST coding/run/stream', '/api/v1/coding/run/stream', { prompt: '   ' }],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', headers: hOn, body });
      const axum = await fetchJson(axumBase, route, { method: 'POST', headers: hOn, body });
      expectStatus(off, 400, `Express sem proxy ${label}`);
      expectStatus(on, 400, `Express com proxy ${label}`);
      expectStatus(axum, 400, `Axum ${label}`);
      same(on.json, off.json, `${label} (off × on)`);
      same(axum.json, off.json, `${label} (off × Axum)`);
      log(`PASS ${label} → 400 {detail} idêntico nos 3 backends`);
    }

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
    console.error(`[contract:axum:studios] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
