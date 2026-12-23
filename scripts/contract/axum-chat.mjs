#!/usr/bin/env node
/**
 * Contrato único do domínio `chat` (21 rotas, Lote O da Fase 4).
 *
 * Migradas (leitura/execução):
 *   GET /chat/sessions · GET /chat/sessions/:id · GET /chat/search
 *   GET /chat/sessions/:id/export · GET /tasks · GET /chat/preflight
 *   POST /chat/compare · GET /chat/runs · GET /chat/runs/stats
 *   GET /chat/runs/:runId · POST /chat/runs/:runId/sandbox
 *   POST /chat/runs/:runId/resume
 *   GET /chat/runs/:runId/artifacts/:artifactId/download
 * Migradas sob `CALMON_RUST_WRITES=chat`:
 *   PATCH/DELETE /chat/sessions/:id · POST /chat/sessions/:id/fork|branch
 * Migradas sob runtime (`CALMON_RUST_ASSISTANT_LOOP` + provedor injetado; a
 * instância principal deste contrato não configura o runtime, então nela o
 * Axum responde 404; uma instância dedicada com provedor falso prova as duas):
 *   POST /chat · POST /chat/stream
 * Adiadas (memória do Node é a fonte de `deleted`/`purged_count`):
 *   DELETE /tasks/:id · POST /tasks/purge
 *
 * Para cada rota migrada compara Express sem proxy × Express com proxy × Axum
 * direto (200 autenticado, 401 sem credencial e 404 quando aplicável). Nas
 * adiadas prova que o proxy não as intercepta (Axum 404/405) e que o 401 do
 * Express é idêntico off/on. Sobe 2 Express (SQLite separados) + 1 Axum em
 * portas livres e encerra tudo no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

const children = [];

const log = (message) => console.log(`[contract:axum:chat] ${message}`);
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
    signal: AbortSignal.timeout(10_000),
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

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

/**
 * Provedor OpenAI-compatible falso em porta efêmera (nada sai da máquina):
 * devolve uma rodada de texto em SSE e registra os corpos recebidos.
 */
function startFakeProvider() {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      requests.push(body);
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'Resposta do provedor falso.' } }],
        })}\n\n`
      );
      response.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`
      );
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        requests,
        url: `http://127.0.0.1:${server.address().port}/v1`,
      });
    });
  });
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
    // Preflight determinístico: sem chave, o Node e o Axum concordam em
    // `gemini_configured: false`.
    GEMINI_API_KEY: '',
    ...extra,
  };
}

const SEEDED_TASK = {
  task_id: 'task_contract_1',
  session_id: 'sess_contract_1',
  user_prompt: 'tarefa do contrato',
  status: 'completed',
  created_at: T1,
};

