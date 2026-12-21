#!/usr/bin/env node
/**
 * Contrato único do domínio `workflows` (10 rotas, Lote D da Fase 4).
 *
 * Migradas (leitura, estado do Node via headers internos):
 *   GET /api/v1/workflows            (com ?limit= 1..60)
 *   GET /api/v1/office/state
 * Migradas sem depender de flag:
 *   POST /api/v1/office/roundtable   (runtime de IA; 502 sem ele)
 *   POST /api/v1/artifacts/generate  (runtime de IA; 502 sem ele)
 *   POST /api/v1/workflows/:id/cancel (só marca a execução ativa do processo)
 * Migradas sob `CALMON_RUST_WRITES=workflows` (o Axum as expõe no processo do
 * contrato; o comportamento completo fica em rust-writes-workflows.mjs):
 *   POST   /api/v1/workflows/generate
 *   POST   /api/v1/workflows
 *   PUT    /api/v1/workflows/:id
 *   DELETE /api/v1/workflows/:id
 *   POST   /api/v1/workflows/:id/run
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 quando
 * aplicável. Nas migradas compara Express sem proxy × Express com proxy × Axum
 * direto; nas sob flag o Axum roda com a flag e o 401 é comparado. O guard
 * CSRF do Express continua coberto (cookie-only sem X-CSRF-Token → 403). Só
 * campos voláteis são normalizados: timestamps gerados no boot de cada
 * processo Express (created_at/updated_at/last_run_at/started_at/finished_at).
 *
 * Sobe 2 Express (diretórios SQLite separados, o Axum lê o do proxy) + 1 Axum
 * em portas livres e encerra todos os processos no finally.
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

const WORKFLOWS = '/api/v1/workflows';
const OFFICE_STATE = '/api/v1/office/state';

/**
 * As 10 rotas do domínio: método, caminho, se já migraram para o Axum e o
 * corpo usado nas checagens de 401/403. Ids de path são placeholders.
 */
const ALL_ROUTES = [
  { method: 'GET', route: WORKFLOWS, migrated: true },
  { method: 'GET', route: OFFICE_STATE, migrated: true },
  { method: 'POST', route: '/api/v1/office/roundtable', migrated: true, body: { topic: 'Contrato' } },
  { method: 'POST', route: '/api/v1/artifacts/generate', migrated: true, body: { kind: 'pdf', topic: 'Contrato' } },
  { method: 'POST', route: `${WORKFLOWS}/generate`, migrated: true, body: { prompt: 'Contrato' } },
  { method: 'POST', route: WORKFLOWS, migrated: true, body: { title: 'Contrato' } },
  { method: 'PUT', route: `${WORKFLOWS}/wf_inexistente`, migrated: true, body: { title: 'Contrato' } },
  { method: 'DELETE', route: `${WORKFLOWS}/wf_inexistente`, migrated: true },
  { method: 'POST', route: `${WORKFLOWS}/wf_inexistente/run`, migrated: true },
  { method: 'POST', route: `${WORKFLOWS}/wf_inexistente/cancel`, migrated: true },
];

const children = [];

