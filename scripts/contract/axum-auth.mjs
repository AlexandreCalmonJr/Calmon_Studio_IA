#!/usr/bin/env node
/**
 * Contrato único do domínio `auth` (24 rotas declaradas, Lote W da Fase 4).
 *
 * Migradas sem escritor (9):
 *   GET  /api/v1/auth/mode             (pública; loopback via header do proxy)
 *   GET  /api/v1/auth/me               (lê a sessão do SQLite)
 *   GET  /api/v1/auth/profiles         (pública; users/profiles via headers)
 *   GET  /api/v1/auth/users            (requireAuth + admin; users via header)
 *   GET  /api/v1/user/profile          (requireAuth; perfil via header)
 *   GET  /api/v1/learning/progress     (requireAuth; progresso via header)
 *   GET  /api/v1/auth/local-security   (pública + loopback; snapshot SQLite)
 *   POST /api/v1/auth/firebase-session (501 estático, sem estado)
 *   POST /api/v1/mobile/pair           (requireAuth; token efêmero, sem banco)
 * Migradas sob `CALMON_RUST_WRITES=auth` (o contrato mantém a flag desligada no
 * Axum para não mutar o SQLite compartilhado; o comportamento autenticado é
 * coberto pelos testes Rust):
 *   POST /auth/password-login · POST /auth/login · POST /auth/bootstrap/exchange
 *   POST /auth/local · POST /auth/register-personal · POST /auth/logout ·
 *   POST /auth/change-password · POST /auth/users ·
 *   PUT /auth/users/:username/password · PATCH /auth/users/:username/status ·
 *   GET /auth/local-security/challenge · POST /auth/local-security/setup ·
 *   POST /auth/local-security/unlock · POST /user/profile ·
 *   POST /learning/progress
 *
 * Para cada migrada compara Express sem proxy × Express com proxy × Axum
 * direto (200, 401, 403 de papel e 400/503 de header). Nas sob flag (sem a flag
 * no Axum) prova que o proxy não as intercepta (Express on/off idênticos) e que
 * o Axum não as expõe (404/405), mantendo o Axum fora de qualquer caminho de
 * credencial.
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
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const DEV_PASSWORD = 'Contract@Dev#2026';
const NEW_USER = {
  username: 'contract_auth_user',
  display_name: 'Usuário de Contrato',
  password: 'Contract@User#2026',
  role: 'developer',
};

const MODE = '/api/v1/auth/mode';
const ME = '/api/v1/auth/me';
const PROFILES = '/api/v1/auth/profiles';
const USERS = '/api/v1/auth/users';
const USER_PROFILE = '/api/v1/user/profile';
const LEARNING = '/api/v1/learning/progress';

const children = [];

const log = (message) => console.log(`[contract:axum:auth] ${message}`);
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

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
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
    DEV_PASSWORD,
    // Determinismo independente do ambiente do desenvolvedor.
    calmon_ADMIN_TOKEN: '',
    calmon_BOOTSTRAP_TOKEN: '',
    ...extra,
  };
}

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

/** Login por senha (rota sob flag no Axum, usada só para obter sessões de teste). */
async function passwordLogin(baseUrl, username, password) {
  const response = await fetchJson(baseUrl, '/api/v1/auth/password-login', {
    method: 'POST',
    body: { username, password },
  });
  expectStatus(response, 200, `password-login ${username}`);
  assert.ok(typeof response.json.session_token === 'string' && response.json.session_token);
  return response.json.session_token;
}

function normalizeUpdatedAt(value) {
  if (value && typeof value === 'object' && 'updated_at' in value) {
    return { ...value, updated_at: '<ts>' };
  }
  return value;
}

function normalizeUsers(value) {
  if (!value || !Array.isArray(value.users)) return value;
  return {
    ...value,
    users: value.users.map((user) => ({ ...user, created_at: '<ts>' })),
  };
}

function normalizeChallenge(value) {
  if (value && typeof value === 'object' && 'challenge' in value) {
    return { ...value, challenge: '<challenge>' };
  }
  return value;
}

/** `POST /mobile/pair`: token e origem variam por processo/porta. */
function normalizePair(value) {
  if (!value || typeof value !== 'object') return value;
  let payload = value.pairing_payload;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      // mantém a string original
    }
  }
  return {
    ...value,
    device_token: '<token>',
    server_url: '<url>',
    pairing_payload:
      payload && typeof payload === 'object'
        ? { ...payload, url: '<url>', token: '<token>' }
        : payload,
  };
}

