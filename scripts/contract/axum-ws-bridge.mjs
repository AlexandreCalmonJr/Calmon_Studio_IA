#!/usr/bin/env node
/**
 * Contrato da ponte de eventos Axum → Express (WebSocket).
 *
 * Topologia real (4b): Axum na porta pública, Express interno (loopback), WS no
 * Express. O Axum não mantém clientes WS: `POST /remote/notification` (domínio
 * `remote-control`, sob `CALMON_RUST_WRITES=remote-control`) envia o evento pela
 * ponte interna e o Express executa o mesmo `broadcastRealtimeEvent`.
 *
 * Provas:
 *   1. cliente WS conectado via porta pública (túnel do Axum) recebe
 *      `mobile_notification` com o payload normalizado da rota;
 *   2. 401 sem sessão e 403 de papel (developer) na rota migrada;
 *   3. o endpoint interno responde no Express: 401 sem token/errado, 200 com
 *      token (broadcast e target), 413 acima de 16 KB;
 *   4. na porta pública o mesmo endpoint é 404 local do Axum (nunca proxiado).
 *
 * Sobe 1 Express interno + 1 Axum frontdoor em portas livres e encerra ambos no
 * finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Bridge';
const DEV_PASSWORD = 'Contract@Dev#2026';
const INTERNAL_TOKEN = 'contract-internal-token-7f3a';
const INTERNAL_PATH = '/internal/realtime/broadcast';

const children = [];
const log = (message) => console.log(`[contract:axum:ws-bridge] ${message}`);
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
      if (lines.length > 600) lines.shift();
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
  return { status: response.status, json, text, headers: response.headers };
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

async function developerSession(baseUrl, adminToken) {
  const created = await fetchJson(baseUrl, '/api/v1/auth/users', {
    method: 'POST',
    headers: { 'X-calmon-Session': adminToken },
    body: {
      username: 'bridge-dev',
      display_name: 'bridge-dev',
      password: DEV_PASSWORD,
      role: 'developer',
    },
  });
  assert.equal(created.status, 201, `criação de developer: ${created.text}`);
  const login = await fetchJson(baseUrl, '/api/v1/auth/password-login', {
    method: 'POST',
    body: { username: 'bridge-dev', password: DEV_PASSWORD },
  });
  assert.equal(login.status, 200, `login de developer: ${login.text}`);
  return login.json.session_token;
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

/** Fila de mensagens WS: nada é perdido entre o `open` e o primeiro `await`. */
function wsQueue(ws) {
  const messages = [];
  const waiters = [];
  ws.on('message', (raw) => {
    let parsed;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      return;
    }
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else messages.push(parsed);
  });
  ws.on('close', () => {
    for (const waiter of waiters.splice(0)) waiter(null);
  });
  return {
    next(timeoutMs = 5000) {
      if (messages.length) return Promise.resolve(messages.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.indexOf(deliver);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error('timeout esperando mensagem WS'));
        }, timeoutMs);
        const deliver = (value) => {
          clearTimeout(timer);
          resolve(value);
        };
        waiters.push(deliver);
      });
    },
  };
}

/** Lê mensagens até achar `type` (eventos de log do servidor podem intercalar). */
async function waitForWsEvent(queue, type, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`timeout esperando evento WS ${type}`);
    const message = await queue.next(left);
    if (message === null) throw new Error('WS fechou antes do evento');
    if (message?.type === type) return message;
  }
}

/** Envia uma mensagem pelo WS e espera o próximo evento do tipo. */
async function wsExchange(queue, ws, message, type) {
  ws.send(JSON.stringify(message));
  return waitForWsEvent(queue, type);
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Normalização declarada do Modo Live: ids/tokens opacos e timestamps ISO. */
function normalizeLive(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (/^(live|turn|eph)_[A-Za-z0-9_-]+$/.test(value)) return '<id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalizeLive);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeLive(item)])
    );
  }
  return value;
}

async function connectWs(url, options) {
  const ws = new WebSocket(url, options);
  await Promise.race([
    once(ws, 'open'),
    once(ws, 'error').then(([err]) => Promise.reject(err)),
    delay(8000).then(() => Promise.reject(new Error(`timeout conectando WS em ${url}`))),
  ]);
  return ws;
}

