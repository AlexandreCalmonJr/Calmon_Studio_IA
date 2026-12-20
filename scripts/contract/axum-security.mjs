#!/usr/bin/env node
/**
 * Contrato do domínio `security` (Lote P): Express (proxy off/on) × Axum.
 *
 * Cobre as 12 rotas de `server/routes/securityRouter.ts`:
 *  - 5 leituras migradas: `GET /security/cyber-shield-status`,
 *    `GET /security/policy-templates`, `POST /security/red-team/:projectId`,
 *    `GET /security/permissions-matrix` e `GET /security/sentinel`;
 *  - 4 escritas sob `CALMON_RUST_WRITES=security`: `POST /security/network-isolation`,
 *    `POST /security/apply-policy`, `PUT /security/permissions-matrix/:agentRole`
 *    e `POST /security/sentinel/vault`;
 *  - 3 adiadas: `POST /security/scan-cves/:projectId`,
 *    `POST /security/sentinel/scan` e `POST /security/sentinel/incidents/:id/playbook`.
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; 403 de papel e 403 de CSRF
 *    cookie-only idênticos; sucesso autenticado comparado entre Express sem
 *    proxy, Express com proxy (Axum) e Axum direto;
 *  - adiada: 401 idêntico off/on, Axum 404 (não exposta) e o caso autenticado
 *    seguro (200 de leitura de disco / 400 de validação / 404) continua no Express.
 *
 * Normalização declarada: timestamps ISO-8601 (audited_at, updated_at,
 * scanned_at, applied_at, created_at dos incidentes) → `<ts>`. Nada mais é
 * normalizado; ids de auditoria não aparecem nas respostas HTTP.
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
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';
const DEV_PASSWORD = 'Contract@Dev#2026';
const AUD_PASSWORD = 'Contract@Aud#2026';

const children = [];
const log = (message) => console.log(`[contract:axum:security] ${message}`);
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

async function createUserSession(baseUrl, adminToken, username, password, role) {
  const created = await fetchJson(baseUrl, '/api/v1/auth/users', {
    method: 'POST',
    headers: { 'X-calmon-Session': adminToken },
    body: { username, display_name: username, password, role },
  });
  expectStatus(created, 201, `criação de @${username}`);
  const login = await fetchJson(baseUrl, '/api/v1/auth/password-login', {
    method: 'POST',
    body: { username, password },
  });
  expectStatus(login, 200, `login de @${username}`);
  return login.json.session_token;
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

// JSON em ASCII puro para ser um header HTTP válido (igual ao proxy real).
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

// Estado atual do banco do proxy: os headers de escrita são o que o Node enviaria.
function readSnapshot(dbFile, namespace) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
      .get(namespace);
    return row ? row.payload_json : null;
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

/** As 12 rotas do router; `migrated` = existe no Axum. */
const ALL_ROUTES = [
  { method: 'GET', route: '/api/v1/security/cyber-shield-status', migrated: true },
  { method: 'POST', route: '/api/v1/security/network-isolation', migrated: true },
  { method: 'GET', route: '/api/v1/security/policy-templates', migrated: true },
  { method: 'POST', route: '/api/v1/security/scan-cves/contrato', migrated: false },
  { method: 'POST', route: '/api/v1/security/red-team/contrato', migrated: true },
  { method: 'POST', route: '/api/v1/security/apply-policy', migrated: true },
  { method: 'GET', route: '/api/v1/security/permissions-matrix', migrated: true },
  { method: 'PUT', route: '/api/v1/security/permissions-matrix/coding_agent', migrated: true },
  { method: 'GET', route: '/api/v1/security/sentinel', migrated: true },
  { method: 'POST', route: '/api/v1/security/sentinel/scan', migrated: false },
  {
    method: 'POST',
    route: '/api/v1/security/sentinel/incidents/inc_inexistente/playbook',
    migrated: false,
  },
  { method: 'POST', route: '/api/v1/security/sentinel/vault', migrated: true },
];

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-security-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-security-on-'));
  const onDbFile = path.join(dataDirOn, 'brain.db');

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
          CALMON_RUST_WRITES: 'security',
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
        CALMON_SQLITE_PATH: onDbFile,
        CALMON_RUST_WRITES: 'security',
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
    const devOff = await createUserSession(
      expressOffBase,
      sessionOff.token,
      'devoff',
      DEV_PASSWORD,
      'developer'
    );
    const devOn = await createUserSession(
      expressOnBase,
      sessionOn.token,
      'devon',
      DEV_PASSWORD,
      'developer'
    );
    const audOff = await createUserSession(
      expressOffBase,
      sessionOff.token,
      'audoff',
      AUD_PASSWORD,
      'auditor'
    );
    const audOn = await createUserSession(
      expressOnBase,
      sessionOn.token,
      'audon',
      AUD_PASSWORD,
      'auditor'
    );

    // ---------------- 401 das 12 rotas nos 3 backends ----------------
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
    log('PASS 401/404 das 12 rotas (Express off/on idênticos; Axum só expõe as 8 migradas)');

    // ---------------- 403 de papel (requireRole) ----------------
    const roleCases = [
      {
        label: 'admin-only network-isolation com developer',
        method: 'POST',
        route: '/api/v1/security/network-isolation',
        tokenOff: devOff,
        tokenOn: devOn,
        body: { isolated: true },
      },
      {
        label: 'admin-only matriz com developer',
        method: 'PUT',
        route: '/api/v1/security/permissions-matrix/coding_agent',
        tokenOff: devOff,
        tokenOn: devOn,
        body: {},
      },
      {
        label: 'admin/developer apply-policy com auditor',
        method: 'POST',
        route: '/api/v1/security/apply-policy',
        tokenOff: audOff,
        tokenOn: audOn,
        body: { template_id: 'strict-csp' },
      },
    ];
    for (const entry of roleCases) {
      const off = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        headers: { 'X-calmon-Session': entry.tokenOff },
        body: entry.body,
      });
      const on = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        headers: { 'X-calmon-Session': entry.tokenOn },
        body: entry.body,
      });
      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        headers: { 'X-calmon-Session': entry.tokenOn },
        body: entry.body,
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 papel (${label}) ${entry.label}`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
        assert.equal(response.json.detail, off.json.detail, `detalhe 403 (${label})`);
      }
      same(on.json, off.json, `403 papel on×off ${entry.label}`);
      same(axum.json, off.json, `403 papel Axum ${entry.label}`);
    }
    log('PASS 403 de requireRole idêntico nos 3 backends ({detail, code})');

    // ---------------- 403 cookie-only sem CSRF nas 3 escritas ----------------
    const csrfCases = [
      {
        method: 'POST',
        route: '/api/v1/security/network-isolation',
        body: { isolated: true },
      },
      {
        method: 'POST',
        route: '/api/v1/security/apply-policy',
        body: { template_id: 'strict-csp' },
      },
      {
        method: 'PUT',
        route: '/api/v1/security/permissions-matrix/coding_agent',
        body: {},
      },
    ];
    for (const entry of csrfCases) {
      const call = (base, cookie) =>
        fetchJson(base, entry.route, {
          method: entry.method,
          headers: { cookie },
          body: entry.body,
        });
      const off = await call(expressOffBase, sessionOff.cookie);
      const on = await call(expressOnBase, sessionOn.cookie);
      const axum = await call(axumBase, sessionOn.cookie);
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 403, `403 CSRF (${label}) ${entry.method} ${entry.route}`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
        assert.equal(
          response.json.detail,
          'Requisição bloqueada pela verificação de origem da sessão.',
          `detalhe 403 (${label})`
        );
      }
      same(on.json, off.json, `403 CSRF on×off ${entry.route}`);
      same(axum.json, off.json, `403 CSRF Axum ${entry.route}`);
    }
    log('PASS 403 cookie-only sem CSRF idêntico nos 3 backends');

    // ---------------- leituras migradas: 200 × 3 backends ----------------
    const compareRead = async (route, method, stateHeadersFrom) => {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn });
      expectStatus(off, 200, `Express sem proxy ${method} ${route}`);
      expectStatus(on, 200, `Express com proxy ${method} ${route}`);
      same(on.json, off.json, `${method} ${route} off×on`);
      const axum = await fetchJson(axumBase, route, {
        method,
        headers: {
          ...hOn,
          ...(stateHeadersFrom ? stateHeadersFrom(off.json) : {}),
        },
      });
      expectStatus(axum, 200, `Axum ${method} ${route}`);
      same(axum.json, off.json, `${method} ${route} Axum×Express`);
      return off.json;
    };

    await compareRead('/api/v1/security/policy-templates', 'GET');
    const cyber = await compareRead(
      '/api/v1/security/cyber-shield-status',
      'GET',
      (json) => ({
        'X-Calmon-Network-Isolated': json.network_isolated ? '1' : '0',
        'X-Calmon-Kill-Switch': json.kill_switch_active ? '1' : '0',
        'X-Calmon-Pending-Approvals': String(json.pending_approvals),
      })
    );
    assert.equal(cyber.status, 'protected');
    assert.equal(cyber.active_policies, 4);

    const redTeam = await compareRead(
      '/api/v1/security/red-team/contrato',
      'POST',
      (json) => ({
        'X-Calmon-Vault-Locked': json.checks.find((check) => check.id === 'vault_lock').passed
          ? '1'
          : '0',
        'X-Calmon-Pii-Shield': json.checks.find((check) => check.id === 'pii_shield').passed
          ? '1'
          : '0',
        'X-Calmon-Ide-Files-Count': String(json.total_files_audited),
      })
    );
    assert.equal(redTeam.score, 100);

    const matrix = await compareRead(
      '/api/v1/security/permissions-matrix',
      'GET',
      (json) => ({
        'X-Calmon-Vault-Locked': json.vault_locked ? '1' : '0',
        'X-Calmon-Permissions-Matrix': headerSafeJson(json.rules),
      })
    );
    assert.ok(matrix.rules.length > 0);

    const sentinel = await compareRead(
      '/api/v1/security/sentinel',
      'GET',
      (json) => ({
        'X-Calmon-Vault-Locked': json.vault_locked ? '1' : '0',
        'X-Calmon-Kill-Switch': json.kill_switch_active ? '1' : '0',
        'X-Calmon-Pii-Shield': json.pii_shield_enabled ? '1' : '0',
        'X-Calmon-Quarantined-Agents': headerSafeJson(json.quarantined_agents),
        'X-Calmon-Sentinel-Incidents': headerSafeJson(json.incidents),
      })
    );
    assert.equal(sentinel.protected_paths[0], '.env');
    log('PASS 5 leituras 200 idênticas (Express off × Express on × Axum)');

    // Fronteira dos headers: Axum sem estado → 503; inválido → 400.
    const noState = await fetchJson(axumBase, '/api/v1/security/cyber-shield-status', {
      headers: hOn,
    });
    expectStatus(noState, 503, 'Axum sem header de estado');
    assert.equal(noState.json.code, 'service_unavailable');
    const invalidState = await fetchJson(axumBase, '/api/v1/security/cyber-shield-status', {
      headers: {
        ...hOn,
        'X-Calmon-Network-Isolated': '2',
        'X-Calmon-Kill-Switch': '0',
        'X-Calmon-Pending-Approvals': '0',
      },
    });
    expectStatus(invalidState, 400, 'Axum com header inválido');
    assert.equal(invalidState.json.code, 'invalid_network_isolated_header');
    log('PASS fronteira de headers no Axum (503 ausente, 400 inválido)');

    // ---------------- sequência autenticada das 3 escritas ----------------
    const writeSequence = async (call, label) => {
      const responses = [];
      const push = (response, status, step) => {
        expectStatus(response, status, `${label} ${step}`);
        responses.push(response);
        return response;
      };

      let response = push(
        await call('/api/v1/security/network-isolation', {
          method: 'POST',
          body: { isolated: true },
        }),
        200,
        'network true'
      );
      assert.deepEqual(response.json, { isolated: true });

      response = push(
        await call('/api/v1/security/network-isolation', {
          method: 'POST',
          body: { isolated: 0 },
        }),
        200,
        'network 0'
      );
      assert.deepEqual(response.json, { isolated: false });

      response = push(
        await call('/api/v1/security/permissions-matrix/coding_agent', {
          method: 'PUT',
          body: {
            mode: 'blocked',
            folder_scope: '  workspace/contrato  ',
            capabilities: { read: false, network: true, bogus: true },
          },
        }),
        200,
        'matrix update'
      );
      assert.equal(response.json.mode, 'blocked');
      assert.equal(response.json.folder_scope, 'workspace/contrato');
      assert.equal(response.json.capabilities.bogus, undefined);

      push(
        await call('/api/v1/security/permissions-matrix/fantasma', {
          method: 'PUT',
          body: {},
        }),
        404,
        'matrix 404'
      );

      push(
        await call('/api/v1/security/apply-policy', {
          method: 'POST',
          body: {},
        }),
        400,
        'apply sem template'
      );

      push(
        await call('/api/v1/security/apply-policy', {
          method: 'POST',
          body: { template_id: 'strict-csp', project_id: 'contrato' },
        }),
        200,
        'apply strict-csp'
      );

      push(
        await call('/api/v1/security/apply-policy', {
          method: 'POST',
          body: { template_id: 'secret-guard' },
        }),
        200,
        'apply secret-guard'
      );

      return responses;
    };

    const offCall = (route, options) =>
      fetchJson(expressOffBase, route, { ...options, headers: hOff });
    const onCall = (route, options) =>
      fetchJson(expressOnBase, route, { ...options, headers: hOn });
    const offSequence = await writeSequence(offCall, 'Express sem proxy');
    const onSequence = await writeSequence(onCall, 'Express com proxy');
    assert.equal(onSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      same(onSequence[index].json, offSequence[index].json, `sequência ON#${index}`);
      assert.equal(onSequence[index].status, offSequence[index].status, `status ON#${index}`);
    }
    log('PASS sequência de escritas (200/200/200/404/400/200/200) idêntica off × on');

    // Axum direto no mesmo banco do proxy: os headers de estado são lidos do
    // snapshot atual (o que o proxy enviaria naquele instante).
    const axumHeadersFor = (kind) => {
      if (kind === 'matrix') {
        const raw = readSnapshot(onDbFile, 'permissions_matrix');
        return raw
          ? { 'X-Calmon-Permissions-Matrix': headerSafeJson(JSON.parse(raw)) }
          : {};
      }
      const raw = readSnapshot(onDbFile, 'security_flags');
      return raw ? { 'X-Calmon-Security-Flags': headerSafeJson(JSON.parse(raw)) } : {};
    };
    const axumCall = (route, options) =>
      fetchJson(axumBase, route, {
        ...options,
        headers: {
          ...hOn,
          ...axumHeadersFor(route.includes('/permissions-matrix/') ? 'matrix' : 'flags'),
        },
      });
    const axumSequence = await writeSequence(axumCall, 'Axum direto');
    for (let index = 0; index < offSequence.length; index += 1) {
      same(axumSequence[index].json, offSequence[index].json, `sequência Axum#${index}`);
      assert.equal(axumSequence[index].status, offSequence[index].status, `status Axum#${index}`);
    }
    log('PASS sequência de escritas idêntica no Axum direto (headers do snapshot)');

    // ---------------- 3 rotas adiadas: Express mantém o contrato; Axum 404 ----------------
    const DEFERRED_CASES = [
      { method: 'POST', route: '/api/v1/security/scan-cves/contrato', expected: 200 },
      { method: 'POST', route: '/api/v1/security/sentinel/scan', body: {}, expected: 400 },
      {
        method: 'POST',
        route: '/api/v1/security/sentinel/incidents/inc_inexistente/playbook',
        body: {},
        expected: 404,
      },
    ];
    for (const { method, route, body, expected } of DEFERRED_CASES) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body });
      expectStatus(off, expected, `Express sem proxy ${method} ${route}`);
      expectStatus(on, expected, `Express com proxy ${method} ${route}`);
      same(on.json, off.json, `adiada ${method} ${route} (off × on)`);
      const axum = await fetchJson(axumBase, route, { method, headers: hOn, body });
      expectStatus(axum, 404, `Axum não deveria expor ${method} ${route}`);
      assert.equal(axum.json.code, 'not_found', `envelope do Axum em ${method} ${route}`);
    }
    log('PASS 3 rotas adiadas (Express autenticado mantém o contrato; Axum 404)');

    // ---------------- sentinel/vault migrada sob flag: 400 determinístico ----------------
    {
      const body = { action: 'acao_inexistente' };
      const off = await fetchJson(expressOffBase, '/api/v1/security/sentinel/vault', {
        method: 'POST',
        headers: hOff,
        body,
      });
      const on = await fetchJson(expressOnBase, '/api/v1/security/sentinel/vault', {
        method: 'POST',
        headers: hOn,
        body,
      });
      const axum = await fetchJson(axumBase, '/api/v1/security/sentinel/vault', {
        method: 'POST',
        headers: hOn,
        body,
      });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 400, `400 ação inválida do vault (${label})`);
      }
      same(on.json, off.json, 'vault 400 on×off');
      same(axum.json, off.json, 'vault 400 Axum×Express');
      log('PASS POST /security/sentinel/vault → 400 idêntico nos 3 backends (migrada sob flag)');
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
    console.error(`[contract:axum:security] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