/** Estado em memória do Node lido do SQLite da instância de referência. */
function readAuthState(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'brain.db'), { readOnly: true });
  try {
    const users = db
      .prepare('SELECT username, display_name, role, is_active, created_at FROM auth_users')
      .all()
      .map((row) => ({ ...row, is_active: Boolean(row.is_active) }));
    const snapshot = db
      .prepare("SELECT payload_json FROM app_state_snapshots WHERE namespace = 'user_profiles'")
      .get();
    const profiles = snapshot ? JSON.parse(snapshot.payload_json) : [];
    return { users, profiles };
  } finally {
    db.close();
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-auth-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-auth-on-'));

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

    // Axum depois do Express com proxy: lê o mesmo SQLite (já criado) e valida
    // as mesmas sessões gravadas pelo Node.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const adminOff = await localSession(expressOffBase);
    const adminOn = await localSession(expressOnBase);
    const hAdminOff = { 'X-calmon-Session': adminOff.token };
    const hAdminOn = { 'X-calmon-Session': adminOn.token };

    const devOffToken = await passwordLogin(expressOffBase, 'dev', DEV_PASSWORD);
    const devOnToken = await passwordLogin(expressOnBase, 'dev', DEV_PASSWORD);
    const hDevOff = { 'X-calmon-Session': devOffToken };
    const hDevOn = { 'X-calmon-Session': devOnToken };

    // --- GET /auth/mode (pública) ---
    for (const forwarded of [undefined, '203.0.113.10']) {
      const headers = forwarded ? { 'x-forwarded-for': forwarded } : {};
      const off = await fetchJson(expressOffBase, MODE, { headers });
      const on = await fetchJson(expressOnBase, MODE, { headers });
      const axum = await fetchJson(axumBase, MODE, { headers });
      expectStatus(off, 200, `Express sem proxy ${MODE}`);
      expectStatus(on, 200, `Express com proxy ${MODE}`);
      expectStatus(axum, 200, `Axum ${MODE}`);
      assert.deepEqual(on.json, off.json, `mode divergente (proxy × Express) xff=${forwarded}`);
      assert.deepEqual(axum.json, off.json, `mode divergente (Axum × Express) xff=${forwarded}`);
      assert.equal(off.json.mode, 'local');
      assert.equal(off.json.local_login_available, !forwarded);
    }
    log(`PASS ${MODE} 200 → {mode:local, local_login_available} (loopback e XFF) × 3 backends`);

    // --- GET /auth/me (sessão) ---
    const meOff = await fetchJson(expressOffBase, ME, { headers: hAdminOff });
    const meOn = await fetchJson(expressOnBase, ME, { headers: hAdminOn });
    const meAxum = await fetchJson(axumBase, ME, { headers: hAdminOn });
    for (const [label, response] of [
      ['Express sem proxy', meOff],
      ['Express com proxy', meOn],
      ['Axum', meAxum],
    ]) {
      expectStatus(response, 200, `${label} ${ME}`);
    }
    assert.deepEqual(meOn.json, meOff.json, `me divergente (proxy × Express)`);
    assert.deepEqual(meAxum.json, meOff.json, `me divergente (Axum × Express)`);
    assert.equal(meOff.json.username, 'admin');
    assert.deepEqual(meOff.json.permissions, ['*']);
    log(`PASS ${ME} 200 → ${JSON.stringify(meOff.json)}`);

    const meDevOff = await fetchJson(expressOffBase, ME, { headers: hDevOff });
    const meDevOn = await fetchJson(expressOnBase, ME, { headers: hDevOn });
    const meDevAxum = await fetchJson(axumBase, ME, { headers: hDevOn });
    for (const [label, response] of [
      ['Express sem proxy', meDevOff],
      ['Express com proxy', meDevOn],
      ['Axum', meDevAxum],
    ]) {
      expectStatus(response, 200, `${label} ${ME} (developer)`);
    }
    assert.deepEqual(meDevOn.json, meDevOff.json, 'me developer divergente (proxy × Express)');
    assert.deepEqual(meDevAxum.json, meDevOff.json, 'me developer divergente (Axum × Express)');
    assert.equal(meDevOff.json.role, 'developer');
    assert.ok(meDevOff.json.permissions.includes('profile:write'));
    log(`PASS ${ME} 200 (developer) → ${meDevOff.json.permissions.length} permissões × 3 backends`);

    for (const headers of [{}, { 'X-calmon-Session': 'token-que-nao-existe' }]) {
      const off = await fetchJson(expressOffBase, ME, { headers });
      const on = await fetchJson(expressOnBase, ME, { headers });
      const axum = await fetchJson(axumBase, ME, { headers });
      expectStatus(off, 401, `Express sem proxy ${ME}`);
      assert.deepEqual(on.json, off.json, `me 401 divergente (proxy × Express)`);
      assert.deepEqual(axum.json, off.json, `me 401 divergente (Axum × Express)`);
    }
    log(`PASS ${ME} 401 → {"detail":"Não autenticado.","code":"unauthorized"} × 3 backends`);

    // Semeia os snapshots de users/perfis no SQLite da referência (o persist
    // do Express é o que grava `user_profiles`).
    const lpSeedOff = await fetchJson(expressOffBase, LEARNING, {
      method: 'POST',
      headers: hAdminOff,
      body: { completed_modules: ['mod-contract'] },
    });
    const lpSeedOn = await fetchJson(expressOnBase, LEARNING, {
      method: 'POST',
      headers: hAdminOn,
      body: { completed_modules: ['mod-contract'] },
    });
    expectStatus(lpSeedOff, 200, 'POST learning/progress (Express)');
    expectStatus(lpSeedOn, 200, 'POST learning/progress (proxy)');

    // --- GET /auth/profiles (pública) ---
    const profilesOff = await fetchJson(expressOffBase, PROFILES);
    const profilesOn = await fetchJson(expressOnBase, PROFILES);
    const authState = readAuthState(dataDirOff);
    const profilesProjection = authState.profiles.map(([username, profile]) => [
      username,
      {
        displayName: profile?.displayName,
        assistantName: profile?.assistantName,
        experienceMode: profile?.experienceMode,
        avatarIcon: profile?.avatarIcon,
      },
    ]);
    const profilesAxum = await fetchJson(axumBase, PROFILES, {
      headers: {
        'X-Calmon-Auth-Users': headerSafeJson(authState.users),
        'X-Calmon-Auth-Profiles': headerSafeJson(profilesProjection),
      },
    });
    expectStatus(profilesOff, 200, `Express sem proxy ${PROFILES}`);
    expectStatus(profilesOn, 200, `Express com proxy ${PROFILES}`);
    expectStatus(profilesAxum, 200, `Axum ${PROFILES}`);
    assert.deepEqual(profilesOn.json, profilesOff.json, `profiles divergente (proxy × Express)`);
    assert.deepEqual(profilesAxum.json, profilesOff.json, `profiles divergente (Axum × Express)`);
    assert.equal(profilesOff.json.profiles.length, 2);
    log(`PASS ${PROFILES} 200 → ${profilesOff.json.profiles.length} perfis × 3 backends`);

    // --- GET /auth/users (requireAuth + admin) ---
    const usersOff = await fetchJson(expressOffBase, USERS, { headers: hAdminOff });
    const usersOn = await fetchJson(expressOnBase, USERS, { headers: hAdminOn });
    const usersAxum = await fetchJson(axumBase, USERS, {
      headers: { ...hAdminOn, 'X-Calmon-Auth-Users': headerSafeJson(usersOff.json.users) },
    });
    for (const [label, response] of [
      ['Express sem proxy', usersOff],
      ['Express com proxy', usersOn],
      ['Axum', usersAxum],
    ]) {
      expectStatus(response, 200, `${label} ${USERS}`);
    }
    assert.deepEqual(normalizeUsers(usersOn.json), normalizeUsers(usersOff.json), 'users divergente (proxy × Express)');
    assert.deepEqual(normalizeUsers(usersAxum.json), normalizeUsers(usersOff.json), 'users divergente (Axum × Express)');
    log(`PASS ${USERS} 200 → ${usersOff.json.users.length} contas (admin) × 3 backends`);

    const forbiddenOff = await fetchJson(expressOffBase, USERS, { headers: hDevOff });
    const forbiddenOn = await fetchJson(expressOnBase, USERS, { headers: hDevOn });
    const forbiddenAxum = await fetchJson(axumBase, USERS, { headers: hDevOn });
    for (const [label, response] of [
      ['Express sem proxy', forbiddenOff],
      ['Express com proxy', forbiddenOn],
      ['Axum', forbiddenAxum],
    ]) {
      expectStatus(response, 403, `${label} ${USERS} (developer)`);
    }
    assert.deepEqual(forbiddenOn.json, forbiddenOff.json, 'users 403 divergente (proxy × Express)');
    assert.deepEqual(forbiddenAxum.json, forbiddenOff.json, 'users 403 divergente (Axum × Express)');
    log(`PASS ${USERS} 403 → ${JSON.stringify(forbiddenOff.json)} × 3 backends`);

    const users401Off = await fetchJson(expressOffBase, USERS);
    const users401On = await fetchJson(expressOnBase, USERS);
    const users401Axum = await fetchJson(axumBase, USERS);
    expectStatus(users401Off, 401, `Express sem proxy ${USERS}`);
    assert.deepEqual(users401On.json, users401Off.json, 'users 401 divergente (proxy × Express)');
    assert.deepEqual(users401Axum.json, users401Off.json, 'users 401 divergente (Axum × Express)');
    log(`PASS ${USERS} 401 × 3 backends`);

    // --- GET /user/profile ---
    const profileOff = await fetchJson(expressOffBase, USER_PROFILE, { headers: hAdminOff });
    const profileOn = await fetchJson(expressOnBase, USER_PROFILE, { headers: hAdminOn });
    const profileAxum = await fetchJson(axumBase, USER_PROFILE, {
      headers: { ...hAdminOn, 'X-Calmon-User-Profile': headerSafeJson(profileOff.json) },
    });
    for (const [label, response] of [
      ['Express sem proxy', profileOff],
      ['Express com proxy', profileOn],
      ['Axum', profileAxum],
    ]) {
      expectStatus(response, 200, `${label} ${USER_PROFILE}`);
    }
    assert.deepEqual(profileOn.json, profileOff.json, 'profile divergente (proxy × Express)');
    assert.deepEqual(profileAxum.json, profileOff.json, 'profile divergente (Axum × Express)');
    log(`PASS ${USER_PROFILE} 200 → ${profileOff.json.displayName} × 3 backends`);

    // --- GET /learning/progress ---
    const learningOff = await fetchJson(expressOffBase, LEARNING, { headers: hAdminOff });
    const learningOn = await fetchJson(expressOnBase, LEARNING, { headers: hAdminOn });
    const learningAxum = await fetchJson(axumBase, LEARNING, {
      headers: { ...hAdminOn, 'X-Calmon-Learning-Progress': headerSafeJson(learningOff.json) },
    });
    for (const [label, response] of [
      ['Express sem proxy', learningOff],
      ['Express com proxy', learningOn],
      ['Axum', learningAxum],
    ]) {
      expectStatus(response, 200, `${label} ${LEARNING}`);
    }
    assert.deepEqual(normalizeUpdatedAt(learningOn.json), normalizeUpdatedAt(learningOff.json), 'learning divergente (proxy × Express)');
    assert.deepEqual(normalizeUpdatedAt(learningAxum.json), normalizeUpdatedAt(learningOff.json), 'learning divergente (Axum × Express)');
    assert.deepEqual(learningOff.json.completed_modules, ['mod-contract']);
    log(`PASS ${LEARNING} 200 → ${JSON.stringify(normalizeUpdatedAt(learningOff.json))} × 3 backends`);

    // --- Conta nova: perfil/progresso no fallback default ---
    for (const [base, headers] of [
      [expressOffBase, hAdminOff],
      [expressOnBase, hAdminOn],
    ]) {
      const created = await fetchJson(base, USERS, {
        method: 'POST',
        headers,
        body: {
          username: NEW_USER.username,
          display_name: NEW_USER.display_name,
          password: NEW_USER.password,
          role: NEW_USER.role,
        },
      });
      expectStatus(created, 201, `POST ${USERS} (${base})`);
    }
    const newOffToken = await passwordLogin(expressOffBase, NEW_USER.username, NEW_USER.password);
    const newOnToken = await passwordLogin(expressOnBase, NEW_USER.username, NEW_USER.password);
    const hNewOff = { 'X-calmon-Session': newOffToken };
    const hNewOn = { 'X-calmon-Session': newOnToken };

    const defaultProfileOff = await fetchJson(expressOffBase, USER_PROFILE, { headers: hNewOff });
    const defaultProfileOn = await fetchJson(expressOnBase, USER_PROFILE, { headers: hNewOn });
    const defaultProfileAxum = await fetchJson(axumBase, USER_PROFILE, {
      headers: { ...hNewOn, 'X-Calmon-User-Profile': 'null' },
    });
    expectStatus(defaultProfileOff, 200, `Express ${USER_PROFILE} default`);
    assert.deepEqual(defaultProfileOn.json, defaultProfileOff.json, 'default profile divergente (proxy)');
    assert.deepEqual(defaultProfileAxum.json, defaultProfileOff.json, 'default profile divergente (Axum)');
    assert.equal(defaultProfileOff.json.developerRole, 'Uso Pessoal & Estudos');
    assert.equal(defaultProfileOff.json.experienceMode, 'simple');
    log(`PASS ${USER_PROFILE} 200 default → ${JSON.stringify(defaultProfileOff.json)}`);

    const defaultLearningOff = await fetchJson(expressOffBase, LEARNING, { headers: hNewOff });
    const defaultLearningOn = await fetchJson(expressOnBase, LEARNING, { headers: hNewOn });
    const defaultLearningAxum = await fetchJson(axumBase, LEARNING, {
      headers: { ...hNewOn, 'X-Calmon-Learning-Progress': 'null' },
    });
    expectStatus(defaultLearningOff, 200, `Express ${LEARNING} default`);
    assert.deepEqual(normalizeUpdatedAt(defaultLearningOn.json), normalizeUpdatedAt(defaultLearningOff.json), 'default learning divergente (proxy)');
    assert.deepEqual(normalizeUpdatedAt(defaultLearningAxum.json), normalizeUpdatedAt(defaultLearningOff.json), 'default learning divergente (Axum)');
    assert.deepEqual(defaultLearningOff.json.completed_modules, []);
    log(`PASS ${LEARNING} 200 default → completed_modules=[]`);

    // --- Axum valida headers de estado ---
    const invalidHeader = await fetchJson(axumBase, USERS, {
      headers: { ...hAdminOn, 'X-Calmon-Auth-Users': '{nao-e-json' },
    });
    expectStatus(invalidHeader, 400, 'Axum header inválido');
    assert.equal(invalidHeader.json.code, 'invalid_auth_users_header');

    const missingState = await fetchJson(axumBase, USERS, { headers: hAdminOn });
    expectStatus(missingState, 503, 'Axum header ausente');
    assert.equal(missingState.json.code, 'service_unavailable');
    log('PASS headers internos: inválido → 400 · ausente → 503 (Axum)');

    // --- Rotas migradas sem escritor (não passam pelo lease) ---
    {
      // POST /auth/firebase-session: 501 estático, idêntico ao Express. O proxy
      // trata 501 como indisponível e cai no Express (mesmo corpo); a prova
      // útil é Express × Axum direto.
      const off = await fetchJson(expressOffBase, '/api/v1/auth/firebase-session', {
        method: 'POST',
      });
      const axum = await fetchJson(axumBase, '/api/v1/auth/firebase-session', {
        method: 'POST',
      });
      expectStatus(off, 501, 'Express sem proxy POST /auth/firebase-session');
      expectStatus(axum, 501, 'Axum POST /auth/firebase-session');
      assert.deepEqual(axum.json, off.json, 'firebase-session divergente (Axum × Express)');
      log('PASS POST /auth/firebase-session 501 estático × 2 backends');
    }

    {
      // GET /auth/local-security: pública em loopback; sem estado configurado
      // os três backends devolvem o default.
      const off = await fetchJson(expressOffBase, '/api/v1/auth/local-security');
      const on = await fetchJson(expressOnBase, '/api/v1/auth/local-security');
      const axum = await fetchJson(axumBase, '/api/v1/auth/local-security');
      expectStatus(off, 200, 'Express sem proxy GET /auth/local-security');
      expectStatus(on, 200, 'Express com proxy GET /auth/local-security');
      expectStatus(axum, 200, 'Axum GET /auth/local-security');
      assert.deepEqual(on.json, off.json, 'local-security divergente (proxy × Express)');
      assert.deepEqual(axum.json, off.json, 'local-security divergente (Axum × Express)');
      assert.equal(off.json.enabled, false);
      assert.equal(off.json.method, 'none');
      log(`PASS GET /auth/local-security 200 → ${JSON.stringify(off.json)} × 3 backends`);
    }

    {
      // POST /mobile/pair: exige sessão; token, URL e payload são voláteis.
      const off = await fetchJson(expressOffBase, '/api/v1/mobile/pair', {
        method: 'POST',
        headers: hAdminOff,
      });
      const on = await fetchJson(expressOnBase, '/api/v1/mobile/pair', {
        method: 'POST',
        headers: hAdminOn,
      });
      const axum = await fetchJson(axumBase, '/api/v1/mobile/pair', {
        method: 'POST',
        headers: hAdminOn,
      });
      expectStatus(off, 200, 'Express sem proxy POST /mobile/pair');
      expectStatus(on, 200, 'Express com proxy POST /mobile/pair');
      expectStatus(axum, 200, 'Axum POST /mobile/pair');
      assert.deepEqual(normalizePair(on.json), normalizePair(off.json), 'mobile/pair divergente (proxy × Express)');
      assert.deepEqual(normalizePair(axum.json), normalizePair(off.json), 'mobile/pair divergente (Axum × Express)');
      log(`PASS POST /mobile/pair 200 → ${JSON.stringify(normalizePair(off.json))} × 3 backends`);
    }

    // --- Rotas sob flag: fronteira 401/erro no Express e 404/405 no Axum ---
    // (a flag CALMON_RUST_WRITES=auth fica desligada no Axum; register-personal
    // e as escritas são cobertas pelos testes Rust e pelo contrato do proxy.)
    const deferred = [
      { label: 'POST /auth/password-login', method: 'POST', route: '/api/v1/auth/password-login', body: {} },
      { label: 'POST /auth/login', method: 'POST', route: '/api/v1/auth/login', body: {} },
      { label: 'POST /auth/bootstrap/exchange', method: 'POST', route: '/api/v1/auth/bootstrap/exchange', body: {} },
      { label: 'POST /auth/local', method: 'POST', route: '/api/v1/auth/local', normalize: (json) => ({ ...json, session_token: '<token>' }) },
      { label: 'POST /auth/register-personal', method: 'POST', route: '/api/v1/auth/register-personal', body: {} },
      { label: 'POST /auth/logout', method: 'POST', route: '/api/v1/auth/logout' },
      { label: 'POST /auth/change-password', method: 'POST', route: '/api/v1/auth/change-password', body: {} },
      { label: 'POST /auth/users (criar conta)', method: 'POST', route: USERS, body: {}, axumStatus: 405 },
      { label: 'PUT /auth/users/:username/password', method: 'PUT', route: '/api/v1/auth/users/x/password', body: {} },
      { label: 'PATCH /auth/users/:username/status', method: 'PATCH', route: '/api/v1/auth/users/x/status', body: {} },
      { label: 'GET /auth/local-security/challenge', method: 'GET', route: '/api/v1/auth/local-security/challenge', normalize: normalizeChallenge },
      { label: 'POST /auth/local-security/setup', method: 'POST', route: '/api/v1/auth/local-security/setup', body: {} },
      { label: 'POST /auth/local-security/unlock', method: 'POST', route: '/api/v1/auth/local-security/unlock', body: {} },
      { label: 'POST /user/profile', method: 'POST', route: USER_PROFILE, body: {}, axumStatus: 405 },
      { label: 'POST /learning/progress', method: 'POST', route: LEARNING, body: {}, axumStatus: 405 },
    ];

    for (const entry of deferred) {
      const normalize = entry.normalize ?? ((json) => json);
      const off = await fetchJson(expressOffBase, entry.route, { method: entry.method, body: entry.body });
      const on = await fetchJson(expressOnBase, entry.route, { method: entry.method, body: entry.body });
      assert.equal(
        on.status,
        off.status,
        `${entry.label}: proxy alterou o status (${off.status} → ${on.status})`
      );
      assert.deepEqual(
        normalize(on.json),
        normalize(off.json),
        `${entry.label}: corpo divergente (proxy × Express)`
      );

      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        headers: hAdminOn,
        body: entry.body,
      });
      assert.equal(
        axum.status,
        entry.axumStatus ?? 404,
        `${entry.label}: Axum deveria responder ${entry.axumStatus ?? 404}, veio ${axum.status}: ${axum.text}`
      );

      log(`PASS ${entry.label} → Express ${off.status} (proxy on/off idênticos) · Axum ${axum.status} (sob flag)`);
    }

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio auth completo (24 rotas: 9 sem escritor, 15 sob CALMON_RUST_WRITES=auth)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:auth] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