const log = (message) => console.log(`[contract:axum:workflows] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reserva N portas livres simultaneamente (garante que sejam distintas). */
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
  for (const entry of [...children].reverse()) {
    await stopTracked(entry);
  }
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

/** Compila (incremental) e devolve o caminho do binário do Axum. */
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
    signal: AbortSignal.timeout(10_000),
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

/** Cria uma sessão real pelo auto-login local (loopback) e guarda cookie+token. */
async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.equal(json.status, 'authenticated', `auth/local inesperado: ${text}`);
  assert.ok(typeof json.session_token === 'string' && json.session_token.length > 0);
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
}

/** Conclui a troca de senha obrigatória do primeiro login. */
async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      current_password: ADMIN_PASSWORD,
      new_password: ADMIN_PASSWORD_NEW,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `change-password respondeu ${response.status}: ${text}`);
}

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** Campos voláteis entre processos: timestamps gerados no boot de cada Express. */
const VOLATILE_KEYS = new Set([
  'created_at',
  'updated_at',
  'last_run_at',
  'started_at',
  'finished_at',
]);

function normalizeVolatile(value) {
  if (Array.isArray(value)) return value.map(normalizeVolatile);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = VOLATILE_KEYS.has(key) ? '<volatile>' : normalizeVolatile(inner);
    }
    return out;
  }
  return value;
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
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
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-workflows-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-workflows-on-'));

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
    // /livez não passa pelo proxy: nenhum aviso [axum-proxy] enquanto o Axum sobe.
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    // Axum depois do Express com proxy: ele lê o mesmo SQLite (já criado) e
    // valida as mesmas sessões gravadas pelo Node.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        // Expõe as escritas do domínio (o proxy segue sem a flag para o round
        // trip continuar sendo servido pelo Express).
        CALMON_RUST_WRITES: 'workflows',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // --- GET /workflows: Express off × on (proxy) × Axum ---
    const offWorkflows = await fetchJson(expressOffBase, WORKFLOWS, { headers: hOff });
    const onWorkflows = await fetchJson(expressOnBase, WORKFLOWS, { headers: hOn });
    expectStatus(offWorkflows, 200, `Express sem proxy ${WORKFLOWS}`);
    expectStatus(onWorkflows, 200, `Express com proxy ${WORKFLOWS}`);

    const axumWorkflows = await fetchJson(axumBase, WORKFLOWS, {
      headers: {
        ...hOn,
        'X-Calmon-Workflows': headerSafeJson(offWorkflows.json.workflows),
        'X-Calmon-Workflow-Runs': headerSafeJson(offWorkflows.json.runs),
      },
    });
    expectStatus(axumWorkflows, 200, `Axum ${WORKFLOWS}`);
    assert.ok(Array.isArray(offWorkflows.json.workflows) && offWorkflows.json.workflows.length >= 2);
    assert.equal(offWorkflows.json.templates.length, 5, 'templates do Express');
    assert.equal(offWorkflows.json.runs.length, 1, 'execuções do Express');
    assert.deepEqual(
      normalizeVolatile(onWorkflows.json),
      normalizeVolatile(offWorkflows.json),
      'workflows divergentes (proxy × Express)'
    );
    assert.deepEqual(
      normalizeVolatile(axumWorkflows.json),
      normalizeVolatile(offWorkflows.json),
      'workflows divergentes (Axum × Express)'
    );
    assert.deepEqual(onWorkflows.json.templates, offWorkflows.json.templates);
    log(
      `PASS ${WORKFLOWS} 200 → ${offWorkflows.json.workflows.length} fluxos, ` +
        `${offWorkflows.json.runs.length} execução, ${offWorkflows.json.templates.length} templates`
    );

    // --- GET /office/state: Express off × on (proxy) × Axum ---
    const offOffice = await fetchJson(expressOffBase, OFFICE_STATE, { headers: hOff });
    const onOffice = await fetchJson(expressOnBase, OFFICE_STATE, { headers: hOn });
    const axumOffice = await fetchJson(axumBase, OFFICE_STATE, {
      headers: {
        ...hOn,
        'X-Calmon-Office-Statuses': headerSafeJson(offOffice.json.statuses),
        'X-Calmon-Active-Roundtable': headerSafeJson(offOffice.json.active_roundtable),
        'X-Calmon-Recent-Roundtables': headerSafeJson(offOffice.json.recent_roundtables),
      },
    });
    expectStatus(offOffice, 200, `Express sem proxy ${OFFICE_STATE}`);
    expectStatus(onOffice, 200, `Express com proxy ${OFFICE_STATE}`);
    expectStatus(axumOffice, 200, `Axum ${OFFICE_STATE}`);
    assert.deepEqual(
      normalizeVolatile(onOffice.json),
      normalizeVolatile(offOffice.json),
      'office/state divergente (proxy × Express)'
    );
    assert.deepEqual(
      normalizeVolatile(axumOffice.json),
      normalizeVolatile(offOffice.json),
      'office/state divergente (Axum × Express)'
    );
    log(
      `PASS ${OFFICE_STATE} 200 → ${offOffice.json.statuses.length} status, ` +
        `mesa ativa ${offOffice.json.active_roundtable ? 'sim' : 'não'}`
    );

    // --- Round trip: escrita no Express (adiada) aparece no GET migrado ---
    const created = await fetchJson(expressOnBase, WORKFLOWS, {
      method: 'POST',
      headers: hOn,
      body: { title: 'Fluxo contrato', description: 'Criado pelo contrato.' },
    });
    expectStatus(created, 201, `Express com proxy POST ${WORKFLOWS}`);
    const afterCreate = await fetchJson(expressOnBase, WORKFLOWS, { headers: hOn });
    expectStatus(afterCreate, 200, `Express com proxy ${WORKFLOWS} (após criar)`);
    assert.equal(
      afterCreate.json.workflows[0]?.title,
      'Fluxo contrato',
      'o fluxo criado não apareceu no GET via proxy'
    );
    log(`PASS ${WORKFLOWS} round trip → fluxo criado no Express visível via Axum`);

    // --- 401 sem credencial nas migradas ---
    for (const route of [WORKFLOWS, OFFICE_STATE]) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.equal(on.status, off.status, `proxy alterou o 401 de ${route}`);
      assert.equal(axum.status, off.status, `Axum respondeu ${axum.status} em ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }
    log(`PASS 401 em ${WORKFLOWS} e ${OFFICE_STATE} (Express off/on e Axum idênticos)`);

    // --- Axum valida os headers internos das migradas ---
    const axumInvalid = await fetchJson(axumBase, WORKFLOWS, {
      headers: { ...hOn, 'X-Calmon-Workflows': '{nao-e-json', 'X-Calmon-Workflow-Runs': '[]' },
    });
    expectStatus(axumInvalid, 400, 'Axum header de workflows inválido');
    assert.equal(axumInvalid.json.code, 'invalid_workflows_header');

    const axumOversized = await fetchJson(axumBase, WORKFLOWS, {
      headers: {
        ...hOn,
        'X-Calmon-Workflows': '[]',
        'X-Calmon-Workflow-Runs': JSON.stringify(['x'.repeat(13_000)]),
      },
    });
    expectStatus(axumOversized, 400, 'Axum header de execuções acima do teto');
    assert.equal(axumOversized.json.code, 'invalid_workflow_runs_header');

    const axumMissing = await fetchJson(axumBase, WORKFLOWS, { headers: hOn });
    expectStatus(axumMissing, 503, 'Axum sem headers de workflows');
    assert.equal(axumMissing.json.code, 'service_unavailable');

    const axumOfficeInvalid = await fetchJson(axumBase, OFFICE_STATE, {
      headers: {
        ...hOn,
        'X-Calmon-Office-Statuses': '[]',
        'X-Calmon-Active-Roundtable': '[1]',
        'X-Calmon-Recent-Roundtables': '[]',
      },
    });
    expectStatus(axumOfficeInvalid, 400, 'Axum mesa ativa inválida');
    assert.equal(axumOfficeInvalid.json.code, 'invalid_active_roundtable_header');

    // --- Rotas migradas sob flag/runtime: 401/403/Axum ---
    assert.equal(ALL_ROUTES.length, 10, 'o contrato precisa cobrir as 10 rotas');
    const migratedWrites = ALL_ROUTES.filter((entry) => entry.method !== 'GET');

    for (const entry of migratedWrites) {
      const label = `${entry.method} ${entry.route}`;
      const off401 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      const on401 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(off401, 401, `${label} sem credencial (Express)`);
      assert.deepEqual(on401.json, off401.json, `${label}: 401 divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(axum, 401, `${label} sem credencial (Axum)`);
      assert.deepEqual(axum.json, off401.json, `${label}: 401 divergente (Axum × Express)`);

      // Cookie-only sem X-CSRF-Token: o guard do Express bloqueia as escritas.
      const off403 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOff.cookie },
        body: entry.body,
      });
      const on403 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOn.cookie },
        body: entry.body,
      });
      expectStatus(off403, 403, `${label} cookie sem CSRF (Express)`);
      assert.deepEqual(on403.json, off403.json, `${label}: 403 divergente (proxy × Express)`);

      log(`PASS ${label} → 401/403 Express (proxy on/off idênticos) · Axum 401 (migrada)`);
    }

    // --- GET /workflows?limit=: mesmo recorte no Express e no Axum ---
    for (const query of ['?limit=1', '?limit=0', '?limit=abc', '?limit=100']) {
      const offLimit = await fetchJson(expressOffBase, `${WORKFLOWS}${query}`, { headers: hOff });
      const axumLimit = await fetchJson(axumBase, `${WORKFLOWS}${query}`, {
        headers: {
          ...hOn,
          'X-Calmon-Workflows': headerSafeJson(offLimit.json.workflows),
          'X-Calmon-Workflow-Runs': headerSafeJson(offLimit.json.runs),
        },
      });
      expectStatus(offLimit, 200, `Express ${WORKFLOWS}${query}`);
      expectStatus(axumLimit, 200, `Axum ${WORKFLOWS}${query}`);
      assert.deepEqual(
        normalizeVolatile(axumLimit.json),
        normalizeVolatile(offLimit.json),
        `workflows divergentes em ${query}`
      );
    }
    log(`PASS ${WORKFLOWS}?limit= (Express × Axum)`);

    // --- POST /workflows/:id/cancel: 200 idêntico sem execução ativa ---
    const offCancel = await fetchJson(expressOffBase, `${WORKFLOWS}/wf_inexistente/cancel`, {
      method: 'POST',
      headers: hOff,
    });
    const onCancel = await fetchJson(expressOnBase, `${WORKFLOWS}/wf_inexistente/cancel`, {
      method: 'POST',
      headers: hOn,
    });
    const axumCancel = await fetchJson(axumBase, `${WORKFLOWS}/wf_inexistente/cancel`, {
      method: 'POST',
      headers: hOn,
    });
    expectStatus(offCancel, 200, `Express sem proxy POST ${WORKFLOWS}/:id/cancel`);
    expectStatus(onCancel, 200, `Express com proxy POST ${WORKFLOWS}/:id/cancel`);
    expectStatus(axumCancel, 200, `Axum POST ${WORKFLOWS}/:id/cancel`);
    assert.deepEqual(onCancel.json, offCancel.json, 'cancel divergente (proxy × Express)');
    assert.deepEqual(axumCancel.json, offCancel.json, 'cancel divergente (Axum × Express)');
    assert.equal(offCancel.json.cancelled, false);
    log(`PASS POST ${WORKFLOWS}/:id/cancel 200 (sem execução ativa, três lados idênticos)`);

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio workflows completo (10 rotas migradas: 2 leituras + 5 sob flag + roundtable + artefatos + cancel)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:workflows] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
