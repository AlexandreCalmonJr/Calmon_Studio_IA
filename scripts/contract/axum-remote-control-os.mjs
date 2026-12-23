#!/usr/bin/env node
/**
 * Contrato do subconjunto "execução no SO" de `remote-control`
 * (server/routes/remoteControlRouter.ts) × Axum.
 *
 * Rotas migradas (todas sob `CALMON_RUST_WRITES=remote-control`):
 *  - `POST /remote/media`, `POST /remote/input`, `POST /remote/slides`
 *    (entrada Win32 nativa + allowlists/limites do Express);
 *  - `GET /remote/screen-peek` (script fixo, rate limit 12/min);
 *  - `GET/POST /remote/clipboard` e `GET /remote/status` (cache de clipboard
 *    no Axum; exigem a ponte de eventos, como no registro do Axum);
 *  - `POST /remote/wol` já era migrada (contrato próprio).
 *
 * Também migrada sob a flag: `POST /remote/system-action` (allowlist,
 * aprovação persistida sob lease e evento pela ponte; aqui só o 401 é
 * comparado). `POST /remote/ring|battery` também migraram (evento best-effort,
 * cobertos no contrato `axum-remote-control`).
 *
 * O que é provado, com Express real (proxy off/on) e Axum real:
 *  1. 401 idêntico nas 8 rotas (Express off/on e Axum direto sem sessão);
 *  2. 403 de papel (`requireRole('admin')`) para developer nas rotas seguras;
 *  3. 400 das validações que retornam ANTES de qualquer ação no SO
 *     (mídia/entrada/slides inválidos), idêntico off/on/Axum direto;
 *  4. `GET /remote/status` 200: hostname/platform/arch/paired/capabilities
 *     idênticos; só `uptime_seconds` é normalizado;
 *  5. `GET /remote/clipboard` 200: o texto lido pelo PowerShell (Express) e
 *     pelo clipboard nativo (Axum) é o mesmo; `updated_at` é normalizado;
 *  6. Axum morto: escrita (`POST /remote/media`) → 503 sem fallback; leitura
 *     (`GET /remote/status`) → 200 pelo fallback do Express;
 *  7. nenhum aviso `[axum-writer]`/`[axum-proxy]` inesperado.
 *
 * NÃO exercitado de propósito (efeito real no host): ações válidas de mídia/
 * entrada/slides (injetam tecla/mouse), `POST /remote/clipboard` (altera o
 * clipboard), `GET /remote/screen-peek` com admin (captura a tela) e
 * `system-action`. Os limites/allowlists dessas rotas são provados nos testes
 * Rust com um host dublê.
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
const INTERNAL_TOKEN = 'contract-remote-internal-token';

const children = [];
const log = (message) => console.log(`[contract:axum:remote-control-os] ${message}`);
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
  assert.equal(response.status, 200, `change-password respondeu ${response.status}`);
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
  if (
    value !== null &&
    (key === 'uptime_seconds' || key === 'updated_at' || key === 'clipboard_updated_at')
  ) {
    return '<variável>';
  }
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

const MEDIA = '/api/v1/remote/media';
const INPUT = '/api/v1/remote/input';
const SLIDES = '/api/v1/remote/slides';
const CLIPBOARD = '/api/v1/remote/clipboard';
const STATUS = '/api/v1/remote/status';
const SCREEN = '/api/v1/remote/screen-peek';

/** Rotas migradas neste contrato (método + caminho). */
const OS_ROUTES = [
  { method: 'POST', route: MEDIA },
  { method: 'POST', route: INPUT },
  { method: 'POST', route: SLIDES },
  { method: 'GET', route: CLIPBOARD },
  { method: 'POST', route: CLIPBOARD },
  { method: 'GET', route: STATUS },
  { method: 'GET', route: SCREEN },
  { method: 'POST', route: '/api/v1/remote/system-action' },
];

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-remote-os-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-remote-os-on-'));

  try {
    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort] = await freePorts(3);
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const expressOnBase = `http://127.0.0.1:${expressOnPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    const bridgeUrl = `http://127.0.0.1:${expressOnPort}`;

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
          CALMON_RUST_WRITES: 'remote-control',
          CALMON_INTERNAL_EVENT_TOKEN: INTERNAL_TOKEN,
          CALMON_EVENT_BRIDGE_URL: bridgeUrl,
        }),
      }
    );
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDirOn,
      CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
      CALMON_RUST_WRITES: 'remote-control',
      CALMON_INTERNAL_EVENT_TOKEN: INTERNAL_TOKEN,
      CALMON_EVENT_BRIDGE_URL: bridgeUrl,
    };
    const axumEntry = spawnTracked('axum', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const tokenOff = await localSession(expressOffBase);
    const tokenOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, tokenOff);
    await changePassword(expressOnBase, tokenOn);
    const hOff = { 'X-calmon-Session': tokenOff };
    const hOn = { 'X-calmon-Session': tokenOn };
    const devOff = await developerSession(expressOffBase, tokenOff, 'devoff');
    const devOn = await developerSession(expressOnBase, tokenOn, 'devon');

    // ---------------- 401 das 8 rotas (Express off/on × Axum direto) ----------------
    for (const { method, route } of OS_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(off, 401, `401 sem proxy ${method} ${route}`);
      expectStatus(on, 401, `401 com proxy ${method} ${route}`);
      expectStatus(axum, 401, `401 Axum ${method} ${route}`);
      same(on.json, off.json, `401 ${method} ${route}`);
      same(axum.json, off.json, `401 Axum ${method} ${route}`);
    }
    log('PASS 401 das 8 rotas (Express off/on e Axum idênticos)');

    // ---------------- 403 de papel (rotas seguras: middleware antes do handler) ----------------
    for (const route of [STATUS, SCREEN]) {
      const off = await fetchJson(expressOffBase, route, { headers: { 'X-calmon-Session': devOff } });
      const on = await fetchJson(expressOnBase, route, { headers: { 'X-calmon-Session': devOn } });
      const axum = await fetchJson(axumBase, route, { headers: { 'X-calmon-Session': devOn } });
      expectStatus(off, 403, `403 papel sem proxy ${route}`);
      expectStatus(on, 403, `403 papel com proxy ${route}`);
      expectStatus(axum, 403, `403 papel Axum ${route}`);
      same(on.json, off.json, `403 papel ${route}`);
      same(axum.json, off.json, `403 papel Axum ${route}`);
    }
    log('PASS 403 de requireRole idêntico (Express off/on/Axum)');

    // ---------------- 400 antes de qualquer ação no SO ----------------
    const SAFE_ERRORS = [
      { route: MEDIA, body: { action: 'inexistente' } },
      { route: MEDIA, body: {} },
      { route: INPUT, body: { kind: 'inexistente' } },
      { route: INPUT, body: { kind: 'text', text: '   ' } },
      { route: SLIDES, body: { action: 'inexistente' } },
    ];
    for (const { route, body } of SAFE_ERRORS) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', headers: hOn, body });
      const axum = await fetchJson(axumBase, route, { method: 'POST', headers: hOn, body });
      expectStatus(off, 400, `${route} sem proxy ${JSON.stringify(body)}`);
      expectStatus(on, 400, `${route} com proxy ${JSON.stringify(body)}`);
      expectStatus(axum, 400, `${route} Axum ${JSON.stringify(body)}`);
      same(on.json, off.json, `${route} off/on ${JSON.stringify(body)}`);
      same(axum.json, off.json, `${route} Axum ${JSON.stringify(body)}`);
    }
    log('PASS 400 de mídia/entrada/slides idênticos (Express off/on × Axum)');

    // ---------------- status 200 (host, dispositivos, cache) ----------------
    {
      const off = await fetchJson(expressOffBase, STATUS, { headers: hOff });
      const on = await fetchJson(expressOnBase, STATUS, { headers: hOn });
      const axum = await fetchJson(axumBase, STATUS, { headers: hOn });
      expectStatus(off, 200, 'status sem proxy');
      expectStatus(on, 200, 'status com proxy');
      expectStatus(axum, 200, 'status Axum');
      same(on.json, off.json, 'status off/on');
      same(axum.json, off.json, 'status Axum');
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
      assert.equal(off.json.platform, process.platform);
      assert.equal(off.json.arch, process.arch);
      assert.equal(off.json.hostname, os.hostname());
    }
    log('PASS status 200 idêntico (só uptime_seconds normalizado)');

    // ---------------- clipboard: leitura nativa × PowerShell ----------------
    // Só leitura: o conteúdo do clipboard do usuário nunca é impresso e o
    // teste NÃO grava no clipboard (POST fica nos testes Rust com dublê).
    {
      const off = await fetchJson(expressOffBase, CLIPBOARD, { headers: hOff });
      const on = await fetchJson(expressOnBase, CLIPBOARD, { headers: hOn });
      const axum = await fetchJson(axumBase, CLIPBOARD, { headers: hOn });
      expectStatus(off, 200, 'clipboard sem proxy');
      expectStatus(on, 200, 'clipboard com proxy');
      expectStatus(axum, 200, 'clipboard Axum');
      assert.equal(typeof off.json.text, 'string');
      assert.equal(typeof axum.json.text, 'string');
      // O proxy e o Axum direto compartilham o MESMO cache: têm de bater.
      assert.ok(
        on.json.text === axum.json.text,
        'clipboard: proxy do Express difere do Axum direto'
      );
      // Divergência declarada: o Get-Clipboard do Express passa pelo encoding
      // do console do PowerShell e corrompe não-ASCII (ex.: travessão → '-');
      // a leitura nativa do Axum devolve o texto UTF-16 fiel. A igualdade só é
      // exigível quando o conteúdo é ASCII. Nada do conteúdo é impresso.
      const asciiOnly = (value) => /^[\x00-\x7f]*$/.test(value);
      if (asciiOnly(off.json.text) && asciiOnly(axum.json.text)) {
        assert.equal(off.json.text, axum.json.text, 'clipboard ASCII: leituras divergem');
      } else {
        log(
          'DIVERGÊNCIA DECLARADA: clipboard não-ASCII (PowerShell do Express é lossy; Axum lê UTF-16)'
        );
      }
      assert.ok(off.json.updated_at === null || typeof off.json.updated_at === 'string');
    }
    log('PASS clipboard 200: proxy == Axum; conteúdo ASCII igual (não-ASCII declarado)');

    // Nenhum aviso inesperado de proxy/escritor no log do Express com proxy
    // (checado antes de derrubar o Axum; os avisos da queda são esperados).
    await delay(250);
    {
      const warnings = expressOnEntry.lines.filter(
        (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
      );
      assert.deepEqual(warnings, [], 'não deveria haver avisos de proxy com o Axum vivo');
    }

    // ---------------- Axum morto: escrita 503 sem fallback; leitura 200 ----------------
    await stopTracked(axumEntry);
    {
      const write = await fetchJson(expressOnBase, MEDIA, {
        method: 'POST',
        headers: hOn,
        body: { action: 'next' },
      });
      expectStatus(write, 503, 'POST /remote/media com Axum morto');
      assert.equal(write.json.code, 'writer_unavailable');
      const read = await fetchJson(expressOnBase, STATUS, { headers: hOn });
      expectStatus(read, 200, 'GET /remote/status com Axum morto (fallback)');
      assert.equal(read.json.online, true);
    }
    log('PASS Axum morto: escrita 503 writer_unavailable; leitura cai no Express');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:remote-control-os] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