/** Consome mensagens por `timeoutMs` e falha se um evento do tipo proibido chegar. */
async function expectNoWsEvent(queue, type, timeoutMs = 800) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    let message;
    try {
      message = await queue.next(left);
    } catch {
      return;
    }
    if (message === null) return;
    assert.notEqual(
      message.type,
      type,
      `evento ${type} não deveria chegar neste cliente: ${JSON.stringify(message)}`
    );
  }
}

/**
 * Sobe um Express interno + um Axum frontdoor em portas livres.
 * `native` liga `CALMON_RUST_WS=1` nos dois processos (topologia B).
 */
async function startStack(native) {
  const dataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), native ? 'calmon-axum-ws-native-' : 'calmon-axum-ws-bridge-')
  );
  const staticDir = path.join(dataDir, 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  fs.writeFileSync(
    path.join(staticDir, 'index.html'),
    '<!doctype html><html><head><title>bridge</title></head><body><div id="root">bridge-contract</div></body></html>'
  );

  const binary = ensureAxumBinary();
  const [internalPort, publicPort] = await freePorts(2);
  const expressBase = `http://127.0.0.1:${internalPort}`;
  const frontBase = `http://127.0.0.1:${publicPort}`;

  const sharedEnv = {
    ...process.env,
    NODE_ENV: 'production',
    SQLITE_DATA_DIR: dataDir,
    CALMON_SQLITE_PATH: path.join(dataDir, 'brain.db'),
    CALMON_APP_VERSION: '4.1.7-ws-contract',
    CALMON_ENABLE_PYTHON_WORKER: '0',
    CALMON_INTERNAL_EVENT_TOKEN: INTERNAL_TOKEN,
    CALMON_AXUM_PORT: String(publicPort),
    // A topologia vem do cenário, nunca do ambiente externo.
    CALMON_RUST_WS: native ? '1' : '0',
  };

  const expressEntry = spawnTracked(
    'express-interno',
    process.execPath,
    ['--import', 'tsx', 'server.ts'],
    {
      cwd: ROOT,
      env: {
        ...sharedEnv,
        HOST: '127.0.0.1',
        PORT: String(publicPort),
        CALMON_EXPRESS_INTERNAL_PORT: String(internalPort),
        CALMON_AXUM_FRONTDOOR: '1',
        CALMON_USE_AXUM: '0',
        STATIC_DIST_DIR: staticDir,
        ADMIN_PASSWORD,
      },
    }
  );
  await waitForHttp(`${expressBase}/livez`, 90_000, expressEntry);

  const axumEntry = spawnTracked('axum-frontdoor', binary, [], {
    cwd: RUST_ROOT,
    env: {
      ...sharedEnv,
      CALMON_AXUM_FRONTDOOR: '1',
      CALMON_EXPRESS_INTERNAL_URL: expressBase,
      CALMON_FRONTDOOR_DEBUG_HEADERS: '1',
      CALMON_RUST_WRITES: 'remote-control',
    },
  });
  await waitForHttp(`${frontBase}/api/v1/system/update-check`, 30_000, axumEntry);
  await waitForHttp(`${frontBase}/livez`, 30_000, axumEntry);

  return { dataDir, internalPort, publicPort, expressBase, frontBase };
}

/** Sessão admin local (com troca de senha inicial) + token de developer. */
async function prepareSessions(frontBase) {
  const session = await localSession(frontBase);
  await changePassword(frontBase, session.token);
  const auth = { 'X-calmon-Session': session.token };
  const devToken = await developerSession(frontBase, session.token);
  return { session, auth, devToken };
}

/**
 * Topologia A: o Express é dono dos clientes WS (`/ws` tunelado pelo Axum).
 * O Axum entrega eventos de rotas migradas pela ponte interna do Express.
 */
