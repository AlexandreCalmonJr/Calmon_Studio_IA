#!/usr/bin/env node
/**
 * Contrato único do domínio `intelligence` (3 rotas, Lote X da Fase 4).
 *
 * Migradas (leitura, estado do Node via headers internos do proxy):
 *   GET /api/v1/intelligence/productivity-roi     (requireAuth + admin)
 *   GET /api/v1/intelligence/tech-debt/:projectId  (requireAuth)
 *   GET /api/v1/intelligence/executive-report      (requireAuth)
 *
 * Para cada rota compara Express sem proxy × Express com proxy × Axum direto:
 * 200 autenticado (admin e, no relatório, também não-admin), 401 sem
 * credencial, 403 de papel no ROI, 404 de projeto inexistente e 400/503 dos
 * headers internos no Axum. Só timestamps são normalizados (ISO e pt-BR), como
 * o relatório executivo exige.
 *
 * O estado é semeado no SQLite de cada Express antes do boot (tarefas,
 * telemetria, projetos do workspace e arquivos da IDE): o Axum lê o SQLite do
 * Express com proxy para validar a sessão, e recebe o estado pelos headers que
 * o proxy injeta. `projeto-disco` declara `package.json`, que existe na raiz do
 * repositório: prova a varredura real do disco com o cwd do Node.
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

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T0 = '2026-01-01T00:00:00.000Z';
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';
const DEV_USERNAME = 'contrato-intel-dev';
const DEV_PASSWORD = 'Contract@Dev#2026';

const ROI = '/api/v1/intelligence/productivity-roi';
const TECH_DEBT = (id) => `/api/v1/intelligence/tech-debt/${encodeURIComponent(id)}`;
const REPORT = (query = '') => `/api/v1/intelligence/executive-report${query}`;

const SEEDED_PROJECTS = [
  {
    id: 'projeto-contrato',
    name: 'Projeto Contrato',
    type: 'web',
    mode: 'managed',
    path: '/workspace/contrato',
    description: 'Projeto semeado para o contrato de intelligence.',
    file_count: 0,
    files: [],
    updated_at: T0,
  },
  {
    id: 'projeto-disco',
    name: 'Projeto Disco',
    type: 'node',
    mode: 'managed',
    path: '/workspace/disco',
    file_count: 1,
    files: ['package.json'],
    updated_at: T0,
  },
];

const SEEDED_IDE_FILES = [
  {
    path: 'contrato.ts',
    language: 'typescript',
    content: '// comentário de contrato\nconst total = 1; // TODO revisar\n',
    updated_at: T0,
  },
];

const SEEDED_TELEMETRY = [
  {
    id: 'tel_1',
    task_id: 'task_contrato_1',
    agent_role: 'backend_developer',
    model_name: 'qwen-local',
    provider: 'ollama',
    status: 'success',
    duration_ms: 12,
    prompt_tokens: 1000,
    completion_tokens: 500,
    cost_usd: 0,
    created_at: T0,
  },
  {
    id: 'tel_2',
    task_id: 'task_contrato_2',
    agent_role: 'backend_developer',
    model_name: 'gemini',
    provider: 'gemini',
    status: 'success',
    duration_ms: 30,
    prompt_tokens: 200,
    completion_tokens: 100,
    cost_usd: 0.0123,
    created_at: T0,
  },
];

const children = [];

const log = (message) => console.log(`[contract:axum:intelligence] ${message}`);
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

/** Cria um usuário developer e devolve a sessão dele. */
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

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
const PT_BR_TIMESTAMP = /\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}/g;

/** Só timestamps variam entre processos (o resto tem de ser byte a byte). */
function normalize(value) {
  if (typeof value === 'string') {
    return value.replace(ISO_TIMESTAMP, '<ts>').replace(PT_BR_TIMESTAMP, '<ts>');
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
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

/** Semeia o estado que as 3 rotas leem, antes do boot de cada Express. */
function seedIntelligenceDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato intelligence',
    assistantName: 'calmon',
  });
  try {
    store.upsertTaskRecord({
      task_id: 'task_contrato_1',
      session_id: 'sess_contrato',
      user_prompt: 'tarefa concluída do contrato',
      status: 'completed',
      created_at: T0,
    });
    store.upsertTaskRecord({
      task_id: 'task_contrato_2',
      session_id: 'sess_contrato',
      user_prompt: 'tarefa pendente do contrato',
      status: 'pending',
      created_at: T0,
    });
    store.saveStateNamespace('telemetry_records', SEEDED_TELEMETRY);
    store.saveStateNamespace('workspace_projects', SEEDED_PROJECTS);
    store.saveStateNamespace('ide_files', SEEDED_IDE_FILES);
  } finally {
    store.close();
  }
}

