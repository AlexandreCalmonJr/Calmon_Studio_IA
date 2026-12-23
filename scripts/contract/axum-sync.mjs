#!/usr/bin/env node
/**
 * Contrato único do domínio `sync` (2 rotas, Lote J da Fase 4).
 *
 * Migradas:
 *   GET /api/v1/sync/delta?since=<ISO>  (leitura SQLite + estado do Node via headers internos)
 *   POST /api/v1/sync/delta             (merge em memória do Axum + eventos WS)
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 do guard CSRF
 * (cookie-only sem X-CSRF-Token) quando aplicável. Nas duas compara Express sem
 * proxy × Express com proxy × Axum direto, normalizando só `sync_cursor`
 * (relógio do processo). O merge em memória aparece no fallback do GET seguinte
 * nos dois runtimes (o POST pela proxy é atendido pelo Axum).
 *
 * Sobe 2 Express (diretórios SQLite separados, semeados igualmente; o Axum lê
 * o do proxy) + 1 Axum em portas livres e encerra todos no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const SYNC = '/api/v1/sync/delta';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

const children = [];

const log = (message) => console.log(`[contract:axum:sync] ${message}`);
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

/** `sync_cursor` é o relógio do processo e `updated_at` de agentes/skills é
 * gerado no boot de cada Express: únicos campos voláteis do GET. */
function normalizeSync(value) {
  if (Array.isArray(value)) return value.map(normalizeSync);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] =
        key === 'sync_cursor' ? '<cursor>' : key === 'updated_at' ? '<volatile>' : normalizeSync(inner);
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

/** Semeia as mesmas sessões/mensagens nos dois diretórios SQLite. */
function seedChatDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato sync',
    assistantName: 'calmon',
  });
  try {
    store.upsertChatSessionRecord({
      id: 'sess_contract_1',
      user_id: 'admin',
      title: 'Conversa do contrato',
      created_at: T1,
      updated_at: T1,
    });
    for (const [id, role, content, createdAt] of [
      ['msg_c1', 'user', 'pergunta do contrato', '2026-01-01T00:00:01.000Z'],
      ['msg_c2', 'assistant', 'resposta do contrato', '2026-01-01T00:00:02.000Z'],
    ]) {
      store.appendChatMessageRecord({
        id,
        session_id: 'sess_contract_1',
        user_id: 'admin',
        role,
        content,
        created_at: createdAt,
      });
    }
    store.upsertChatSessionRecord({
      id: 'sess_contract_2',
      user_id: 'admin',
      title: 'Outra conversa',
      pinned: true,
      created_at: T2,
      updated_at: T2,
    });
    // Sessão sem mensagens no banco: exercita o fallback de chatSessions.
    store.upsertChatSessionRecord({
      id: 'sess_fallback',
      user_id: 'admin',
      title: 'Fallback',
      created_at: T3,
      updated_at: T3,
    });
  } finally {
    store.close();
  }
}

/**
 * Reconstrói, a partir da resposta do Express, os headers que o proxy injeta,
 * para chamar o Axum direto e comparar o JSON.
 */
