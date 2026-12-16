#!/usr/bin/env node
/**
 * Contrato da Fase 4b: Axum como porta de entrada (frontdoor) e Express como
 * backend interno.
 *
 * Topologia exercitada:
 *   contrato ──► Axum (porta pública A)
 *                  ├─ rotas migradas → handlers Axum
 *                  ├─ 503 local (estado do Node ausente) → reencaminha
 *                  ├─ 405 local (método de rota não migrada) → reencaminha
 *                  └─ qualquer outra rota → proxy streaming → Express (porta interna E)
 *
 * Provas:
 *   1. rota migrada é servida pelo Axum (marker `x-calmon-frontdoor: axum`);
 *   2. rota não migrada é proxiada com 200 idêntico (status, JSON e headers CORS);
 *   3. SSE chega incrementalmente (headers rápido + ping antes do fim);
 *   4. upload grande (JSON 1,5 MB e multipart ~3 MB) atravessa sem truncar;
 *   5. upgrade WS `/ws` conecta e troca mensagem (live.ping → live.pong);
 *   6. 401 e 403 são preservados; estado do Node (skills) cai no Express;
 *   7. CORS do Express é repassado intacto e o Axum aplica a mesma allowlist
 *      nas respostas locais (sem duplicar headers).
 *
 * Sobe 1 Express (porta interna, SQLite temporário) + 1 Axum (porta pública) e
 * encerra os dois no finally.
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';
const APP_VERSION = '4.1.7-contract';

const children = [];

const log = (message) => console.log(`[contract:axum:frontdoor] ${message}`);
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
      ...(body !== undefined && !(body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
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

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function expectMarker(response, marker, label) {
  assert.equal(
    response.headers.get('x-calmon-frontdoor'),
    marker,
    `${label}: atendida por '${response.headers.get('x-calmon-frontdoor')}', esperado '${marker}'`
  );
}

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

/** Próxima mensagem WS (texto) com timeout. */
function nextWsMessage(ws, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout esperando mensagem WS')), timeoutMs);
    const onMessage = (raw) => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      try {
        resolve(JSON.parse(String(raw)));
      } catch (err) {
        reject(err);
      }
    };
    ws.on('message', onMessage);
  });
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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-frontdoor-'));
  const staticDir = path.join(dataDir, 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  fs.writeFileSync(
    path.join(staticDir, 'index.html'),
    '<!doctype html><html><head><title>frontdoor</title></head><body><div id="root">frontdoor-contract</div></body></html>'
  );

  try {
    const binary = ensureAxumBinary();
    const [internalPort, publicPort] = await freePorts(2);
    const expressBase = `http://127.0.0.1:${internalPort}`;
    const frontBase = `http://127.0.0.1:${publicPort}`;

    const sharedEnv = {
      ...process.env,
      NODE_ENV: 'production',
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: path.join(dataDir, 'brain.db'),
      CALMON_APP_VERSION: APP_VERSION,
      CALMON_ENABLE_PYTHON_WORKER: '0',
    };

    // Express: backend interno. PORT é a porta PÚBLICA (do Axum) porque é ela
    // que o frontend descobre; o Express escuta CALMON_EXPRESS_INTERNAL_PORT.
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
        CALMON_AXUM_PORT: String(publicPort),
        CALMON_AXUM_FRONTDOOR: '1',
        CALMON_EXPRESS_INTERNAL_URL: expressBase,
        CALMON_FRONTDOOR_DEBUG_HEADERS: '1',
      },
    });
    // O update-check é local no Axum; /livez exige o Express interno no ar.
    await waitForHttp(`${frontBase}/api/v1/system/update-check`, 30_000, axumEntry);
    await waitForHttp(`${frontBase}/livez`, 30_000, axumEntry);

    // --- 1. rota migrada servida pelo Axum (sem auth) ---
    const directUpdate = await fetchJson(expressBase, '/api/v1/system/update-check');
    const frontUpdate = await fetchJson(frontBase, '/api/v1/system/update-check');
    expectStatus(directUpdate, 200, `Express ${'/api/v1/system/update-check'}`);
    expectStatus(frontUpdate, 200, `frontdoor ${'/api/v1/system/update-check'}`);
    expectMarker(frontUpdate, 'axum', 'update-check');
    assert.deepEqual(frontUpdate.json, directUpdate.json, 'update-check divergente');
    log(`PASS rota migrada no Axum: GET /api/v1/system/update-check 200 ${JSON.stringify(frontUpdate.json)}`);

    // --- 2. rota não migrada proxiada (200 idêntico) ---
    const directLive = await fetchJson(expressBase, '/livez');
    const frontLive = await fetchJson(frontBase, '/livez');
    expectStatus(directLive, 200, 'Express /livez');
    expectStatus(frontLive, 200, 'frontdoor /livez');
    expectMarker(frontLive, 'express', '/livez');
    assert.equal(frontLive.json.status, directLive.json.status);
    assert.equal(typeof frontLive.json.uptime_s, 'number');
    log(`PASS rota não migrada proxiada: GET /livez 200 (${JSON.stringify(frontLive.json)})`);

    // --- 3. asset estático proxiado (Express serve o dist) ---
    const rootFront = await fetch(`${frontBase}/`);
    const rootBody = await rootFront.text();
    assert.equal(rootFront.status, 200);
    assert.equal(rootFront.headers.get('x-calmon-frontdoor'), 'express');
    assert.ok(rootBody.includes('frontdoor-contract'), 'index.html não veio do Express');
    log('PASS estático proxiado: GET / 200 (index.html do Express)');

    // --- 3b. resposta grande (>4 MB) proxiada byte a byte ---
    const bigAsset = Buffer.alloc(4 * 1024 * 1024);
    for (let i = 0; i < bigAsset.length; i += 1) bigAsset[i] = (i * 31) % 251;
    fs.writeFileSync(path.join(staticDir, 'big-asset.bin'), bigAsset);
    const bigDirect = Buffer.from(await (await fetch(`${expressBase}/big-asset.bin`)).arrayBuffer());
    const bigThrough = Buffer.from(await (await fetch(`${frontBase}/big-asset.bin`)).arrayBuffer());
    assert.equal(bigThrough.length, bigAsset.length, 'resposta grande truncada no proxy');
    assert.ok(bigThrough.equals(bigDirect), 'resposta grande divergente do Express');
    log(`PASS resposta grande proxiada: 4 MB idênticos (${bigThrough.length} bytes)`);

    // --- 4. sessão criada (POST proxiado) e senha trocada (POST com corpo) ---
    const session = await localSession(frontBase);
    await changePassword(frontBase, session.token);
    const h = { 'X-calmon-Session': session.token };
    log('PASS POST proxiado com corpo: /auth/local + /auth/change-password');

    // --- 5. rota migrada com sessão (SQLite lido pelo Axum) ---
    const directChat = await fetchJson(expressBase, '/api/v1/chat/sessions', { headers: h });
    const frontChat = await fetchJson(frontBase, '/api/v1/chat/sessions', { headers: h });
    expectStatus(directChat, 200, 'Express /chat/sessions');
    expectStatus(frontChat, 200, 'frontdoor /chat/sessions');
    expectMarker(frontChat, 'axum', '/chat/sessions');
    assert.deepEqual(frontChat.json, directChat.json, 'chat/sessions divergente');
    log(`PASS rota migrada com sessão no Axum: GET /api/v1/chat/sessions 200 (${frontChat.json.length} sessões)`);

    // --- 6. rota migrada dependente do estado do Node: 503 → Express ---
    const directSkills = await fetchJson(expressBase, '/api/v1/skills', { headers: h });
    const frontSkills = await fetchJson(frontBase, '/api/v1/skills', { headers: h });
    expectStatus(directSkills, 200, 'Express /skills');
    expectStatus(frontSkills, 200, 'frontdoor /skills');
    expectMarker(frontSkills, 'express', '/skills (fallback de estado)');
    assert.deepEqual(frontSkills.json, directSkills.json, '/skills divergente no fallback');
    log(`PASS 503 local → fallback Express: GET /api/v1/skills 200 (${frontSkills.json.length} habilidades)`);

    // --- 7. 401 preservado (Axum responde antes do fallback) ---
    const unauthDirect = await fetchJson(expressBase, '/api/v1/chat/sessions');
    const unauthFront = await fetchJson(frontBase, '/api/v1/chat/sessions');
    expectStatus(unauthDirect, 401, 'Express /chat/sessions sem credencial');
    expectStatus(unauthFront, 401, 'frontdoor /chat/sessions sem credencial');
    expectMarker(unauthFront, 'axum', '401 do Axum');
    assert.deepEqual(unauthFront.json, unauthDirect.json, '401 divergente');
    log('PASS 401 preservado no Axum (nunca mascarado pelo fallback)');

    // --- 8. 403 do guard CSRF preservado (cookie sem X-CSRF-Token) ---
    const csrfRoute = '/api/v1/notebooks/folders/pasta-contrato/query';
    const csrfDirect = await fetchJson(expressBase, csrfRoute, {
      method: 'POST',
      headers: { cookie: session.cookie },
      body: { question: 'contrato' },
    });
    const csrfFront = await fetchJson(frontBase, csrfRoute, {
      method: 'POST',
      headers: { cookie: session.cookie },
      body: { question: 'contrato' },
    });
    expectStatus(csrfDirect, 403, `Express ${csrfRoute} cookie-only`);
    expectStatus(csrfFront, 403, `frontdoor ${csrfRoute} cookie-only`);
    assert.deepEqual(csrfFront.json, csrfDirect.json, '403 CSRF divergente');
    log(`PASS 403 CSRF preservado: POST ${csrfRoute} ${JSON.stringify(csrfFront.json)}`);

    // --- 9. path+query preservados no proxy ---
    const logsRoute = '/api/v1/system/server-logs?level=INFO&search=contrato';
    const logsDirect = await fetchJson(expressBase, logsRoute, { headers: h });
    const logsFront = await fetchJson(frontBase, logsRoute, { headers: h });
    expectStatus(logsDirect, 200, 'Express /system/server-logs');
    expectStatus(logsFront, 200, 'frontdoor /system/server-logs');
    expectMarker(logsFront, 'express', 'server-logs');
    assert.deepEqual(logsFront.json, logsDirect.json, 'server-logs divergente');
    log('PASS path+query preservados: GET /api/v1/system/server-logs?level=INFO&search=contrato');

    // --- 10. upload JSON grande (1,5 MB) sem truncar ---
    const bigContent = 'a'.repeat(1_500_000);
    const bigFront = await fetchJson(frontBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: h,
      body: { content: bigContent, doc_name: 'contrato-frontdoor-json.md' },
    });
    expectStatus(bigFront, 201, 'frontdoor upload JSON 1,5 MB');
    expectMarker(bigFront, 'express', 'upload JSON');
    assert.equal(bigFront.json.size_bytes, Buffer.byteLength(bigContent), 'tamanho divergente');
    log(`PASS upload JSON grande: 1,5 MB → size_bytes=${bigFront.json.size_bytes}`);

    // --- 11. upload multipart (~3 MB) ---
    const multipartText = 'b'.repeat(3 * 1024 * 1024);
    const form = new FormData();
    form.append('file', new Blob([multipartText], { type: 'text/plain' }), 'contrato-frontdoor.txt');
    const multipartFront = await fetchJson(frontBase, '/api/v1/knowledge/upload', {
      method: 'POST',
      headers: h,
      body: form,
    });
    expectStatus(multipartFront, 201, 'frontdoor upload multipart 3 MB');
    expectMarker(multipartFront, 'express', 'upload multipart');
    assert.equal(
      multipartFront.json.size_bytes,
      Buffer.byteLength(multipartText),
      'multipart truncado'
    );
    log(`PASS upload multipart: ~3 MB → size_bytes=${multipartFront.json.size_bytes}`);

    // --- 12. SSE incremental (sem bufferizar o stream) ---
    const sseController = new AbortController();
    const sseStarted = Date.now();
    const sse = await fetch(`${frontBase}/api/v1/system/server-logs/stream`, {
      headers: h,
      signal: sseController.signal,
    });
    const headersMs = Date.now() - sseStarted;
    assert.equal(sse.status, 200, `SSE respondeu ${sse.status}`);
    assert.ok(
      String(sse.headers.get('content-type') || '').includes('text/event-stream'),
      `content-type inesperado: ${sse.headers.get('content-type')}`
    );
    assert.ok(headersMs < 5000, `headers do SSE demoraram ${headersMs} ms`);
    const reader = sse.body.getReader();
    const firstChunk = await Promise.race([
      reader.read(),
      delay(25_000).then(() => Promise.reject(new Error('SSE não emitiu nada em 25 s'))),
    ]);
    const sseText = Buffer.from(firstChunk.value ?? []).toString('utf8');
    assert.ok(sseText.includes('ping'), `primeiro evento SSE inesperado: ${JSON.stringify(sseText)}`);
    sseController.abort();
    log(`PASS SSE incremental: headers em ${headersMs} ms, primeiro ping "${sseText.trim()}"`);

    // --- 13. WebSocket /ws bidirecional (túnel) ---
    const ws = await connectWs(`ws://127.0.0.1:${publicPort}/ws`, {
      headers: { cookie: session.cookie },
    });
    const connected = await nextWsMessage(ws);
    assert.equal(connected.type, 'connected', `mensagem inicial: ${JSON.stringify(connected)}`);
    ws.send(JSON.stringify({ type: 'live.ping' }));
    const pong = await nextWsMessage(ws);
    assert.equal(pong.type, 'live.pong', `resposta ao ping: ${JSON.stringify(pong)}`);
    ws.close();
    log('PASS WebSocket /ws: connected + live.ping → live.pong (bidirecional)');

    // --- 14. WS sem sessão: 401 do Express atravessa o túnel ---
    const deniedError = await new Promise((resolve) => {
      const denied = new WebSocket(`ws://127.0.0.1:${publicPort}/ws`);
      denied.once('error', (err) => resolve(err));
      denied.once('open', () => {
        denied.close();
        resolve(new Error('WS sem sessão abriu (não deveria)'));
      });
    });
    assert.match(String(deniedError?.message || deniedError), /401/, 'WS sem sessão não deu 401');
    log(`PASS WS sem sessão recusado: ${deniedError.message}`);

    // --- 15. CORS preservado (proxy) e aplicado (local) ---
    const origin = 'http://tauri.localhost';
    const corsDirect = await fetch(`${expressBase}/livez`, { headers: { origin } });
    const corsFront = await fetch(`${frontBase}/livez`, { headers: { origin } });
    assert.equal(corsFront.headers.get('access-control-allow-origin'), origin);
    assert.equal(
      corsFront.headers.get('access-control-allow-origin'),
      corsDirect.headers.get('access-control-allow-origin'),
      'ACAO divergente no proxy'
    );
    assert.equal(corsFront.headers.get('access-control-allow-credentials'), 'true');
    assert.match(String(corsFront.headers.get('vary') || ''), /Origin/i);

    const corsLocal = await fetch(`${frontBase}/api/v1/system/update-check`, { headers: { origin } });
    assert.equal(corsLocal.headers.get('access-control-allow-origin'), origin);
    assert.equal(corsLocal.headers.get('access-control-allow-credentials'), 'true');

    const preflight = (base) =>
      fetch(`${base}/api/v1/chat/sessions`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'GET' },
      });
    const preDirect = await preflight(expressBase);
    const preFront = await preflight(frontBase);
    assert.equal(preFront.status, 204, `preflight frontdoor: ${preFront.status}`);
    assert.equal(preDirect.status, 204, `preflight Express: ${preDirect.status}`);
    assert.equal(
      preFront.headers.get('access-control-allow-origin'),
      preDirect.headers.get('access-control-allow-origin')
    );
    log('PASS CORS: headers do Express repassados intactos + allowlist aplicada no Axum local');

    // Express não pode ter proxiado nada de volta ao Axum (loop desarmado).
    await delay(250);
    const proxyWarnings = expressEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(proxyWarnings, [], 'Express proxiou no modo frontdoor');

    log('PASS contrato frontdoor completo (migrada no Axum · proxiada idêntica · SSE · upload · WS · 401/403 · CORS)');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:frontdoor] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