/** Semeia as mesmas sessões, mensagens e tarefas nos dois diretórios SQLite. */
function seedChatDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato chat',
    assistantName: 'calmon',
  });
  try {
    store.upsertChatSessionRecord({
      id: 'sess_contract_1',
      user_id: 'admin',
      title: 'Conversa do contrato',
      folder_id: 'folder_a',
      created_at: T1,
      updated_at: T1,
    });
    for (const [id, role, content, parent, createdAt] of [
      ['msg_c1', 'user', 'pergunta do contrato', null, '2026-01-01T00:00:01.000Z'],
      ['msg_c2', 'assistant', 'resposta do contrato', 'msg_c1', '2026-01-01T00:00:02.000Z'],
      ['msg_c3', 'assistant', 'ramo alternativo', 'msg_c1', '2026-01-01T00:00:03.000Z'],
    ]) {
      store.appendChatMessageRecord({
        id,
        session_id: 'sess_contract_1',
        user_id: 'admin',
        role,
        content,
        parent_message_id: parent,
        is_active_branch: id !== 'msg_c3',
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
    store.upsertChatSessionRecord({
      id: 'sess_other',
      user_id: 'beto',
      title: 'De outro dono',
      created_at: T3,
      updated_at: T3,
    });
    store.appendChatMessageRecord({
      id: 'msg_other',
      session_id: 'sess_other',
      user_id: 'beto',
      role: 'user',
      content: 'segredo do beto',
      created_at: '2026-01-03T00:00:01.000Z',
    });
    store.upsertTaskRecord(SEEDED_TASK);
  } finally {
    store.close();
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-chat-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-chat-on-'));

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
        // Expõe as escritas de sessão (o proxy segue sem a flag neste contrato).
        CALMON_RUST_WRITES: 'chat',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // --- 5 leituras migradas: Express off × on (proxy) × Axum direto ---
    const getOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions', { headers: hOff });
    const getOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions', { headers: hOn });
    const getAxum = await fetchJson(axumBase, '/api/v1/chat/sessions', { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', getOff],
      ['Express com proxy', getOn],
      ['Axum', getAxum],
    ]) {
      expectStatus(response, 200, `${label} GET /chat/sessions`);
    }
    assert.equal(getOff.json.length, 2, 'só as sessões do admin');
    assert.equal(getOff.json[0].session_id, 'sess_contract_2', 'pinned primeiro');
    assert.deepEqual(getOn.json, getOff.json, 'sessões divergentes (proxy × Express)');
    assert.deepEqual(getAxum.json, getOff.json, 'sessões divergentes (Axum × Express)');
    log('PASS GET /chat/sessions 200 × 3 backends');

    const pinnedOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions?pinned=1', { headers: hOff });
    const pinnedOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions?pinned=1', { headers: hOn });
    const pinnedAxum = await fetchJson(axumBase, '/api/v1/chat/sessions?pinned=1', { headers: hOn });
    assert.equal(pinnedOff.json.length, 1);
    assert.deepEqual(pinnedOn.json, pinnedOff.json);
    assert.deepEqual(pinnedAxum.json, pinnedOff.json);
    log('PASS GET /chat/sessions?pinned=1 (query preservada)');

    const detailOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions/sess_contract_1', {
      headers: hOff,
    });
    const detailOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions/sess_contract_1', {
      headers: hOn,
    });
    const detailAxum = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_contract_1', {
      headers: { ...hOn, 'X-Calmon-Chat-Tasks': JSON.stringify(detailOff.json.tasks) },
    });
    for (const [label, response] of [
      ['Express sem proxy', detailOff],
      ['Express com proxy', detailOn],
      ['Axum', detailAxum],
    ]) {
      expectStatus(response, 200, `${label} GET /chat/sessions/:id`);
    }
    assert.equal(detailOff.json.messages.length, 2);
    assert.equal(detailOff.json.messages[1].branch_count, 2);
    assert.equal(detailOff.json.tasks.length, 1, 'tasks da memória do Node');
    assert.deepEqual(detailOn.json, detailOff.json);
    assert.deepEqual(detailAxum.json, detailOff.json);
    log('PASS GET /chat/sessions/:id (tasks da memória via header)');

    const missingOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions/nada', { headers: hOff });
    const missingAxum = await fetchJson(axumBase, '/api/v1/chat/sessions/nada', {
      headers: { ...hOn, 'X-Calmon-Chat-Tasks': '[]' },
    });
    expectStatus(missingOff, 200, 'Express GET /chat/sessions/nada');
    assert.equal(missingOff.json.title, 'Nova conversa');
    assert.deepEqual(missingAxum.json, missingOff.json);
    log('PASS GET /chat/sessions/:id inexistente → default');

    const foreignOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions/sess_other', {
      headers: hOff,
    });
    const foreignOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions/sess_other', {
      headers: hOn,
    });
    const foreignAxum = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_other', {
      headers: { ...hOn, 'X-Calmon-Chat-Tasks': '[]' },
    });
    for (const [label, response] of [
      ['Express sem proxy', foreignOff],
      ['Express com proxy', foreignOn],
      ['Axum', foreignAxum],
    ]) {
      expectStatus(response, 404, `${label} sessão de outro dono`);
    }
    assert.deepEqual(foreignOn.json, foreignOff.json);
    assert.deepEqual(foreignAxum.json, foreignOff.json);
    log('PASS GET /chat/sessions/:id de outro dono → 404 (isolamento por dono)');

    const searchOff = await fetchJson(expressOffBase, '/api/v1/chat/search?query=contrato', {
      headers: hOff,
    });
    const searchOn = await fetchJson(expressOnBase, '/api/v1/chat/search?query=contrato', {
      headers: hOn,
    });
    const searchAxum = await fetchJson(axumBase, '/api/v1/chat/search?query=contrato', {
      headers: hOn,
    });
    assert.equal(searchOff.json.length, 2, '2 mensagens ativas com "contrato"');
    assert.deepEqual(searchOn.json, searchOff.json);
    assert.deepEqual(searchAxum.json, searchOff.json);
    log('PASS GET /chat/search (FTS5)');

    const exportOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions/sess_contract_1/export', {
      headers: hOff,
    });
    const exportOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions/sess_contract_1/export', {
      headers: hOn,
    });
    const exportAxum = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_contract_1/export', {
      headers: hOn,
    });
    assert.equal(exportOff.status, 200);
    assert.match(exportOff.contentType, /^text\/markdown/);
    assert.equal(exportOn.text, exportOff.text);
    assert.equal(exportAxum.text, exportOff.text);
    assert.match(exportAxum.contentType, /^text\/markdown/);
    const export404 = await fetchJson(expressOffBase, '/api/v1/chat/sessions/sess_other/export', {
      headers: hOff,
    });
    const export404Axum = await fetchJson(axumBase, '/api/v1/chat/sessions/sess_other/export', {
      headers: hOn,
    });
    assert.equal(export404.status, 404);
    assert.equal(export404.text, 'Sessão não encontrada.');
    assert.equal(export404Axum.status, 404);
    assert.equal(export404Axum.text, export404.text);
    log('PASS GET /chat/sessions/:id/export (Markdown e 404 texto puro)');

    const tasksOff = await fetchJson(expressOffBase, '/api/v1/tasks', { headers: hOff });
    const tasksOn = await fetchJson(expressOnBase, '/api/v1/tasks', { headers: hOn });
    const tasksAxum = await fetchJson(axumBase, '/api/v1/tasks', {
      headers: { ...hOn, 'X-Calmon-Tasks-List': JSON.stringify([SEEDED_TASK]) },
    });
    assert.equal(tasksOff.json.length, 1);
    assert.equal(tasksOff.json[0].is_completed, true);
    assert.deepEqual(tasksOn.json, tasksOff.json);
    assert.deepEqual(tasksAxum.json, tasksOff.json);
    log('PASS GET /tasks (tasksList da memória via header)');

    // --- leituras e execuções migradas sem estado: respostas idênticas ---
    const preflightOff = await fetchJson(expressOffBase, '/api/v1/chat/preflight', { headers: hOff });
    const preflightOn = await fetchJson(expressOnBase, '/api/v1/chat/preflight', { headers: hOn });
    const preflightAxum = await fetchJson(axumBase, '/api/v1/chat/preflight', { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', preflightOff],
      ['Express com proxy', preflightOn],
      ['Axum', preflightAxum],
    ]) {
      expectStatus(response, 200, `${label} /chat/preflight`);
    }
    assert.deepEqual(preflightOn.json, preflightOff.json, 'preflight divergente (proxy × Express)');
    // Diferença declarada: o Axum só conhece o runtime OpenAI-compatible e não
    // enxerga conectividade viva de Gemini/Ollama; o cofre é o mesmo SQLite.
    assert.equal(preflightAxum.json.gemini_configured, false);
    assert.equal(preflightAxum.json.ollama_connected, false);
    assert.equal(preflightAxum.json.external_providers_count, preflightOff.json.external_providers_count);
    assert.equal(preflightAxum.json.default_model, preflightOff.json.default_model);
    log('PASS GET /chat/preflight 200 × 3 backends (diferença declarada de provedores nativos)');

    for (const route of ['/api/v1/chat/runs', '/api/v1/chat/runs/stats']) {
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      const axum = await fetchJson(axumBase, route, { headers: hOn });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${label} ${route}`);
      }
      assert.deepEqual(on.json, off.json, `${route} divergente (proxy × Express)`);
      assert.deepEqual(axum.json, off.json, `${route} divergente (Axum × Express)`);
    }
    log('PASS runs e runs/stats 200 × 3 backends');

    for (const [method, route] of [
      ['GET', '/api/v1/chat/runs/run_x'],
      ['GET', '/api/v1/chat/runs/run_x/artifacts/art_x/download'],
      ['POST', '/api/v1/chat/runs/run_x/resume'],
    ]) {
      const options = method === 'POST' ? { method, headers: hOff, body: {} } : { headers: hOff };
      const off = await fetchJson(expressOffBase, route, options);
      const on = await fetchJson(expressOnBase, route, {
        ...options,
        headers: hOn,
      });
      const axum = await fetchJson(axumBase, route, { ...options, headers: hOn });
      expectStatus(off, 404, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `${method} ${route} divergente (proxy × Express)`);
      assert.deepEqual(axum.json, off.json, `${method} ${route} divergente (Axum × Express)`);
    }
    log('PASS 404 de run/artefato/retomada idêntico nos 3 backends');

    // --- 401 nas 21 rotas (Express off/on; Axum nas registradas) ---
    const readRoutes = [
      '/api/v1/chat/sessions',
      '/api/v1/chat/sessions/sess_contract_1',
      '/api/v1/chat/search?query=x',
      '/api/v1/chat/sessions/sess_contract_1/export',
      '/api/v1/tasks',
      '/api/v1/chat/preflight',
      '/api/v1/chat/runs',
      '/api/v1/chat/runs/stats',
      '/api/v1/chat/runs/run_x',
      '/api/v1/chat/runs/run_x/artifacts/art_x/download',
    ];
    for (const route of readRoutes) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      const axum = await fetchJson(axumBase, route);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }
    const writeRoutes = [
      ['POST', '/api/v1/chat/compare'],
      ['POST', '/api/v1/chat/runs/run_x/sandbox'],
      ['POST', '/api/v1/chat/runs/run_x/resume'],
      ['PATCH', '/api/v1/chat/sessions/sess_contract_1'],
      ['DELETE', '/api/v1/chat/sessions/sess_contract_1'],
      ['POST', '/api/v1/chat/sessions/sess_contract_1/fork'],
      ['POST', '/api/v1/chat/sessions/sess_contract_1/branch'],
    ];
    for (const [method, route] of writeRoutes) {
      const off = await fetchJson(expressOffBase, route, { method, body: {} });
      const on = await fetchJson(expressOnBase, route, { method, body: {} });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method, body: {} });
      assert.deepEqual(
        axum.json,
        off.json,
        `401 divergente (Axum × Express) em ${method} ${route}`
      );
    }
    // POST /chat e /chat/stream só existem com runtime de IA injetado; neste
    // contrato não há provedor, então o Axum não registra as rotas.
    for (const route of ['/api/v1/chat', '/api/v1/chat/stream']) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', body: {} });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', body: {} });
      expectStatus(off, 401, `Express sem proxy POST ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em POST ${route}`);
      const axum = await fetchJson(axumBase, route, { method: 'POST', body: {} });
      expectStatus(axum, 404, `Axum POST ${route} sem runtime`);
    }
    // Tasks: as mutações dependem da memória do Node e continuam no Express.
    for (const [method, route] of [
      ['DELETE', '/api/v1/tasks/task_contract_1'],
      ['POST', '/api/v1/tasks/purge'],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method, body: {} });
      const on = await fetchJson(expressOnBase, route, { method, body: {} });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${method} ${route}`);
      const axum = await fetchJson(axumBase, route, { method, body: {} });
      expectStatus(axum, 404, `Axum ${method} ${route} (adiada)`);
    }
    log('PASS 401 em 21 rotas (Express off/on) · Axum 404 só em POST /chat(/stream) sem runtime e tasks');

    // --- 403 do CSRF em escrita cookie-only (Express off/on) ---
    const csrfOff = await fetchJson(expressOffBase, '/api/v1/chat/sessions/sess_contract_1', {
      method: 'PATCH',
      headers: { cookie: sessionOff.cookie },
      body: { title: 'x' },
    });
    const csrfOn = await fetchJson(expressOnBase, '/api/v1/chat/sessions/sess_contract_1', {
      method: 'PATCH',
      headers: { cookie: sessionOn.cookie },
      body: { title: 'x' },
    });
    expectStatus(csrfOff, 403, 'Express PATCH cookie sem CSRF');
    assert.deepEqual(csrfOn.json, csrfOff.json, '403 CSRF divergente (proxy × Express)');
    log('PASS 403 do guard CSRF (cookie sem X-CSRF-Token)');

    // --- fronteira do sandbox de run inexistente (Express × Axum) ---
    const sandboxOff = await fetchJson(expressOffBase, '/api/v1/chat/runs/run_x/sandbox', {
      method: 'POST',
      headers: hOff,
      body: { command: 'git' },
    });
    const sandboxOn = await fetchJson(expressOnBase, '/api/v1/chat/runs/run_x/sandbox', {
      method: 'POST',
      headers: hOn,
      body: { command: 'git' },
    });
    const sandboxAxum = await fetchJson(axumBase, '/api/v1/chat/runs/run_x/sandbox', {
      method: 'POST',
      headers: hOn,
      body: { command: 'git' },
    });
    expectStatus(sandboxOff, 404, 'Express sandbox de run inexistente');
    assert.deepEqual(sandboxOn.json, sandboxOff.json);
    expectStatus(sandboxAxum, 404, 'Axum sandbox de run inexistente');
    assert.deepEqual(sandboxAxum.json, sandboxOff.json);
    log('PASS fronteira POST /chat/runs/:runId/sandbox (404 idêntico Express × Axum)');

    // --- instância Axum com runtime: POST /chat e POST /chat/stream ---
    // O chat.rs só registra as duas rotas com `CALMON_RUST_ASSISTANT_LOOP=1` e
    // provedor configurado; a instância principal acima (sem runtime) responde
    // 404 e esta prova que, com runtime, elas existem e respondem.
    {
      const provider = await startFakeProvider();
      const [runtimePort] = await freePorts(1);
      const runtimeBase = `http://127.0.0.1:${runtimePort}`;
      const runtimeEntry = spawnTracked('axum-runtime', binary, [], {
        cwd: RUST_ROOT,
        env: {
          ...process.env,
          CALMON_AXUM_PORT: String(runtimePort),
          SQLITE_DATA_DIR: dataDirOn,
          CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
          CALMON_RUST_WRITES: 'chat',
          CALMON_RUST_ASSISTANT_LOOP: '1',
          CALMON_ASSISTANT_BASE_URL: provider.url,
          CALMON_ASSISTANT_API_KEY: 'contract',
          CALMON_ASSISTANT_MODEL: 'contract-model',
          CALMON_ASSISTANT_MAX_STEPS: '2',
        },
      });
      try {
        await waitForHttp(`${runtimeBase}/api/v1/system/update-check`, 30_000, runtimeEntry);

        for (const route of ['/api/v1/chat', '/api/v1/chat/stream']) {
          const response = await fetchJson(runtimeBase, route, { method: 'POST' });
          expectStatus(response, 401, `Axum runtime POST ${route}`);
          const offAuth = await fetchJson(expressOffBase, route, { method: 'POST' });
          assert.deepEqual(response.json, offAuth.json, `401 runtime divergente em ${route}`);
        }
        log('PASS POST /chat e /chat/stream com runtime → 401 (não 404)');

        const sync = await fetchJson(runtimeBase, '/api/v1/chat', {
          method: 'POST',
          headers: hOn,
          body: { prompt: 'olá do contrato' },
        });
        expectStatus(sync, 200, 'Axum runtime POST /chat');
        assert.equal(sync.json.final_summary, 'Resposta do provedor falso.');
        assert.ok(sync.json.task_id, 'task_id do /chat');
        assert.ok(sync.json.session_id, 'session_id do /chat');
        assert.ok(sync.json.telemetry, 'telemetria do /chat');
        log('PASS POST /chat 200 → final_summary do provedor + telemetria');

        const stream = await fetchJson(runtimeBase, '/api/v1/chat/stream', {
          method: 'POST',
          headers: hOn,
          body: { prompt: 'stream do contrato' },
        });
        expectStatus(stream, 200, 'Axum runtime POST /chat/stream');
        assert.match(stream.contentType || '', /^text\/event-stream/, 'content-type do SSE');
        assert.ok(stream.text.includes('"type":"token"'), `SSE sem token: ${stream.text}`);
        assert.ok(stream.text.includes('Resposta do provedor falso.'), 'texto do provedor no SSE');
        assert.ok(stream.text.includes('"type":"done"'), `SSE sem done: ${stream.text}`);
        assert.ok(provider.requests.length >= 2, 'o runtime deveria ter chamado o provedor falso');
        log('PASS POST /chat/stream 200 → SSE com token, texto e done');

        const contained = await fetchJson(runtimeBase, '/api/v1/chat', {
          method: 'POST',
          headers: { ...hOn, 'X-Calmon-Kill-Switch': '1' },
          body: { prompt: 'contido' },
        });
        expectStatus(contained, 423, 'Axum runtime POST /chat com Kill Switch');
        assert.equal(contained.json.code, 'kill_switch_active');
        log('PASS POST /chat com Kill Switch → 423 {detail, code}');
      } finally {
        await stopTracked(runtimeEntry);
        provider.server.close();
      }
    }

    // Prova de que as chamadas proxied foram atendidas pelo Axum.
    await delay(250);
    const proxyWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(proxyWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio chat: 21 rotas (13 migradas + 4 sob flag + 2 sob runtime + 2 adiadas documentadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:chat] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
