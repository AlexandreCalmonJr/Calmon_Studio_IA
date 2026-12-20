#!/usr/bin/env node
/**
 * Contrato do grupo "binários/multipart" (Fase 4/5, ADR-017).
 *
 * Migradas para o Axum (sob `CALMON_RUST_WRITES=knowledge,remote-control`):
 *   POST /knowledge/upload       multipart 5 MB ou JSON 2 MB → SQLite
 *   POST /knowledge/index-folder disco + path guard → SQLite
 *   POST /remote/upload          JSON base64 → disco do dono + evento WS
 *
 * Adiadas (documentadas no PLANO_FASE4_AXUM.md): as respostas binárias que são
 * buffers/geradores só do Node (`/media/videos/:jobId/file`,
 * `/spreadsheets/:id/download`, `/brain/bundle.zip`, `/android-app/package.zip`,
 * `/workspace/projects/:id/export-zip`). `GET /agents/:role/package/export` já
 * migrou (ZIP armazenado).
 *
 * Provas:
 *  1. sucesso idêntico nos três caminhos: Express sem proxy × Express com proxy
 *     (Axum escritor) × Axum direto; leitura de volta no Express e no SQLite;
 *  2. 401 sem credencial, 403 cookie-only sem CSRF, 400 do handler, 404 da
 *     pasta e 413 do limite de corpo;
 *  3. integridade byte a byte do arquivo gravado por /remote/upload e do
 *     conteúdo textual de /knowledge/upload;
 *  4. evento `mobile_file_received` na ponte chega ao cliente WS do Express com
 *     o alvo por usuário;
 *  5. rate limit 20/min de /remote/upload (429 no 21º) no Express e no Axum;
 *  6. rollback: Axum sem as flags responde 404 nas três rotas.
 *
 * Normalização declarada: `indexed_at` (relógio de cada processo) e o
 * sufixo de tempo/aleatório do nome em colisão de /remote/upload.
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
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Bin';
const INTERNAL_TOKEN = 'contract-binaries-token-9c1e';

const UPLOAD = '/api/v1/knowledge/upload';
const INDEX_FOLDER = '/api/v1/knowledge/index-folder';
const REMOTE_UPLOAD = '/api/v1/remote/upload';

const children = [];
const log = (message) => console.log(`[contract:axum:binaries] ${message}`);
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

async function fetchRaw(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, buffer };
}

/** JSON sobre um corpo já serializado (multipart binário não pode ser stringificado). */
async function fetchJsonBody(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const raw = await fetchRaw(baseUrl, route, { method, headers, body });
  const text = raw.buffer.toString('utf8');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: raw.status, json, text };
}

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const raw = await fetchRaw(baseUrl, route, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = raw.buffer.toString('utf8');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: raw.status, json, text };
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
    `${label}: esperado ${status}, veio ${response.status}: ${response.text ?? response.buffer}`
  );
}

const VOLATILE_KEYS = new Set(['indexed_at']);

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

