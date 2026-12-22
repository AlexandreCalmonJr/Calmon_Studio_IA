#!/usr/bin/env node
/**
 * Contrato único do domínio `agents` (32 rotas, Lote N da Fase 4).
 *
 * Migradas (9 leituras):
 *   GET /agents/:role · /agents/:role/versions · /agent-routes ·
 *   /agents/:role/memories · /agents/:role/references ·
 *   /agents/:role/references/:referencePath · /agents/:role/history · /tools ·
 *   /agents/:role/package/export (ZIP armazenado)
 * Escritas migradas sob flag (6, provadas ligadas aqui e em
 * `rust-writes-agents.mjs`):
 *   POST/DELETE /agents/:role/memories(/:memoryId) · PUT/DELETE /agent-routes/:role ·
 *   POST /agents/apply-model-recommendations · POST /agents/:role/package/import
 * Migradas sob runtime (`CALMON_RUST_ASSISTANT_LOOP` + provedor):
 *   POST /agents/:role/playground · POST /agents/:role/task · POST /agents/:role/stream
 * O Axum principal sobe SEM runtime (as 3 respondem 404, como nas adiadas); o
 * `stream` é então provado numa instância Axum com o loop ligado e um provedor
 * OpenAI-compatible falso em localhost (SSE start/thinking/assistant/final,
 * 404 de papel, 400 sem prompt, 423 do Kill Switch e histórico gravado).
 * Adiadas (14): pacote/núcleo, CRUD do catálogo e provisão.
 *
 * Para cada rota: sucesso autenticado, 401 e erros relevantes. Nas migradas
 * compara Express sem proxy × Express com proxy × Axum direto (normalizando só
 * campos voláteis: timestamps ISO e ids `mem_<ms>`). Nas adiadas compara
 * Express off/on e exige que o Axum não as exponha (404/405).
 *
 * Sobe 2 Express (diretórios SQLite separados, semeados igualmente; o Axum lê o
 * do proxy) + 1 Axum em portas livres e encerra tudo no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';

const children = [];
const log = (message) => console.log(`[contract:axum:agents] ${message}`);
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

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body, raw } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json;
  try {
    json = JSON.parse(buffer.toString('utf8'));
  } catch {
    json = null;
  }
  return { status: response.status, json, text: buffer.toString('utf8'), buffer };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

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

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      if (typeof inner === 'string' && ISO.test(inner)) out[key] = '<ts>';
      else if (typeof inner === 'string' && /^mem_\d+$/.test(inner)) out[key] = '<mem>';
      else out[key] = normalize(inner);
    }
    return out;
  }
  if (typeof value === 'string' && ISO.test(value)) return '<ts>';
  if (typeof value === 'string' && /^mem_\d+$/.test(value)) return '<mem>';
  return value;
}

function same(label, left, right) {
  assert.deepEqual(normalize(right), normalize(left), `${label}: corpos divergentes`);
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

const SEED_AGENTS = [
  {
    role: 'tutor',
    name: 'Tutor',
    proper_name: 'Tutor',
    handle: '@tutor',
    category: 'studies',
    mission: 'ensinar',
    preferred_model: 'auto',
    routing_policy: 'auto_hybrid',
    installed_skills: ['s1'],
    updated_at: T1,
  },
  {
    role: 'outro',
    name: 'Outro',
    proper_name: 'Outro',
    handle: '@outro',
    mission: 'm',
    preferred_model: 'auto',
    installed_skills: [],
    updated_at: T1,
  },
];
const SEED_ROUTES = [
  {
    owner_user_id: 'admin',
    agent_role: 'tutor',
    key_id: 'k1',
    model: 'm1',
    key_label: 'Roteador Híbrido',
    provider: 'ollama',
    key_available: true,
    updated_at: T1,
  },
];
const SEED_MEMORIES = [
  [
    'admin\u0000tutor',
    [
      {
        id: 'mem_seed',
        title: 'nota',
        agent_role: 'tutor',
        owner_user_id: 'admin',
        created_at: T1,
        updated_at: T1,
      },
    ],
  ],
];
const SEED_VERSIONS = [
  ['tutor', [{ version: 1, saved_at: T1, summary: 'seed', snapshot: { role: 'tutor' } }]],
];

function seedDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato agents',
    assistantName: 'calmon',
  });
  try {
    store.saveStateNamespace('agents_list', SEED_AGENTS);
    store.saveStateNamespace('agent_routes', SEED_ROUTES);
    store.saveStateNamespace('agent_memories', SEED_MEMORIES);
    store.saveStateNamespace('agent_versions', SEED_VERSIONS);
    const db = store.getDatabaseHandle();
    db.exec(`
      INSERT INTO agent_references
        (id, owner_user_id, agent_role, skill_slug, path, title, when_to_load,
         content_markdown, content_hash, size_bytes, origin, created_at, updated_at)
      VALUES
        ('ref_guia','admin','tutor','','references/guia.md','Guia','quando precisar',
         '# Guia\\nTexto', 'sha256:guia', 12, 'user', '${T1}', '${T1}'),
        ('ref_outro','admin','tutor','','references/outro.md','Outro','sempre',
         'conteudo', 'sha256:outro', 8, 'user', '${T2}', '${T2}'),
        ('ref_beto','beto','tutor','','references/beto.md','Beto','nunca',
         'de outro dono', 'sha256:beto', 12, 'user', '${T1}', '${T1}');
      INSERT INTO agent_conversation_history
        (owner_user_id, agent_role, session_id, role, content, created_at)
      VALUES
        ('admin','tutor','s1','user','primeira pergunta','${T1}'),
        ('admin','tutor','s1','assistant','primeira resposta','${T2}'),
        ('admin','tutor','s2','user','outra sessão','${T1}'),
        ('beto','tutor','s1','user','de outro dono','${T1}');
    `);
  } finally {
    store.close();
  }
}

/** Headers que o proxy injeta, lidos direto do snapshot persistido. */
function stateHeadersFromDb(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const read = (namespace, fallback) => {
      const row = db
        .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
        .get(namespace);
      return row ? JSON.parse(row.payload_json) : fallback;
    };
    return {
      'X-Calmon-Agents-List': headerSafeJson(read('agents_list', [])),
      'X-Calmon-Agent-Versions': headerSafeJson(read('agent_versions', [])),
      'X-Calmon-Agent-Routes': headerSafeJson(read('agent_routes', [])),
      'X-Calmon-Agent-Memories': headerSafeJson(read('agent_memories', [])),
    };
  } finally {
    db.close();
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agents-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agents-on-'));
  try {
    seedDatabase(dataDirOff);
    seedDatabase(dataDirOn);

    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort, axumRuntimePort] = await freePorts(4);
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
      waitForHttp(`${expressOffBase}/livez`, 120_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 120_000, expressOnEntry),
    ]);

    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        // Expõe as escritas do domínio (o proxy segue sem a flag).
        CALMON_RUST_WRITES: 'agents',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    const dbOn = path.join(dataDirOn, 'brain.db');
    const axumHeaders = (extra = {}) => ({ ...hOn, ...stateHeadersFromDb(dbOn), ...extra });
    const triple = async (route, options = {}) => {
      const off = await fetchJson(expressOffBase, route, { headers: hOff, ...options });
      const on = await fetchJson(expressOnBase, route, { headers: hOn, ...options });
      const axum = await fetchJson(axumBase, route, {
        headers: axumHeaders(options.headers || {}),
        method: options.method,
        body: options.body,
      });
      return { off, on, axum };
    };

    // --- 8 leituras migradas: Express off × on (proxy) × Axum ---
    const reads = [
      ['GET', '/api/v1/agents/tutor'],
      ['GET', '/api/v1/agents/tutor/versions'],
      ['GET', '/api/v1/agents/sem-versao/versions'],
      ['GET', '/api/v1/agent-routes'],
      ['GET', '/api/v1/agents/tutor/memories'],
      ['GET', '/api/v1/agents/sem-memoria/memories'],
      ['GET', '/api/v1/agents/tutor/references'],
      ['GET', '/api/v1/agents/tutor/references/references%2Fguia.md'],
      ['GET', '/api/v1/agents/tutor/history?session_id=s1'],
      ['GET', '/api/v1/agents/tutor/history'],
      ['GET', '/api/v1/tools'],
    ];
    for (const [method, route] of reads) {
      const { off, on, axum } = await triple(route, { method });
      expectStatus(off, 200, `Express sem proxy ${route}`);
      expectStatus(on, 200, `Express com proxy ${route}`);
      expectStatus(axum, 200, `Axum ${route}`);
      same(`${route} (proxy × Express)`, off.json, on.json);
      same(`${route} (Axum × Express)`, off.json, axum.json);
      log(`PASS ${route} 200 × 3 backends`);
    }

    // Casos de erro das migradas.
    {
      const { off, on, axum } = await triple('/api/v1/agents/nao-existe');
      expectStatus(off, 404, 'Express 404 de agente');
      same('404 de agente (proxy × Express)', off.json, on.json);
      same('404 de agente (Axum × Express)', off.json, axum.json);
      assert.equal(off.json.code, 'not_found');
      log('PASS GET /agents/nao-existe → 404 × 3 (detail + code)');
    }
    {
      const { off, on, axum } = await triple(
        '/api/v1/agents/tutor/references/references%2Fnao.md'
      );
      expectStatus(off, 404, 'Express referência inexistente');
      same('referência 404 (proxy × Express)', off.json, on.json);
      same('referência 404 (Axum × Express)', off.json, axum.json);
      log('PASS GET referência inexistente → 404 × 3');
    }
    {
      const off = await fetchJson(expressOffBase, '/api/v1/agents/tutor/references/..%2Fx.md', {
        headers: hOff,
      });
      const axum = await fetchJson(axumBase, '/api/v1/agents/tutor/references/..%2Fx.md', {
        headers: axumHeaders(),
      });
      expectStatus(off, 400, 'Express path guard');
      expectStatus(axum, 400, 'Axum path guard');
      assert.equal(axum.json.code, 'api_error');
      assert.equal(axum.json.detail, off.json.detail);
      log('PASS path guard 400 (Express × Axum)');
    }

    // 401 sem credencial nas 8 migradas (Axum idêntico ao Express).
    for (const [, route] of reads) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);
      expectStatus(off, 401, `Express 401 ${route}`);
      same(`401 ${route} (proxy × Express)`, off.json, on.json);
      same(`401 ${route} (Axum × Express)`, off.json, axum.json);
    }
    log('PASS 401 nas 8 leituras migradas (Express off/on e Axum idênticos)');

    // Header interno inválido → 400 no Axum (o proxy sempre envia válido).
    {
      const response = await fetchJson(axumBase, '/api/v1/agents/tutor', {
        headers: axumHeaders({ 'X-Calmon-Agents-List': '{nao-e-json' }),
      });
      expectStatus(response, 400, 'Axum header inválido');
      assert.equal(response.json.code, 'invalid_agents_header');
      const missing = await fetchJson(axumBase, '/api/v1/agents/tutor', { headers: hOn });
      expectStatus(missing, 503, 'Axum sem header de estado');
      assert.equal(missing.json.code, 'service_unavailable');
      log('PASS header de estado inválido → 400 · ausente → 503');
    }

    // --- Adiadas: Express off/on idênticos; Axum não as expõe ---
    const deferredReads = [
      '/api/v1/agents',
      '/api/v1/agents/cores',
      '/api/v1/agents/tutor/core',
      '/api/v1/agents/tutor/package',
    ];
    for (const route of deferredReads) {
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      expectStatus(off, 200, `Express (adiada) ${route}`);
      expectStatus(on, 200, `Express proxy (adiada) ${route}`);
      same(`${route} (adiada, proxy × Express)`, off.json, on.json);
      const axum = await fetchJson(axumBase, route, { headers: axumHeaders() });
      assert.equal(axum.status, 404, `${route} deveria ser 404 no Axum, veio ${axum.status}`);
      log(`PASS ${route} → Express 200 off/on · Axum 404 (adiada)`);
    }
    {
      const route = '/api/v1/agents/tutor/package/export';
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      assert.equal(off.status, 200);
      assert.equal(on.status, 200);
      const axum = await fetchJson(axumBase, route, { headers: axumHeaders() });
      assert.equal(axum.status, 200, `Axum package/export: ${axum.status} ${axum.text.slice(0, 200)}`);
      assert.match(axum.buffer.subarray(0, 2).toString('latin1'), /^PK/, 'ZIP do Axum');
      log('PASS GET package/export (ZIP) → 200 off/on/Axum');
    }

    const deferred401 = [
      ['PUT', '/api/v1/agents/tutor/core'],
      ['POST', '/api/v1/agents'],
      ['PUT', '/api/v1/agents/tutor/config'],
      ['PUT', '/api/v1/agents/tutor/skills'],
      ['DELETE', '/api/v1/agents/nao-existe'],
      ['POST', '/api/v1/agents/tutor/rollback'],
      ['PUT', '/api/v1/agents/tutor/package'],
      ['POST', '/api/v1/agents/tutor/package/restore'],
      ['PUT', '/api/v1/agents/tutor/references/references%2Fguia.md'],
      ['DELETE', '/api/v1/agents/tutor/references/references%2Fguia.md'],
    ];
    for (const [method, route] of deferred401) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      expectStatus(off, 401, `Express 401 (adiada) ${method} ${route}`);
      same(`401 adiada ${method} ${route}`, off.json, on.json);
      const axum = await fetchJson(axumBase, route, { method, headers: axumHeaders() });
      assert.ok(
        [404, 405].includes(axum.status),
        `${method} ${route} deveria ser 404/405 no Axum, veio ${axum.status}`
      );
    }
    log(`PASS ${deferred401.length} rotas de pacote/catálogo adiadas → 401 off/on · Axum 404/405`);

    // Migradas sob runtime de IA: sem provedor o Axum não registra as rotas.
    for (const route of [
      '/api/v1/agents/tutor/playground',
      '/api/v1/agents/tutor/task',
      '/api/v1/agents/tutor/stream',
    ]) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST' });
      const on = await fetchJson(expressOnBase, route, { method: 'POST' });
      expectStatus(off, 401, `Express 401 (runtime) POST ${route}`);
      same(`401 runtime POST ${route}`, off.json, on.json);
      const axum = await fetchJson(axumBase, route, { method: 'POST', headers: axumHeaders() });
      expectStatus(axum, 404, `Axum POST ${route} sem runtime`);
    }
    log('PASS 3 rotas de IA sob runtime → 401 off/on · Axum 404 sem runtime');

    // --- Stream do agente sob `CALMON_RUST_ASSISTANT_LOOP` ---
    // Instância Axum própria (com o lease de escrita) apontando para um
    // provedor OpenAI-compatible falso em localhost: prova a rota SSE de ponta
    // a ponta sem depender de modelo real.
    {
      const provider = await startFakeProvider();
      // O catálogo do SQLite pode ter sido regravado pelo Express desde a
      // semeadura (provisão de pacotes): usa um papel que existe agora.
      const catalogDb = new DatabaseSync(path.join(dataDirOn, 'brain.db'), { readOnly: true });
      let agentRole;
      try {
        const row = catalogDb
          .prepare("SELECT payload_json FROM app_state_snapshots WHERE namespace = 'agents_list'")
          .get();
        const agents = row ? JSON.parse(row.payload_json) : [];
        agentRole = Array.isArray(agents) ? agents.find((agent) => agent?.role)?.role : undefined;
      } finally {
        catalogDb.close();
      }
      assert.ok(agentRole, 'agents_list vazio no SQLite do contrato');
      const missingRole = 'fantasma_inexistente';
      const axumRuntimeBase = `http://127.0.0.1:${axumRuntimePort}`;
      const axumRuntimeEntry = spawnTracked('axum-runtime', binary, [], {
        cwd: RUST_ROOT,
        env: {
          ...process.env,
          CALMON_AXUM_PORT: String(axumRuntimePort),
          SQLITE_DATA_DIR: dataDirOn,
          CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
          CALMON_RUST_WRITES: 'agents',
          CALMON_RUST_ASSISTANT_LOOP: '1',
          CALMON_ASSISTANT_BASE_URL: provider.url,
          CALMON_ASSISTANT_API_KEY: 'contract',
          CALMON_ASSISTANT_MODEL: 'contract-model',
          CALMON_ASSISTANT_MAX_STEPS: '2',
        },
      });
      try {
        await waitForHttp(`${axumRuntimeBase}/api/v1/system/update-check`, 30_000, axumRuntimeEntry);
        const runtimeHeaders = axumHeaders();

        const missing = await fetchJson(
          axumRuntimeBase,
          `/api/v1/agents/${missingRole}/stream`,
          {
            method: 'POST',
            headers: runtimeHeaders,
            body: { prompt: 'oi' },
          }
        );
        expectStatus(missing, 404, 'Axum stream de papel inexistente');
        assert.deepEqual(missing.json, {
          error_code: 'agent_not_found',
          detail: `Especialista "${missingRole}" não encontrado.`,
          agent_role: missingRole,
        });
        log('PASS stream de papel inexistente → 404 agent_not_found (sem abrir SSE)');

        const empty = await fetchJson(axumRuntimeBase, `/api/v1/agents/${agentRole}/stream`, {
          method: 'POST',
          headers: runtimeHeaders,
          body: {},
        });
        expectStatus(empty, 400, 'Axum stream sem prompt');
        assert.deepEqual(empty.json, {
          detail: 'Informe um comando ou pergunta para o especialista.',
        });
        log('PASS stream sem prompt → 400 com o detail do Express');

        const contained = await fetchJson(axumRuntimeBase, `/api/v1/agents/${agentRole}/stream`, {
          method: 'POST',
          headers: { ...runtimeHeaders, 'X-Calmon-Kill-Switch': '1' },
          body: { prompt: 'oi' },
        });
        expectStatus(contained, 423, 'Axum stream contido pelo Kill Switch');
        assert.deepEqual(contained.json, {
          detail: 'Kill Switch Global ativo: inferência de agente está contida.',
          code: 'kill_switch_active',
        });
        log('PASS stream com Kill Switch → 423 {detail, code}');

        const stream = await fetchJson(axumRuntimeBase, `/api/v1/agents/${agentRole}/stream`, {
          method: 'POST',
          headers: runtimeHeaders,
          body: { prompt: 'Explique X', session_id: 'sess_contract_stream' },
        });
        expectStatus(stream, 200, 'Axum stream sob runtime');
        const events = stream.text
          .split('\n\n')
          .filter((frame) => frame.startsWith('data: '))
          .map((frame) => JSON.parse(frame.slice('data: '.length)));
        const types = events.map((event) => event.type);
        assert.deepEqual(types.slice(0, 2), ['start', 'thinking']);
        assert.ok(types.includes('assistant'), `eventos: ${types.join(',')}`);
        assert.equal(types.at(-1), 'final', `eventos: ${types.join(',')}`);
        const final = events.at(-1);
        assert.equal(final.summary, 'Resposta do provedor falso.');
        assert.equal(final.agent_role, agentRole);
        assert.equal(final.session_id, 'sess_contract_stream');
        assert.equal(final.task.status, 'completed');
        assert.equal(final.task.final_summary, 'Resposta do provedor falso.');
        assert.ok(provider.requests.length >= 1, 'o provedor falso não foi chamado');

        const db = new DatabaseSync(path.join(dataDirOn, 'brain.db'), { readOnly: true });
        try {
          const rows = db
            .prepare(
              `SELECT role, content FROM agent_conversation_history
               WHERE owner_user_id = 'admin' AND agent_role = ? AND session_id = ?
               ORDER BY id`
            )
            .all(agentRole, 'sess_contract_stream');
          assert.deepEqual(
            rows.map((row) => row.role),
            ['user', 'assistant']
          );
          assert.equal(rows[0].content, 'Explique X');
          assert.equal(rows[1].content, 'Resposta do provedor falso.');
        } finally {
          db.close();
        }
        log(
          'PASS POST /agents/:role/stream sob runtime → SSE start/thinking/assistant/final e histórico gravado'
        );
      } finally {
        await stopTracked(axumRuntimeEntry);
        await new Promise((resolve) => provider.server.close(resolve));
      }
    }

    // --- Escritas sob flag: o Express atende e o Axum responde 401 sem credencial ---
    const memory = await fetchJson(expressOnBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: hOn,
      body: { title: 'memória do contrato' },
    });
    expectStatus(memory, 201, 'POST memories (flag off, Express)');
    assert.equal(memory.json.title, 'memória do contrato');
    const memoryId = memory.json.id;
    const memoryOff = await fetchJson(expressOffBase, '/api/v1/agents/tutor/memories', {
      method: 'POST',
      headers: hOff,
      body: { title: 'memória do contrato' },
    });
    expectStatus(memoryOff, 201, 'POST memories (flag off, Express off)');
    same('POST memories off/on', memoryOff.json, memory.json);

    const memoryList = await fetchJson(expressOnBase, '/api/v1/agents/tutor/memories', {
      headers: hOn,
    });
    assert.equal(memoryList.json[0].title, 'memória do contrato');
    const memoryDelete = await fetchJson(
      expressOnBase,
      `/api/v1/agents/tutor/memories/${memoryId}`,
      { method: 'DELETE', headers: hOn }
    );
    expectStatus(memoryDelete, 200, 'DELETE memories (flag off, Express)');

    const routePut = await fetchJson(expressOnBase, '/api/v1/agent-routes/tutor', {
      method: 'PUT',
      headers: hOn,
      body: { model: 'gpt-4.1-mini' },
    });
    expectStatus(routePut, 200, 'PUT agent-routes (flag off, Express)');
    assert.equal(routePut.json.provider, 'openai');
    const routeDelete = await fetchJson(expressOnBase, '/api/v1/agent-routes/tutor', {
      method: 'DELETE',
      headers: hOn,
    });
    expectStatus(routeDelete, 200, 'DELETE agent-routes (flag off, Express)');

    const applied = await fetchJson(
      expressOnBase,
      '/api/v1/agents/apply-model-recommendations',
      {
        method: 'POST',
        headers: hOn,
        body: { assignments: [{ role: 'tutor', model: 'modelo-recomendado' }] },
      }
    );
    expectStatus(applied, 200, 'POST apply-model-recommendations (flag off, Express)');
    assert.equal(applied.json.updated_count, 1);

    // Sem credencial o Axum autentica antes do handler: prova que as 6 rotas
    // existem sob a flag sem disparar a escrita.
    for (const [method, route, body] of [
      ['POST', '/api/v1/agents/tutor/memories', { title: 'x' }],
      ['DELETE', `/api/v1/agents/tutor/memories/${memoryId}`, undefined],
      ['PUT', '/api/v1/agent-routes/tutor', { model: 'x' }],
      ['DELETE', '/api/v1/agent-routes/tutor', undefined],
      ['POST', '/api/v1/agents/apply-model-recommendations', { assignments: [] }],
      ['POST', '/api/v1/agents/tutor/package/import', { base64: '' }],
    ]) {
      const axum = await fetchJson(axumBase, route, { method, body });
      expectStatus(axum, 401, `${method} ${route} sob flag (Axum)`);
    }
    log('PASS 6 escritas sob flag expostas no Axum (401 sem credencial)');

    // 403 do guard CSRF (cookie-only sem X-CSRF-Token) off/on.
    {
      const off = await fetchJson(expressOffBase, '/api/v1/agent-routes/tutor', {
        method: 'DELETE',
        headers: { cookie: sessionOff.cookie },
      });
      const on = await fetchJson(expressOnBase, '/api/v1/agent-routes/tutor', {
        method: 'DELETE',
        headers: { cookie: sessionOn.cookie },
      });
      expectStatus(off, 403, 'Express CSRF (adiada/escrita)');
      same('403 CSRF off/on', off.json, on.json);
      log('PASS 403 do guard CSRF (cookie sem X-CSRF-Token) off/on');
    }

    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) =>
      line.includes('[axum-proxy]')
    );
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');
    log('PASS domínio agents completo (32 rotas: 9 leituras + 6 sob flag + 3 sob runtime, stream provado com provedor falso; 14 adiadas documentadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:agents] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
