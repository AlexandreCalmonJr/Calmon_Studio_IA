#!/usr/bin/env node
/**
 * Contrato do domínio `remote-control` (Lote K): Express (proxy off/on) × Axum.
 *
 * Cobre as 13 rotas de `server/routes/remoteControlRouter.ts` (todas com
 * `requireAuth` + `requireRole('admin')`):
 *  - 11 migradas sob `CALMON_RUST_WRITES=remote-control` (status, media,
 *    input, clipboard, system-action, notification, upload, screen-peek,
 *    slides e wol; comportamento completo em
 *    `contract:rust-writes:remote-control` e `contract:rust-writes:remote-control-os`);
 *    status/clipboard/notification/upload também exigem a ponte de eventos e,
 *    sem ela neste contrato, o Axum não as registra (404);
 *  - 2 adiadas: `POST /remote/ring` e `POST /remote/battery` (só WebSocket).
 *
 * Para cada rota:
 *  - sem credencial: 401 idêntico no Express off/on; no Axum (com a flag) 401
 *    nas migradas sem ponte e 404 nas que exigem ponte ou nas 2 adiadas;
 *  - com sessão admin: Express off/on mantém o contrato nas rotas seguras de
 *    exercitar (status, wol e validações que retornam antes de qualquer ação no
 *    SO);
 *  - com sessão developer: 403 do `requireRole` idêntico off/on na rota segura
 *    `GET /remote/status`.
 *
 * Rotas NÃO exercitadas com sessão válida de propósito (efeito real no host):
 * `POST /remote/input` (mouse/teclado), `POST /remote/clipboard` (altera o
 * clipboard), `GET /remote/screen-peek` (captura a tela), `GET
 * /remote/clipboard` (lê o clipboard do usuário) e as ações reais de
 * `POST /remote/system-action`. Elas só aparecem no 401 (sem efeito, o
 * middleware responde antes do handler) e na fronteira Axum 404.
 *
 * Normalização declarada: `uptime_seconds` do status (varia entre processos).
 * Nenhum aviso `[axum-proxy]`/`[axum-writer]` é aceito: nada do domínio é
 * proxied sem a flag de escrita.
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
const DEV_PASSWORD = 'Contract@Dev#2026';

const children = [];
const log = (message) => console.log(`[contract:axum:remote-control] ${message}`);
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
  return json.session_token;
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

async function developerSession(baseUrl, adminToken, username) {
  const created = await fetchJson(baseUrl, '/api/v1/auth/users', {
    method: 'POST',
    headers: { 'X-calmon-Session': adminToken },
    body: { username, display_name: username, password: DEV_PASSWORD, role: 'developer' },
  });
  assert.equal(created.status, 201, `criação de @${username}: ${created.text}`);
  const login = await fetchJson(baseUrl, '/api/v1/auth/password-login', {
    method: 'POST',
    body: { username, password: DEV_PASSWORD },
  });
  assert.equal(login.status, 200, `login de @${username}: ${login.text}`);
  return login.json.session_token;
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function normalize(value, key) {
  if (key === 'uptime_seconds') return '<uptime>';
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, item]) => [entryKey, normalize(item, entryKey)])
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

/** As 13 rotas do domínio (método + caminho). */
const ROUTES = [
  { method: 'GET', route: '/api/v1/remote/status' },
  { method: 'POST', route: '/api/v1/remote/media' },
  { method: 'POST', route: '/api/v1/remote/input' },
  { method: 'GET', route: '/api/v1/remote/clipboard' },
  { method: 'POST', route: '/api/v1/remote/clipboard' },
  { method: 'POST', route: '/api/v1/remote/system-action' },
  { method: 'POST', route: '/api/v1/remote/notification' },
  { method: 'POST', route: '/api/v1/remote/upload' },
  { method: 'GET', route: '/api/v1/remote/screen-peek' },
  { method: 'POST', route: '/api/v1/remote/slides' },
  { method: 'POST', route: '/api/v1/remote/wol' },
  { method: 'POST', route: '/api/v1/remote/ring' },
  { method: 'POST', route: '/api/v1/remote/battery' },
];

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-remote-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-remote-on-'));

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
        // Expõe as rotas do host no Axum; o proxy segue sem a flag para o
        // contrato do Express continuar válido.
        CALMON_RUST_WRITES: 'remote-control',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const tokenOff = await localSession(expressOffBase);
    const tokenOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, tokenOff);
    await changePassword(expressOnBase, tokenOn);
    const hOff = { 'X-calmon-Session': tokenOff };
    const hOn = { 'X-calmon-Session': tokenOn };
    const devOff = await developerSession(expressOffBase, tokenOff, 'devoff');
    const devOn = await developerSession(expressOnBase, tokenOn, 'devon');

    // ---------------- 401 das 13 rotas (Express off/on; Axum nas 6 sem ponte) ----------------
    // Rotas sob flag que também exigem a ponte de eventos: sem ponte o Axum
    // não as registra (a cobertura com ponte está no contrato do SO).
    const BRIDGE_ROUTES = new Set([
      '/api/v1/remote/status',
      '/api/v1/remote/clipboard',
      '/api/v1/remote/notification',
      '/api/v1/remote/upload',
    ]);
    const DEFERRED_ROUTES = new Set(['/api/v1/remote/ring', '/api/v1/remote/battery']);
    for (const { method, route } of ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      assert.equal(off.json.code, 'unauthorized', `envelope 401 ${route}`);
      assert.equal(off.json.error, undefined, `401 sem error ${route}`);
      const axum = await fetchJson(axumBase, route, { method });
      if (DEFERRED_ROUTES.has(route) || BRIDGE_ROUTES.has(route)) {
        expectStatus(axum, 404, `Axum (adiada/sem ponte) ${method} ${route}`);
      } else {
        expectStatus(axum, 401, `Axum ${method} ${route}`);
        same(axum.json, off.json, `401 Axum ${method} ${route}`);
      }
    }
    log('PASS 401 das 13 rotas (Express off/on idênticos; Axum 401 nas 6 sem ponte e 404 nas 7 restantes)');

    // ---------------- 403 de papel (rota segura: GET /remote/status) ----------------
    {
      const off = await fetchJson(expressOffBase, '/api/v1/remote/status', {
        headers: { 'X-calmon-Session': devOff },
      });
      const on = await fetchJson(expressOnBase, '/api/v1/remote/status', {
        headers: { 'X-calmon-Session': devOn },
      });
      expectStatus(off, 403, '403 papel sem proxy');
      expectStatus(on, 403, '403 papel com proxy');
      same(on.json, off.json, '403 papel');
      assert.equal(off.json.code, 'forbidden');
      log('PASS 403 de requireRole idêntico off/on ({"detail","code"})');
    }

    // ---------------- sucesso/erros seguros com sessão admin ----------------
    // `GET /remote/status` é o único GET sem efeito no SO.
    {
      const off = await fetchJson(expressOffBase, '/api/v1/remote/status', { headers: hOff });
      const on = await fetchJson(expressOnBase, '/api/v1/remote/status', { headers: hOn });
      expectStatus(off, 200, 'status sem proxy');
      expectStatus(on, 200, 'status com proxy');
      same(on.json, off.json, 'status off/on');
      assert.deepEqual(Object.keys(off.json), [
        'online',
        'hostname',
        'platform',
        'arch',
        'uptime_seconds',
        'paired_devices_count',
        'clipboard_preview',
        'clipboard_updated_at',
        'capabilities',
      ]);
    }
    // `POST /remote/wol` é idempotente e não toca em estado do Node.
    {
      const off = await fetchJson(expressOffBase, '/api/v1/remote/wol', {
        method: 'POST',
        headers: hOff,
        body: { mac: 'AA:BB:CC:DD:EE:FF' },
      });
      const on = await fetchJson(expressOnBase, '/api/v1/remote/wol', {
        method: 'POST',
        headers: hOn,
        body: { mac: 'AA:BB:CC:DD:EE:FF' },
      });
      expectStatus(off, 200, 'wol sem proxy');
      expectStatus(on, 200, 'wol com proxy');
      same(on.json, off.json, 'wol off/on');
      assert.deepEqual(off.json, { ok: true, mac: 'AABBCCDDEEFF' });

      const invalidOff = await fetchJson(expressOffBase, '/api/v1/remote/wol', {
        method: 'POST',
        headers: hOff,
        body: { mac: 'xyz' },
      });
      const invalidOn = await fetchJson(expressOnBase, '/api/v1/remote/wol', {
        method: 'POST',
        headers: hOn,
        body: { mac: 'xyz' },
      });
      expectStatus(invalidOff, 400, 'wol inválido sem proxy');
      expectStatus(invalidOn, 400, 'wol inválido com proxy');
      same(invalidOn.json, invalidOff.json, 'wol inválido off/on');
      assert.equal(invalidOff.json.code, 'api_error');
    }
    log('PASS status 200 e wol 200/400 idênticos off/on');

    // Validações que retornam ANTES de qualquer ação no SO (nenhum efeito real).
    const SAFE_ERRORS = [
      { route: '/api/v1/remote/media', body: { action: 'inexistente' } },
      { route: '/api/v1/remote/input', body: { kind: 'inexistente' } },
      { route: '/api/v1/remote/slides', body: { action: 'inexistente' } },
      { route: '/api/v1/remote/upload', body: {} },
      { route: '/api/v1/remote/system-action', body: { action: 'admin_command' } },
      { route: '/api/v1/remote/system-action', body: { action: 'acao_inexistente' } },
    ];
    for (const { route, body } of SAFE_ERRORS) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', headers: hOn, body });
      assert.ok(off.status >= 400 && off.status < 500, `${route}: ${off.status} ${off.text}`);
      assert.equal(on.status, off.status, `${route} off/on`);
      same(on.json, off.json, `${route} off/on`);
    }
    // Eventos WS sem estado persistente (seguros: só emitem para clientes).
    for (const { route, body } of [
      { route: '/api/v1/remote/notification', body: { title: 't', body: 'b', app_name: 'a' } },
      { route: '/api/v1/remote/ring', body: {} },
      { route: '/api/v1/remote/battery', body: { level: 55, charging: true } },
    ]) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', headers: hOn, body });
      expectStatus(off, 200, `${route} sem proxy`);
      expectStatus(on, 200, `${route} com proxy`);
      same(on.json, off.json, `${route} off/on`);
    }
    log('PASS validações 400/403 e eventos WS seguros idênticos off/on');

    // ---------------- fronteira Axum: as 2 adiadas continuam no Express ----------------
    for (const route of DEFERRED_ROUTES) {
      const axum = await fetchJson(axumBase, route, { method: 'POST', body: {} });
      expectStatus(axum, 404, `Axum não deveria expor ${route}`);
    }
    log('PASS Axum: 11 rotas sob flag e só ring/battery 404 (adiadas)');

    // Nenhum fallback silencioso: nada do domínio passou pelo proxy.
    await delay(250);
    const warnings = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(warnings, [], 'não deveria haver proxy do Axum sem a flag de escrita');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:remote-control] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