function multipartBody(boundary, { category, filename, content, extraParts = '' }) {
  let text = '';
  if (category !== undefined) {
    text += `--${boundary}\r\nContent-Disposition: form-data; name="category"\r\n\r\n${category}\r\n`;
  }
  if (filename !== undefined) {
    text += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n${content ?? ''}\r\n`;
  }
  text += extraParts;
  text += `--${boundary}--\r\n`;
  return Buffer.from(text, 'utf8');
}

function readNamespace(dbFile, namespace) {
  const db = new DatabaseSync(dbFile);
  try {
    const row = db
      .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
      .get(namespace);
    return row ? JSON.parse(row.payload_json) : null;
  } finally {
    db.close();
  }
}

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
  return {
    next(timeoutMs = 8000) {
      if (messages.length) return Promise.resolve(messages.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout esperando evento WS')), timeoutMs);
        waiters.push((message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
    },
  };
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

async function waitForWsEvent(queue, type, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`timeout esperando evento WS ${type}`);
    const message = await queue.next(left);
    if (message?.type === type) return message;
  }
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
  const offDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-binaries-off-'));
  const onDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-binaries-on-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-binaries-home-'));
  const fixtureRoot = fs.mkdtempSync(path.join(ROOT, '.contract-binaries-'));
  const fixtureFolder = path.join(fixtureRoot, 'docs');
  fs.mkdirSync(fixtureFolder, { recursive: true });
  fs.writeFileSync(path.join(fixtureFolder, 'a.md'), '# Nota A\nconteúdo ção');
  fs.writeFileSync(path.join(fixtureFolder, 'b.json'), '{"chave":"valor"}');
  fs.writeFileSync(path.join(fixtureFolder, 'ignorado.bin'), 'binário');
  fs.writeFileSync(path.join(fixtureFolder, 'grande.txt'), 'x'.repeat(150_001));
  const relativeFolder = path.relative(ROOT, fixtureFolder).split(path.sep).join('/');
  const staticDirs = [path.join(offDir, 'static'), path.join(onDir, 'static')];
  for (const dir of staticDirs) fs.mkdirSync(dir, { recursive: true });

  try {
    const binary = ensureAxumBinary();
    const [offPort, onPort, axumPort, axumOffPort] = await freePorts(4);
    const offBase = `http://127.0.0.1:${offPort}`;
    const onBase = `http://127.0.0.1:${onPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    const axumOffBase = `http://127.0.0.1:${axumOffPort}`;
    const homeEnv = { USERPROFILE: homeDir, HOME: homeDir };

    const expressOffEntry = spawnTracked(
      'express-sem-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(offPort)],
      {
        cwd: ROOT,
        env: expressEnv(offPort, offDir, { ...homeEnv, CALMON_USE_AXUM: '0' }),
      }
    );
    const expressOnEntry = spawnTracked(
      'express-com-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(onPort)],
      {
        cwd: ROOT,
        env: expressEnv(onPort, onDir, {
          ...homeEnv,
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'knowledge,remote-control',
          CALMON_INTERNAL_EVENT_TOKEN: INTERNAL_TOKEN,
        }),
      }
    );
    await Promise.all([
      waitForHttp(`${offBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${onBase}/livez`, 90_000, expressOnEntry),
    ]);

    const axumEnv = {
      ...process.env,
      ...homeEnv,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: onDir,
      CALMON_SQLITE_PATH: path.join(onDir, 'brain.db'),
      CALMON_RUST_WRITES: 'knowledge,remote-control',
      CALMON_INTERNAL_EVENT_TOKEN: INTERNAL_TOKEN,
      CALMON_EVENT_BRIDGE_URL: onBase,
    };
    const axumEntry = spawnTracked('axum', binary, [], { cwd: ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(offBase);
    const sessionOn = await localSession(onBase);
    await changePassword(offBase, sessionOff.token);
    await changePassword(onBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // Cliente WS no Express-com-proxy: recebe os eventos emitidos pelo Axum.
    const ws = await connectWs(`ws://127.0.0.1:${onPort}/ws`, {
      headers: { cookie: sessionOn.cookie },
    });
    const wsEvents = wsQueue(ws);
    const connected = await wsEvents.next();
    assert.equal(connected.type, 'connected', JSON.stringify(connected));

    const backends = [
      { label: 'Express sem proxy', base: offBase, headers: hOff, db: path.join(offDir, 'brain.db') },
      { label: 'Express com proxy', base: onBase, headers: hOn, db: path.join(onDir, 'brain.db') },
      { label: 'Axum direto', base: axumBase, headers: hOn, db: path.join(onDir, 'brain.db') },
    ];

    // ---------------- POST /knowledge/upload (multipart) ----------------
    const boundary = '----calmonContractBoundary';
    const multipart = multipartBody(boundary, {
      category: 'projeto',
      filename: 'pasta/nota.md',
      content: 'linha ção 1\r\nlinha 2',
    });
    const uploadResponses = [];
    for (const backend of backends) {
      const response = await fetchJsonBody(backend.base, UPLOAD, {
        method: 'POST',
        headers: {
          ...backend.headers,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body: multipart,
      });
      expectStatus(response, 201, `${backend.label} POST /knowledge/upload`);
      assert.equal(response.json.status, 'indexed');
      assert.equal(response.json.name, 'nota.md');
      assert.equal(response.json.category, 'projeto');
      assert.equal(response.json.file_type, 'md');
      assert.equal(response.json.content, 'linha ção 1\r\nlinha 2');
      assert.equal(response.json.size_bytes, Buffer.byteLength('linha ção 1\r\nlinha 2', 'utf8'));
      assert.equal(response.json.document.name, 'nota.md');
      uploadResponses.push(normalizeVolatile(response.json));
    }
    assert.deepEqual(uploadResponses[1], uploadResponses[0], 'upload divergente (proxy × Express)');
    assert.deepEqual(uploadResponses[2], uploadResponses[0], 'upload divergente (Axum × Express)');
    assert.ok(
      readNamespace(backends[1].db, 'knowledge_docs').some((doc) => doc.name === 'nota.md'),
      'snapshot do Axum não contém o upload'
    );
    assert.ok(
      readNamespace(backends[2].db, 'knowledge_docs').some((doc) => doc.name === 'nota.md'),
      'snapshot lido pelo Axum não contém o upload'
    );
    const documentsOff = await fetchJson(offBase, '/api/v1/knowledge/documents', { headers: hOff });
    assert.ok(documentsOff.json.some((doc) => doc.name === 'nota.md'));
    const documentsOn = await fetchJson(axumBase, '/api/v1/knowledge/documents', { headers: hOn });
    assert.ok(documentsOn.json.some((doc) => doc.name === 'nota.md'));
    log('PASS /knowledge/upload multipart 201 idêntico nos 3 caminhos + snapshot/leitura');

    // ---------------- POST /knowledge/upload (JSON) ----------------
    const jsonUploads = [];
    for (const backend of backends) {
      const response = await fetchJson(backend.base, UPLOAD, {
        method: 'POST',
        headers: backend.headers,
        body: { name: '  json.txt  ', category: 'qa', content: 'texto json ção' },
      });
      expectStatus(response, 201, `${backend.label} POST /knowledge/upload JSON`);
      assert.equal(response.json.name, 'json.txt');
      assert.equal(response.json.category, 'qa');
      assert.equal(response.json.file_type, 'txt');
      jsonUploads.push(normalizeVolatile(response.json));
    }
    assert.deepEqual(jsonUploads[1], jsonUploads[0]);
    assert.deepEqual(jsonUploads[2], jsonUploads[0]);
    log('PASS /knowledge/upload JSON 201 idêntico nos 3 caminhos');

    // ---------------- POST /knowledge/index-folder ----------------
    const folderResponses = [];
    for (const backend of backends) {
      const response = await fetchJson(backend.base, INDEX_FOLDER, {
        method: 'POST',
        headers: backend.headers,
        body: { folder_path: relativeFolder, category: 'projeto' },
      });
      expectStatus(response, 200, `${backend.label} POST /knowledge/index-folder`);
      assert.deepEqual(response.json, {
        status: 'indexed',
        folder: relativeFolder,
        indexed_count: 2,
      });
      folderResponses.push(response.json);
    }
    assert.deepEqual(folderResponses[1], folderResponses[0]);
    assert.deepEqual(folderResponses[2], folderResponses[0]);
    const folderDocs = readNamespace(backends[1].db, 'knowledge_docs').filter((doc) =>
      String(doc.name).startsWith(relativeFolder)
    );
    assert.deepEqual(
      folderDocs.map((doc) => doc.name).sort(),
      [`${relativeFolder}/a.md`, `${relativeFolder}/b.json`]
    );
    log(`PASS /knowledge/index-folder 200 idêntico nos 3 caminhos (${relativeFolder})`);

    // ---------------- POST /remote/upload ----------------
    const payload = Buffer.alloc(4096);
    for (let index = 0; index < payload.length; index += 1) payload[index] = index % 256;
    const base64 = payload.toString('base64');
    const receiveDir = path.join(homeDir, 'Downloads', 'CalmonReceive', 'admin');
    const remoteResponses = [];
    for (const [index, backend] of backends.entries()) {
      const filename = `contrato-${index}.bin`;
      const response = await fetchJson(backend.base, REMOTE_UPLOAD, {
        method: 'POST',
        headers: backend.headers,
        body: { filename, content_base64: base64 },
      });
      expectStatus(response, 201, `${backend.label} POST /remote/upload`);
      assert.equal(response.json.ok, true);
      assert.equal(response.json.filename, filename);
      assert.equal(response.json.size_bytes, payload.length);
      assert.equal(response.json.path, path.join(receiveDir, filename));
      assert.deepEqual(fs.readFileSync(path.join(receiveDir, filename)), payload);
      // O nome é único por backend de propósito (não colide no mesmo home).
      remoteResponses.push({ ok: response.json.ok, size_bytes: response.json.size_bytes });
    }
    assert.deepEqual(remoteResponses[1], remoteResponses[0]);
    assert.deepEqual(remoteResponses[2], remoteResponses[0]);
    // Eventos do caminho proxy e do Axum direto (mesma ponte, mesmo alvo).
    const eventProxy = await waitForWsEvent(wsEvents, 'mobile_file_received');
    assert.equal(eventProxy.payload.filename, 'contrato-1.bin');
    assert.equal(eventProxy.payload.size_bytes, payload.length);
    const eventAxum = await waitForWsEvent(wsEvents, 'mobile_file_received');
    assert.equal(eventAxum.payload.filename, 'contrato-2.bin');
    assert.equal(eventAxum.payload.size_bytes, payload.length);
    log('PASS /remote/upload 201 idêntico + bytes no disco + 2 eventos WS');

    // ---------------- limites e erros ----------------
    const emptyMultipart = multipartBody('b', {});
    const boundaryMissing = await fetchRaw(offBase, UPLOAD, {
      method: 'POST',
      headers: { ...hOff, 'Content-Type': 'multipart/form-data' },
      body: emptyMultipart,
    });
    const boundaryMissingOn = await fetchRaw(onBase, UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'multipart/form-data' },
      body: emptyMultipart,
    });
    const boundaryMissingAxum = await fetchRaw(axumBase, UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'multipart/form-data' },
      body: emptyMultipart,
    });
    assert.equal(boundaryMissing.status, 400);
    assert.equal(boundaryMissingOn.status, 400);
    assert.equal(boundaryMissingAxum.status, 400);
    assert.deepEqual(
      JSON.parse(boundaryMissingAxum.buffer.toString()),
      JSON.parse(boundaryMissing.buffer.toString())
    );

    for (const backend of backends) {
      const empty = await fetchJsonBody(backend.base, UPLOAD, {
        method: 'POST',
        headers: { ...backend.headers, 'Content-Type': 'multipart/form-data; boundary=b' },
        body: multipartBody('b', {}),
      });
      expectStatus(empty, 400, `${backend.label} upload vazio`);
      assert.deepEqual(empty.json, {
        detail: 'Arquivo vazio ou formato de texto não legível para indexação.',
        code: 'api_error',
      });
      const noFolder = await fetchJson(backend.base, INDEX_FOLDER, {
        method: 'POST',
        headers: backend.headers,
        body: { folder_path: 'nao-existe-contrato' },
      });
      expectStatus(noFolder, 404, `${backend.label} index-folder inexistente`);
      assert.equal(noFolder.json.code, 'not_found');
      const escape = await fetchJson(backend.base, INDEX_FOLDER, {
        method: 'POST',
        headers: backend.headers,
        body: { folder_path: '../fora' },
      });
      expectStatus(escape, 400, `${backend.label} index-folder path guard`);
      const noContent = await fetchJson(backend.base, REMOTE_UPLOAD, {
        method: 'POST',
        headers: backend.headers,
        body: { filename: 'x.bin' },
      });
      expectStatus(noContent, 400, `${backend.label} remote/upload sem conteúdo`);
      assert.equal(noContent.json.code, 'api_error');
    }
    log('PASS 400 (upload vazio, path guard, base64 ausente) e 404 da pasta');

    // 413: multipart > 5 MB no upload e JSON > 2 MB no remote/upload.
    const oversized = Buffer.concat([
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="g.bin"\r\n\r\n'),
      Buffer.alloc(5 * 1024 * 1024, 0x78),
      Buffer.from('\r\n--b--\r\n'),
    ]);
    const largeAxum = await fetchRaw(axumBase, UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'multipart/form-data; boundary=b' },
      body: oversized,
    });
    assert.equal(largeAxum.status, 413);
    assert.deepEqual(JSON.parse(largeAxum.buffer.toString()), {
      detail: 'Arquivo excede o limite máximo de 5 MB.',
      code: 'api_error',
    });
    const largeOn = await fetchRaw(onBase, UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'multipart/form-data; boundary=b' },
      body: oversized,
    });
    assert.equal(largeOn.status, 413);
    let largeOff;
    try {
      largeOff = await fetchRaw(offBase, UPLOAD, {
        method: 'POST',
        headers: { ...hOff, 'Content-Type': 'multipart/form-data; boundary=b' },
        body: oversized,
      });
    } catch (error) {
      // O Express chama `req.destroy()` antes do 413: o cliente vê reset.
      largeOff = { status: 'network-reset', error: String(error?.cause?.code || error?.message) };
    }
    if (largeOff.status !== 'network-reset') {
      assert.equal(largeOff.status, 413);
    } else {
      log(`declarado: Express sem proxy derruba a conexão no 413 (${largeOff.error})`);
    }

    const largeJsonBody = JSON.stringify({ content_base64: 'A'.repeat(3 * 1024 * 1024) });
    const jsonOff = await fetchRaw(offBase, REMOTE_UPLOAD, {
      method: 'POST',
      headers: { ...hOff, 'Content-Type': 'application/json' },
      body: largeJsonBody,
    });
    const jsonOn = await fetchRaw(onBase, REMOTE_UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: largeJsonBody,
    });
    const jsonAxum = await fetchRaw(axumBase, REMOTE_UPLOAD, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: largeJsonBody,
    });
    for (const [label, response] of [
      ['Express sem proxy', jsonOff],
      ['Express com proxy', jsonOn],
      ['Axum direto', jsonAxum],
    ]) {
      assert.equal(response.status, 413, label);
      assert.deepEqual(JSON.parse(response.buffer.toString()), {
        error: 'Payload Too Large',
        detail: 'Corpo da requisição excede o limite desta rota.',
        code: 'payload_too_large',
        status: 413,
      });
    }
    log('PASS 413 do multipart (Axum/proxy) e do JSON 2 MB (3 caminhos)');

    // ---------------- 401 e 403 (CSRF cookie-only) ----------------
    for (const [method, route] of [
      ['POST', UPLOAD],
      ['POST', INDEX_FOLDER],
      ['POST', REMOTE_UPLOAD],
    ]) {
      for (const backend of backends) {
        const unauthenticated = await fetchJson(backend.base, route, { method, body: {} });
        expectStatus(unauthenticated, 401, `${backend.label} ${route} sem sessão`);
        assert.equal(unauthenticated.json.code, 'unauthorized');
      }
    }
    for (const backend of backends) {
      const cookie = backend === backends[0] ? sessionOff.cookie : sessionOn.cookie;
      for (const [route, body] of [
        [UPLOAD, { name: 'csrf.txt', content: 'x' }],
        [INDEX_FOLDER, { folder_path: relativeFolder }],
        [REMOTE_UPLOAD, { filename: 'csrf.bin', content_base64: 'QUJD' }],
      ]) {
        const forbidden = await fetchJson(backend.base, route, {
          method: 'POST',
          headers: { cookie },
          body,
        });
        expectStatus(forbidden, 403, `${backend.label} ${route} cookie sem CSRF`);
        assert.equal(forbidden.json.code, 'forbidden');
      }
    }
    log('PASS 401 sem sessão e 403 cookie-only sem CSRF nos 3 caminhos');

    // ---------------- rate limit 20/min do /remote/upload ----------------
    const rateOffSession = await localSession(offBase);
    const rateOnSession = await localSession(onBase);
    for (const [label, base, token] of [
      ['Express sem proxy', offBase, rateOffSession.token],
      ['Axum direto', axumBase, rateOnSession.token],
    ]) {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await fetchJson(base, REMOTE_UPLOAD, {
          method: 'POST',
          headers: { 'X-calmon-Session': token },
          body: {},
        });
        assert.equal(response.status, 400, `${label} tentativa ${attempt}`);
      }
      const refused = await fetchJson(base, REMOTE_UPLOAD, {
        method: 'POST',
        headers: { 'X-calmon-Session': token },
        body: {},
      });
      assert.equal(refused.status, 429, label);
      assert.equal(refused.json.code, 'rate_limited');
      assert.ok(
        String(refused.json.detail).startsWith(
          'Limite de requisições atingido em remote/upload. Tente novamente em '
        ),
        refused.json.detail
      );
    }
    log('PASS rate limit 20/min → 429 no 21º (Express e Axum)');

    // ---------------- rollback: Axum sem as flags ----------------
    const axumOff = spawnTracked('axum-sem-flags', binary, [], {
      cwd: ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: '',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    for (const [route, body] of [
      [UPLOAD, { name: 'x.txt', content: 'x' }],
      [INDEX_FOLDER, { folder_path: relativeFolder }],
      [REMOTE_UPLOAD, { filename: 'x.bin', content_base64: 'QUJD' }],
    ]) {
      const response = await fetchJson(axumOffBase, route, {
        method: 'POST',
        headers: hOn,
        body,
      });
      assert.equal(response.status, 404, `${route} sem flag deveria ser 404`);
    }
    log('PASS rollback: Axum sem as flags responde 404 nas 3 rotas');

    ws.close();
    await delay(250);
    const writerFailures = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-writer]') && line.includes('indisponível')
    );
    assert.deepEqual(writerFailures, [], 'o proxy caiu no 503 durante o contrato');

    log('PASS grupo binários/multipart completo (3 migradas; 5 binárias do briefing seguem adiadas, 8 no total)');
  } finally {
    await stopAll();
    for (const dir of [offDir, onDir, homeDir, fixtureRoot]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:binaries] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