async function runBridgeTopology() {
  log('--- topologia A: clientes WS no Express (ponte Axum → Express) ---');
  let stack;
  try {
    stack = await startStack(false);
    const { frontBase, expressBase, publicPort } = stack;
    const { session, auth, devToken } = await prepareSessions(frontBase);

    // ---------------- 1. WS via porta pública + evento da rota no Axum ----------------
    const ws = await connectWs(`ws://127.0.0.1:${publicPort}/ws`, {
      headers: { cookie: session.cookie },
    });
    const wsEvents = wsQueue(ws);
    const connected = await wsEvents.next();
    assert.equal(connected.type, 'connected', `mensagem inicial: ${JSON.stringify(connected)}`);

    const before = Date.now();
    const notification = await fetchJson(frontBase, '/api/v1/remote/notification', {
      method: 'POST',
      headers: auth,
      body: { title: 'Ponte', body: 'evento de contrato', app_name: 'Contract' },
    });
    expectStatus(notification, 200, 'POST /remote/notification no Axum');
    assert.deepEqual(notification.json, { ok: true });
    assert.equal(
      notification.headers.get('x-calmon-frontdoor'),
      'axum',
      'a rota migrada deveria ser atendida pelo Axum'
    );

    const event = await waitForWsEvent(wsEvents, 'mobile_notification');
    assert.equal(event.payload.title, 'Ponte');
    assert.equal(event.payload.body, 'evento de contrato');
    assert.equal(event.payload.app_name, 'Contract');
    assert.match(String(event.payload.received_at), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.ok(Date.parse(event.payload.received_at) >= before - 1000);
    assert.match(String(event.timestamp), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    log(`PASS WS na porta pública recebeu mobile_notification ${JSON.stringify(event.payload)}`);

    // ---------------- 2. 401 sem sessão e 403 de papel ----------------
    const unauth = await fetchJson(frontBase, '/api/v1/remote/notification', {
      method: 'POST',
      body: { title: 'sem-sessao' },
    });
    expectStatus(unauth, 401, '401 sem sessão');
    assert.equal(unauth.json.code, 'unauthorized');

    const forbidden = await fetchJson(frontBase, '/api/v1/remote/notification', {
      method: 'POST',
      headers: { 'X-calmon-Session': devToken },
      body: { title: 'developer' },
    });
    expectStatus(forbidden, 403, '403 de papel');
    assert.equal(forbidden.json.code, 'forbidden');
    assert.match(String(forbidden.json.detail), /requer perfil: admin/);
    log('PASS 401 sem sessão e 403 de requireRole na rota migrada');

    // ---------------- 3. endpoint interno no Express: token e limite ----------------
    const noToken = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      body: { type: 'bridge_probe', payload: { n: 1 } },
    });
    expectStatus(noToken, 401, 'endpoint interno sem token');

    const wrongToken = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': 'token-errado' },
      body: { type: 'bridge_probe', payload: { n: 1 } },
    });
    expectStatus(wrongToken, 401, 'endpoint interno com token errado');

    const probe = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_probe', payload: { source: 'contract' } },
    });
    expectStatus(probe, 200, 'endpoint interno com token');
    assert.deepEqual(probe.json, { ok: true });
    const probeEvent = await waitForWsEvent(wsEvents, 'bridge_probe');
    assert.deepEqual(probeEvent.payload, { source: 'contract' });

    const targeted = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_targeted', payload: { only: 'admin' }, target: { username: 'admin' } },
    });
    expectStatus(targeted, 200, 'endpoint interno com target');
    const targetedEvent = await waitForWsEvent(wsEvents, 'bridge_targeted');
    assert.deepEqual(targetedEvent.payload, { only: 'admin' });

    const oversized = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_probe', payload: { blob: 'x'.repeat(20 * 1024) } },
    });
    expectStatus(oversized, 413, 'endpoint interno acima de 16 KB');
    log('PASS endpoint interno: 401 sem/errado token, 200 broadcast/target, 413 acima de 16 KB');

    // ---------------- 4. porta pública bloqueia o caminho interno ----------------
    const blocked = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_probe', payload: { via: 'public' } },
    });
    expectStatus(blocked, 404, 'endpoint interno na porta pública');
    assert.equal(
      blocked.headers.get('x-calmon-frontdoor'),
      'axum',
      'o caminho interno deveria ser 404 local do Axum, nunca proxiado'
    );
    log('PASS porta pública: POST /internal/realtime/broadcast → 404 local do Axum');

    ws.close();
    log('PASS contrato da ponte de eventos Axum → Express completo');
  } finally {
    await stopAll();
    if (stack) fs.rmSync(stack.dataDir, { recursive: true, force: true });
  }
}