function stateHeadersFrom(expressJson) {
  const media = expressJson.media.map((item) =>
    item.has_data ? { ...item, data_url: 'presente-na-memoria' } : item
  );
  return {
    'X-Calmon-Agents-List': headerSafeJson(expressJson.agents),
    'X-Calmon-Skills-List': headerSafeJson(expressJson.skills),
    'X-Calmon-Media-Assets': headerSafeJson(media),
    'X-Calmon-Provider-Connectivity': headerSafeJson({
      ollama_connected: expressJson.desktop_ai.ollama_connected,
      gemini_connected: expressJson.desktop_ai.gemini_connected,
    }),
    'X-Calmon-Hybrid-Config': headerSafeJson({
      default_model: expressJson.desktop_ai.default_model,
    }),
    'X-Calmon-Paired-Devices': String(expressJson.paired_devices),
    'X-Calmon-Chat-Sessions': '{}',
  };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-sync-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-sync-on-'));

  try {
    seedChatDatabase(dataDirOff);
    seedChatDatabase(dataDirOn);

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

    // Axum depois do Express com proxy: ele lê o mesmo SQLite e valida a sessão.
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

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // --- GET /sync/delta: Express off × on (proxy → Axum) × Axum direto ---
    const offSync = await fetchJson(expressOffBase, SYNC, { headers: hOff });
    const onSync = await fetchJson(expressOnBase, SYNC, { headers: hOn });
    const axumSync = await fetchJson(axumBase, SYNC, {
      headers: { ...hOn, ...stateHeadersFrom(offSync.json) },
    });
    expectStatus(offSync, 200, `Express sem proxy ${SYNC}`);
    expectStatus(onSync, 200, `Express com proxy ${SYNC}`);
    expectStatus(axumSync, 200, `Axum ${SYNC}`);
    assert.equal(offSync.json.owner_user_id, 'admin');
    assert.equal(offSync.json.sessions.length, 3, 'sessões semeadas');
    assert.equal(offSync.json.sessions[0].session_id, 'sess_contract_2', 'pinned primeiro');
    const contract1 = offSync.json.sessions.find((session) => session.session_id === 'sess_contract_1');
    assert.equal(contract1.messages.length, 2);
    assert.equal(contract1.first_prompt, 'resposta do contrato');
    assert.equal(contract1.messages_count, 2);
    assert.equal(offSync.json.sqlite_ready, true);
    assert.deepEqual(normalizeSync(onSync.json), normalizeSync(offSync.json), 'sync divergente (proxy × Express)');
    assert.deepEqual(normalizeSync(axumSync.json), normalizeSync(offSync.json), 'sync divergente (Axum × Express)');
    log(
      `PASS GET ${SYNC} 200 → ${offSync.json.sessions.length} sessões, ` +
        `${offSync.json.agents.length} agentes, ${offSync.json.skills.length} skills`
    );

    // --- GET com since: só sessões com last_activity > since ---
    const since = T2;
    const offSince = await fetchJson(expressOffBase, `${SYNC}?since=${encodeURIComponent(since)}`, { headers: hOff });
    const onSince = await fetchJson(expressOnBase, `${SYNC}?since=${encodeURIComponent(since)}`, { headers: hOn });
    const axumSince = await fetchJson(axumBase, `${SYNC}?since=${encodeURIComponent(since)}`, {
      headers: { ...hOn, ...stateHeadersFrom(offSince.json) },
    });
    for (const [label, response] of [
      ['Express sem proxy', offSince],
      ['Express com proxy', onSince],
      ['Axum', axumSince],
    ]) {
      expectStatus(response, 200, `${label} ${SYNC}?since`);
    }
    assert.deepEqual(
      offSince.json.sessions.map((session) => session.session_id),
      ['sess_fallback']
    );
    assert.deepEqual(normalizeSync(onSince.json), normalizeSync(offSince.json), 'since divergente (proxy × Express)');
    assert.deepEqual(normalizeSync(axumSince.json), normalizeSync(offSince.json), 'since divergente (Axum × Express)');
    log(`PASS GET ${SYNC}?since → ${offSince.json.sessions.length} sessão após o corte`);

    // --- 401 sem credencial ---
    const off401 = await fetchJson(expressOffBase, SYNC);
    const on401 = await fetchJson(expressOnBase, SYNC);
    const axum401 = await fetchJson(axumBase, SYNC);
    expectStatus(off401, 401, `Express sem proxy ${SYNC}`);
    assert.deepEqual(on401.json, off401.json, `401 divergente (proxy × Express) em ${SYNC}`);
    assert.deepEqual(axum401.json, off401.json, `401 divergente (Axum × Express) em ${SYNC}`);
    log(`PASS 401 em ${SYNC} (Express off/on e Axum idênticos)`);

    // --- Axum valida os headers internos ---
    const axumInvalid = await fetchJson(axumBase, SYNC, {
      headers: { ...hOn, ...stateHeadersFrom(offSync.json), 'X-Calmon-Agents-List': '{nao-e-json' },
    });
    expectStatus(axumInvalid, 400, 'Axum header de agentes inválido');
    assert.equal(axumInvalid.json.code, 'invalid_agents_header');

    const axumMissing = await fetchJson(axumBase, SYNC, { headers: hOn });
    expectStatus(axumMissing, 503, 'Axum sem headers de estado');
    assert.equal(axumMissing.json.code, 'service_unavailable');

    // --- POST /sync/delta (migrada): merge em memória + eventos WS ---
    const postBody = {
      sessions: [
        {
          session_id: 'sess_fallback',
          title: 'Sincronizada do Mobile',
          first_prompt: 'oi do mobile',
          messages: [
            { id: 1, role: 'user', content: 'oi do mobile' },
            { id: 2, role: 'assistant', content: 'resposta do desktop' },
          ],
        },
      ],
      voice_calibration: { gain: 0.8 },
    };
    const offPost401 = await fetchJson(expressOffBase, SYNC, { method: 'POST', body: postBody });
    const onPost401 = await fetchJson(expressOnBase, SYNC, { method: 'POST', body: postBody });
    expectStatus(offPost401, 401, `POST ${SYNC} sem credencial (Express)`);
    assert.deepEqual(onPost401.json, offPost401.json, `POST ${SYNC}: 401 divergente (proxy × Express)`);

    const offPost = await fetchJson(expressOffBase, SYNC, { method: 'POST', headers: hOff, body: postBody });
    const onPost = await fetchJson(expressOnBase, SYNC, { method: 'POST', headers: hOn, body: postBody });
    expectStatus(offPost, 200, `POST ${SYNC} (Express sem proxy)`);
    expectStatus(onPost, 200, `POST ${SYNC} (Express com proxy)`);
    assert.deepEqual(normalizeSync(onPost.json), normalizeSync(offPost.json), `POST ${SYNC}: corpo divergente`);
    assert.equal(offPost.json.merged_sessions, 1);

    // Sessão nova e exclusiva do Axum direto: o POST anterior pela proxy já
    // mergeou `sess_fallback` no mesmo processo, e o merge só substitui com
    // MAIS mensagens (o segundo POST idêntico devolveria 0 nos dois runtimes).
    const axumPostBody = {
      sessions: [
        {
          session_id: 'sess_direta',
          title: 'Direta',
          messages: [{ id: 1, role: 'user', content: 'oi' }],
        },
      ],
    };
    const axumPost = await fetchJson(axumBase, SYNC, {
      method: 'POST',
      headers: hOn,
      body: axumPostBody,
    });
    expectStatus(axumPost, 200, `POST ${SYNC} no Axum`);
    assert.equal(axumPost.json.ok, true);
    assert.equal(axumPost.json.merged_sessions, 1, 'sessão nova mergeia');
    assert.equal(
      axumPost.json.sync_cursor.length,
      offPost.json.sync_cursor.length,
      'sync_cursor no formato ISO'
    );
    const axumPostAgain = await fetchJson(axumBase, SYNC, {
      method: 'POST',
      headers: hOn,
      body: axumPostBody,
    });
    assert.equal(axumPostAgain.json.merged_sessions, 0, 'merge idempotente por tamanho');

    const off403 = await fetchJson(expressOffBase, SYNC, {
      method: 'POST',
      headers: { cookie: sessionOff.cookie },
      body: postBody,
    });
    const on403 = await fetchJson(expressOnBase, SYNC, {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: postBody,
    });
    expectStatus(off403, 403, `POST ${SYNC} cookie sem CSRF (Express)`);
    assert.deepEqual(on403.json, off403.json, `POST ${SYNC}: 403 divergente (proxy × Express)`);
    log(`PASS POST ${SYNC} → 401/403/200 off/on idênticos · Axum mergeia e é idempotente`);

    // --- Fallback de chatSessions no GET seguinte (memória × SQLite) ---
    const offFallback = await fetchJson(expressOffBase, SYNC, { headers: hOff });
    const onFallback = await fetchJson(expressOnBase, SYNC, { headers: hOn });
    expectStatus(offFallback, 200, `GET ${SYNC} após POST (Express sem proxy)`);
    expectStatus(onFallback, 200, `GET ${SYNC} após POST (Express com proxy)`);
    const fallbackOff = offFallback.json.sessions.find((session) => session.session_id === 'sess_fallback');
    assert.equal(fallbackOff.messages.length, 2, 'fallback da memória no Express');
    // O merge do POST em sessão existente não atualiza first_prompt (só messages).
    assert.equal(fallbackOff.first_prompt, '');
    assert.deepEqual(
      normalizeSync(onFallback.json),
      normalizeSync(offFallback.json),
      'fallback do chatSessions divergente (proxy × Express)'
    );
    const axumFallback = await fetchJson(axumBase, SYNC, {
      headers: { ...hOn, ...stateHeadersFrom(offFallback.json) },
    });
    expectStatus(axumFallback, 200, `GET ${SYNC} após POST (Axum direto)`);
    assert.deepEqual(
      normalizeSync(axumFallback.json),
      normalizeSync(offFallback.json),
      'fallback do chatSessions divergente (Axum × Express)'
    );
    log(`PASS GET ${SYNC} fallback de chatSessions (memória do merge no Axum)`);

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio sync completo (2 rotas migradas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:sync] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