/** Headers de estado exatamente como o proxy os projeta. */
function intelligenceHeaders(sessionToken, tasks) {
  return {
    'X-calmon-Session': sessionToken,
    'X-Calmon-Tasks-List': headerSafeJson(
      tasks.map((task) => ({ is_completed: task.is_completed, status: task.status }))
    ),
    'X-Calmon-Telemetry-Records': headerSafeJson(
      SEEDED_TELEMETRY.map((record) => ({
        provider: record.provider,
        prompt_tokens: record.prompt_tokens,
        completion_tokens: record.completion_tokens,
        cost_usd: record.cost_usd,
      }))
    ),
    'X-Calmon-Workspace-Projects': headerSafeJson(SEEDED_PROJECTS),
    'X-Calmon-Ide-Files': headerSafeJson(
      SEEDED_IDE_FILES.map((file) => ({
        content: typeof file?.content === 'string' ? file.content : null,
      }))
    ),
    'X-Calmon-Process-Cwd': headerSafeJson(ROOT),
    'X-Calmon-Local-Offset-Minutes': String(new Date().getTimezoneOffset()),
  };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-intel-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-intel-on-'));

  try {
    seedIntelligenceDatabase(dataDirOff);
    seedIntelligenceDatabase(dataDirOn);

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

    // Axum depois do Express com proxy: lê o mesmo SQLite (sessões incluídas).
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

    const devOff = await developerSession(expressOffBase, sessionOff.token, DEV_USERNAME);
    const devOn = await developerSession(expressOnBase, sessionOn.token, DEV_USERNAME);

    // `tasksList` real do Node: a mesma projeção que o proxy envia.
    const tasksOff = await fetchJson(expressOffBase, '/api/v1/tasks', { headers: hOff });
    expectStatus(tasksOff, 200, 'Express sem proxy GET /tasks');
    assert.equal(tasksOff.json.length, 2, 'tarefas semeadas');
    const axumHeaders = intelligenceHeaders(sessionOn.token, tasksOff.json);

    // ---------------- 200 autenticado: ROI (admin) ----------------
    const offRoi = await fetchJson(expressOffBase, ROI, { headers: hOff });
    const onRoi = await fetchJson(expressOnBase, ROI, { headers: hOn });
    const axumRoi = await fetchJson(axumBase, ROI, { headers: axumHeaders });
    for (const [label, response] of [
      ['Express sem proxy', offRoi],
      ['Express com proxy', onRoi],
      ['Axum', axumRoi],
    ]) {
      expectStatus(response, 200, `${label} ${ROI}`);
    }
    assert.equal(offRoi.json.total_tasks_completed, 1, 'tarefas concluídas');
    assert.equal(offRoi.json.local_inferences, 1, 'inferências locais');
    assert.equal(offRoi.json.total_inferences, 2, 'inferências');
    assert.deepEqual(normalize(onRoi.json), normalize(offRoi.json), 'ROI divergente (proxy × Express)');
    assert.deepEqual(normalize(axumRoi.json), normalize(offRoi.json), 'ROI divergente (Axum × Express)');
    log(`PASS ${ROI} 200 → ${JSON.stringify(normalize(offRoi.json))}`);

    // ---------------- 200 autenticado: tech-debt ----------------
    for (const [projectId, expectedSource] of [
      ['projeto-contrato', 'ide_store'],
      ['projeto-disco', 'workspace_files'],
    ]) {
      const route = TECH_DEBT(projectId);
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      const axum = await fetchJson(axumBase, route, { headers: axumHeaders });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${label} ${route}`);
      }
      assert.equal(off.json.source, expectedSource, `${projectId}: fonte do scan`);
      assert.deepEqual(normalize(on.json), normalize(off.json), `${projectId}: proxy × Express`);
      assert.deepEqual(normalize(axum.json), normalize(off.json), `${projectId}: Axum × Express`);
      log(`PASS ${route} 200 → source=${off.json.source} nota=${off.json.score} (${off.json.grade})`);
    }

    // ---------------- 200 autenticado: executive-report ----------------
    for (const [label, query, headers, devHeaders] of [
      ['admin/projeto padrão', '', hOff, null],
      ['admin/projeto explícito', '?project_id=projeto-disco', hOff, null],
    ]) {
      const route = REPORT(query);
      const off = await fetchJson(expressOffBase, route, { headers });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      const axum = await fetchJson(axumBase, route, { headers: axumHeaders });
      for (const [name, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${name} ${route}`);
      }
      assert.ok(off.json.markdown.includes('## 3. Uso e produtividade (visão global)'), label);
      assert.deepEqual(normalize(on.json), normalize(off.json), `${label}: proxy × Express`);
      assert.deepEqual(normalize(axum.json), normalize(off.json), `${label}: Axum × Express`);
      log(`PASS ${route} 200 → ${off.json.project_id} (${off.json.score}/100 ${off.json.grade})`);
    }

    // Relatório de não-admin: seção 3 sem os indicadores globais.
    const offReportDev = await fetchJson(expressOffBase, REPORT(), { headers: { 'X-calmon-Session': devOff } });
    const onReportDev = await fetchJson(expressOnBase, REPORT(), { headers: { 'X-calmon-Session': devOn } });
    const axumReportDev = await fetchJson(axumBase, REPORT(), {
      headers: { ...axumHeaders, 'X-calmon-Session': devOn },
    });
    for (const [label, response] of [
      ['Express sem proxy', offReportDev],
      ['Express com proxy', onReportDev],
      ['Axum', axumReportDev],
    ]) {
      expectStatus(response, 200, `${label} relatório de não-admin`);
    }
    assert.ok(
      offReportDev.json.markdown.includes(
        '- Indicadores globais de ROI disponíveis apenas para administradores.'
      ),
      'não-admin deveria esconder o ROI'
    );
    assert.deepEqual(normalize(onReportDev.json), normalize(offReportDev.json), 'relatório dev: proxy × Express');
    assert.deepEqual(normalize(axumReportDev.json), normalize(offReportDev.json), 'relatório dev: Axum × Express');
    log('PASS relatório executivo de não-admin (sem a seção global)');

    // ---------------- 401 sem credencial ----------------
    for (const route of [ROI, TECH_DEBT('projeto-contrato'), REPORT()]) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 401, `${label} ${route}`);
        assert.equal(response.json.code, 'unauthorized', `${label} ${route}`);
      }
      assert.deepEqual(on.json, off.json, `${route}: 401 proxy × Express`);
      assert.deepEqual(axum.json, off.json, `${route}: 401 Axum × Express`);
    }
    log('PASS 401 sem credencial nas 3 rotas (Express off/on e Axum idênticos)');

    // ---------------- 403 de papel (ROI só para admin) ----------------
    const off403 = await fetchJson(expressOffBase, ROI, { headers: { 'X-calmon-Session': devOff } });
    const on403 = await fetchJson(expressOnBase, ROI, { headers: { 'X-calmon-Session': devOn } });
    const axum403 = await fetchJson(axumBase, ROI, { headers: { 'X-calmon-Session': devOn } });
    for (const [label, response] of [
      ['Express sem proxy', off403],
      ['Express com proxy', on403],
      ['Axum', axum403],
    ]) {
      expectStatus(response, 403, `${label} ROI como developer`);
      assert.equal(response.json.code, 'forbidden', label);
    }
    assert.deepEqual(on403.json, off403.json, '403 proxy × Express');
    assert.deepEqual(axum403.json, off403.json, '403 Axum × Express');
    log('PASS 403 de papel no ROI (admin exigido)');

    // ---------------- 404 de projeto inexistente ----------------
    for (const route of [TECH_DEBT('nao-existe'), REPORT('?project_id=nao-existe')]) {
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      const axum = await fetchJson(axumBase, route, { headers: axumHeaders });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 404, `${label} ${route}`);
        assert.equal(response.json.error.code, 'project_not_found', label);
      }
      assert.deepEqual(on.json, off.json, `${route}: 404 proxy × Express`);
      assert.deepEqual(axum.json, off.json, `${route}: 404 Axum × Express`);
      log(`PASS ${route} 404 → ${off.text}`);
    }

    // ---------------- 400/503 dos headers internos (Axum direto) ----------------
    const missingTasks = { ...axumHeaders };
    delete missingTasks['X-Calmon-Tasks-List'];
    const noState = await fetchJson(axumBase, ROI, { headers: missingTasks });
    expectStatus(noState, 503, 'Axum ROI sem header de tarefas');
    assert.equal(noState.json.code, 'service_unavailable');

    const invalidTasks = await fetchJson(axumBase, ROI, {
      headers: { ...axumHeaders, 'X-Calmon-Tasks-List': '{nao-e-json' },
    });
    expectStatus(invalidTasks, 400, 'Axum ROI com tarefas inválidas');
    assert.equal(invalidTasks.json.code, 'invalid_tasks_list_header');

    const missingCwd = { ...axumHeaders };
    delete missingCwd['X-Calmon-Process-Cwd'];
    const noCwd = await fetchJson(axumBase, TECH_DEBT('projeto-disco'), { headers: missingCwd });
    expectStatus(noCwd, 503, 'Axum tech-debt sem cwd');
    assert.equal(noCwd.json.code, 'service_unavailable');

    const invalidProjects = await fetchJson(axumBase, TECH_DEBT('projeto-contrato'), {
      headers: { ...axumHeaders, 'X-Calmon-Workspace-Projects': '[1,2' },
    });
    expectStatus(invalidProjects, 400, 'Axum tech-debt com projetos inválidos');
    assert.equal(invalidProjects.json.code, 'invalid_workspace_projects_header');

    const invalidOffset = await fetchJson(axumBase, REPORT(), {
      headers: { ...axumHeaders, 'X-Calmon-Local-Offset-Minutes': 'abc' },
    });
    expectStatus(invalidOffset, 400, 'Axum relatório com offset inválido');
    assert.equal(invalidOffset.json.code, 'invalid_local_offset_header');

    const oversizedTasks = await fetchJson(axumBase, ROI, {
      headers: { ...axumHeaders, 'X-Calmon-Tasks-List': `["${'x'.repeat(33_000)}"]` },
    });
    expectStatus(oversizedTasks, 400, 'Axum ROI com tarefas acima do teto');
    assert.equal(oversizedTasks.json.code, 'invalid_tasks_list_header');
    log('PASS 400/503 dos headers internos (ausente, inválido e acima do teto)');

    // Prova de que todas as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio intelligence completo (3 rotas migradas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:intelligence] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