/**
 * Topologia B: o Axum é dono dos clientes WS (`CALMON_RUST_WS=1`).
 * - eventos de rotas Rust (`mobile_notification`) vão direto ao hub;
 * - eventos produzidos no Express (sync, assistants, sentinel, IDE do Node…)
 *   são reencaminhados pelo `broadcastRealtimeEvent` ao endpoint interno do
 *   Axum, que os entrega aos clientes;
 * - o caminho interno do Express continua válido e o do Axum passa a existir
 *   na porta pública (loopback + token), em vez do 404 da topologia A.
 */
async function runNativeTopology() {
  log('--- topologia B: WebSocket nativo no Axum (CALMON_RUST_WS=1) ---');
  let stack;
  try {
    stack = await startStack(true);
    const { frontBase, expressBase, internalPort, publicPort } = stack;
    const { session, auth } = await prepareSessions(frontBase);

    // Cliente no Axum (porta pública) e um cliente direto no Express interno,
    // para provar que cada evento chega ao processo dono uma única vez.
    const ws = await connectWs(`ws://127.0.0.1:${publicPort}/ws`, {
      headers: { cookie: session.cookie },
    });
    const wsEvents = wsQueue(ws);
    const connected = await wsEvents.next();
    assert.equal(connected.type, 'connected', `mensagem inicial: ${JSON.stringify(connected)}`);

    const expressWs = await connectWs(`ws://127.0.0.1:${internalPort}/ws`, {
      headers: { cookie: session.cookie },
    });
    const expressEvents = wsQueue(expressWs);
    assert.equal((await expressEvents.next()).type, 'connected');

    // ---------------- 1. mobile_notification no hub nativo ----------------
    const before = Date.now();
    const notification = await fetchJson(frontBase, '/api/v1/remote/notification', {
      method: 'POST',
      headers: auth,
      body: { title: 'Ponte nativa', body: 'evento do hub', app_name: 'Contract' },
    });
    expectStatus(notification, 200, 'POST /remote/notification nativo');
    assert.deepEqual(notification.json, { ok: true });
    assert.equal(notification.headers.get('x-calmon-frontdoor'), 'axum');
    const event = await waitForWsEvent(wsEvents, 'mobile_notification');
    assert.equal(event.payload.title, 'Ponte nativa');
    assert.equal(event.payload.body, 'evento do hub');
    assert.equal(event.payload.app_name, 'Contract');
    assert.match(String(event.payload.received_at), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.ok(Date.parse(event.payload.received_at) >= before - 1000);
    assert.match(String(event.timestamp), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    // Se o Rust usasse a ponte para o Express, o cliente direto receberia.
    await expectNoWsEvent(expressEvents, 'mobile_notification');
    log('PASS mobile_notification entregue pelo hub nativo (sem ponte ao Express)');

    // ---------------- 2. Express → Axum pelo endpoint interno do Express ----------------
    const probe = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_probe', payload: { source: 'express' } },
    });
    expectStatus(probe, 200, 'endpoint interno do Express com token');
    const probeEvent = await waitForWsEvent(wsEvents, 'bridge_probe');
    assert.deepEqual(probeEvent.payload, { source: 'express' });
    // O cliente direto do Express também recebe (entrega local preservada).
    await waitForWsEvent(expressEvents, 'bridge_probe');

    const targeted = await fetchJson(expressBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_targeted', payload: { only: 'admin' }, target: { username: 'admin' } },
    });
    expectStatus(targeted, 200, 'endpoint interno do Express com target');
    const targetedEvent = await waitForWsEvent(wsEvents, 'bridge_targeted');
    assert.deepEqual(targetedEvent.payload, { only: 'admin' });
    log('PASS Express → Axum: broadcast e alvo reencaminhados ao hub');

    // ---------------- 3. produtor real do Express (sync) chega no Axum ----------------
    const sync = await fetchJson(frontBase, '/api/v1/sync/delta', {
      method: 'POST',
      headers: auth,
      body: {},
    });
    expectStatus(sync, 200, 'POST /sync/delta');
    assert.equal(sync.json.ok, true);
    const syncEvent = await waitForWsEvent(wsEvents, 'sync_delta_applied');
    assert.equal(syncEvent.payload.merged_sessions, 0);
    assert.match(String(syncEvent.payload.cursor), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    log('PASS produtor do Express (sync_delta_applied) entregue no WS do Axum');

    // ---------------- 3b. Modo Live no WS nativo: Node × Axum ----------------
    {
      const [nodeStarted, rustStarted] = await Promise.all([
        wsExchange(expressEvents, expressWs, { type: 'live.start', payload: {} }, 'live.started'),
        wsExchange(wsEvents, ws, { type: 'live.start', payload: {} }, 'live.started'),
      ]);
      assert.deepEqual(
        normalizeLive(rustStarted),
        normalizeLive(nodeStarted),
        'live.start divergente (Axum × Express)'
      );
      for (const started of [nodeStarted, rustStarted]) {
        assert.equal(started.payload.session.transport, 'websocket');
        assert.equal(started.payload.session.mode, 'live');
        assert.equal(started.payload.session.status, 'active');
        assert.equal(started.payload.fallbackToText, true);
        assert.ok(started.payload.ephemeralToken.startsWith('eph_'));
      }
      const nodeId = nodeStarted.payload.session.id;
      const rustId = rustStarted.payload.session.id;

      const exchange = async (build, type, label) => {
        const [nodeEvent, rustEvent] = await Promise.all([
          wsExchange(expressEvents, expressWs, build(nodeId), type),
          wsExchange(wsEvents, ws, build(rustId), type),
        ]);
        assert.deepEqual(
          normalizeLive(rustEvent),
          normalizeLive(nodeEvent),
          `live ${label} divergente (Axum × Express)`
        );
        return { nodeEvent, rustEvent };
      };

      const ping = await exchange(() => ({ type: 'live.ping', payload: {} }), 'live.pong', 'ping');
      assert.match(String(ping.nodeEvent.payload.at), /^\d{4}-\d{2}-\d{2}T.*Z$/);

      const muted = await exchange(
        (id) => ({ type: 'live.mute', payload: { session_id: id, muted: true } }),
        'live.muted',
        'mute'
      );
      assert.equal(muted.rustEvent.payload.session.status, 'muted');

      const mode = await exchange(
        (id) => ({ type: 'live.mode', payload: { session_id: id, mode: 'discreet' } }),
        'live.mode_changed',
        'mode'
      );
      assert.equal(mode.rustEvent.payload.session.mode, 'discreet');

      const interrupted = await exchange(
        (id) => ({ type: 'live.barge_in', payload: { session_id: id } }),
        'live.interrupted',
        'barge-in'
      );
      assert.equal(interrupted.rustEvent.payload.budget_ms, 150);
      assert.match(String(interrupted.rustEvent.payload.session.lastBargeInAt), /Z$/);

      const invalidMime = await exchange(
        (id) => ({ type: 'live.audio.begin', payload: { session_id: id, mime_type: 'video/mp4' } }),
        'live.error',
        'audio mime inválido'
      );
      assert.equal(invalidMime.rustEvent.payload.error, 'unsupported_audio_mime');

      const audioStarted = await exchange(
        (id) => ({
          type: 'live.audio.begin',
          payload: { session_id: id, turn_id: 't1', mime_type: 'audio/webm' },
        }),
        'live.audio.started',
        'audio begin'
      );
      assert.equal(audioStarted.rustEvent.payload.turn_id, 't1');
      assert.equal(audioStarted.rustEvent.payload.partials, false);

      // O cancel seguinte prova a ordem das respostas do turno.
      const cancelled = await exchange(
        (id) => ({ type: 'live.audio.cancel', payload: { session_id: id, turn_id: 't1' } }),
        'live.audio.cancelled',
        'audio cancel'
      );
      assert.equal(cancelled.rustEvent.payload.turn_id, 't1');

      const noTurn = await exchange(
        (id) => ({ type: 'live.audio.end', payload: { session_id: id } }),
        'live.error',
        'audio end sem turno'
      );
      assert.equal(noTurn.rustEvent.payload.error, 'audio_turn_not_started');

      const fallback = await exchange(
        (id) => ({ type: 'live.audio', payload: { session_id: id } }),
        'live.fallback',
        'audio fallback'
      );
      assert.equal(fallback.rustEvent.payload.reason, 'audio_uses_http_transport');

      const emptyPrompt = await exchange(
        (id) => ({ type: 'live.text', payload: { session_id: id, prompt: '  ' } }),
        'live.error',
        'text sem prompt'
      );
      assert.equal(emptyPrompt.rustEvent.payload.error, 'prompt_required');

      const unknownSession = await exchange(
        () => ({ type: 'live.mute', payload: { session_id: 'live_inexistente' } }),
        'live.error',
        'sessão inexistente'
      );
      assert.equal(unknownSession.rustEvent.payload.error, 'session_not_found');

      const unknownType = await exchange(
        (id) => ({ type: 'live.desconhecida', payload: { session_id: id } }),
        'live.error',
        'tipo desconhecido'
      );
      assert.equal(unknownType.rustEvent.payload.error, 'unknown_live_message');

      const stopped = await exchange(
        (id) => ({ type: 'live.stop', payload: { session_id: id } }),
        'live.stopped',
        'stop'
      );
      assert.equal(stopped.rustEvent.payload.session.status, 'closed');
      log('PASS Modo Live no WS nativo: sessão, mute, modo, barge-in, áudio e erros Node × Axum');
    }

    // ---------------- 4. endpoint interno do Axum: token, entrega e limites ----------------
    const noToken = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      body: { type: 'bridge_probe', payload: { n: 1 } },
    });
    expectStatus(noToken, 401, 'endpoint interno do Axum sem token');
    assert.equal(noToken.json.code, 'unauthorized');

    const wrongToken = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': 'token-errado' },
      body: { type: 'bridge_probe', payload: { n: 1 } },
    });
    expectStatus(wrongToken, 401, 'endpoint interno do Axum com token errado');

    const direct = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'axum_probe', payload: { via: 'axum' } },
    });
    expectStatus(direct, 200, 'endpoint interno do Axum com token');
    assert.deepEqual(direct.json, { ok: true });
    const directEvent = await waitForWsEvent(wsEvents, 'axum_probe');
    assert.deepEqual(directEvent.payload, { via: 'axum' });
    // O endpoint do Axum entrega no hub; nunca reencaminha ao Express.
    await expectNoWsEvent(expressEvents, 'axum_probe', 400);

    const invalidType = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'com espaço' },
    });
    expectStatus(invalidType, 400, 'endpoint interno do Axum com type inválido');
    assert.equal(invalidType.json.code, 'api_error');

    const oversized = await fetchJson(frontBase, INTERNAL_PATH, {
      method: 'POST',
      headers: { 'x-calmon-internal-token': INTERNAL_TOKEN },
      body: { type: 'bridge_probe', payload: { blob: 'x'.repeat(20 * 1024) } },
    });
    expectStatus(oversized, 413, 'endpoint interno do Axum acima de 16 KB');
    assert.equal(oversized.json.code, 'payload_too_large');
    log('PASS endpoint interno do Axum: 401 sem/errado token, 200 com token, 400 type, 413 limite');

    ws.close();
    expressWs.close();
    log('PASS contrato do WebSocket nativo (CALMON_RUST_WS=1) completo');
  } finally {
    await stopAll();
    if (stack) fs.rmSync(stack.dataDir, { recursive: true, force: true });
  }
}

async function main() {
  await runBridgeTopology();
  await runNativeTopology();
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:ws-bridge] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
