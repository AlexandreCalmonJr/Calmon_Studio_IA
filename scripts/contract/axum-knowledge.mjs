#!/usr/bin/env node
/**
 * Contrato único do domínio `knowledge` (17 rotas, Lote G da Fase 4).
 *
 * Migradas (leitura):
 *   GET  /api/v1/knowledge/documents      (SQLite read-only)
 *   POST /api/v1/knowledge/search         (SQLite read-only)
 *   GET  /api/v1/brain/memories           (SQLite read-only)
 *   GET  /api/v1/assistants/federation    (estado do Node via headers)
 * Adiadas (estado em memória dos assistentes) e escritas cobertas por outros
 * contratos quando a flag está ligada:
 *   POST   /knowledge/upload          (migrada; contrato: axum-binaries.mjs)
 *   POST   /knowledge/index-folder    (migrada; contrato: axum-binaries.mjs)
 *   PUT    /assistants/peers/:id
 *   POST   /assistants/relay
 *   POST   /assistants/share-asset
 *   POST   /assistants/shared-assets/:id/accept
 * (as 7 escritas de dados são cobertas por rust-writes-knowledge.mjs quando a
 * flag está ligada; aqui, com a flag desligada, elas pertencem ao Express)
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 quando
 * aplicável. Nas migradas compara Express sem proxy × Express com proxy × Axum
 * direto; nas adiadas prova que o proxy não as intercepta (Express on/off
 * idênticos), que o Axum não as expõe (404/405) e que o guard CSRF do Express
 * bloqueia cookie-only sem X-CSRF-Token (403).
 *
 * Normalização declarada: timestamps de relógio de cada processo
 * (created_at/updated_at/indexed_at/last_seen_at/accepted_at) e ids aleatórios
 * `mem_<10 hex>`.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const DOCUMENTS = '/api/v1/knowledge/documents';
const SEARCH = '/api/v1/knowledge/search';
const MEMORIES = '/api/v1/brain/memories';
const FEDERATION = '/api/v1/assistants/federation';

const children = [];

const log = (message) => console.log(`[contract:axum:knowledge] ${message}`);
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Know';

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

function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

const VOLATILE_KEYS = new Set([
  'created_at',
  'updated_at',
  'indexed_at',
  'last_seen_at',
  'accepted_at',
]);
const GENERATED_MEM_ID = /\bmem_[0-9a-f]{10}\b/g;

function normalizeVolatile(value) {
  if (typeof value === 'string') return value.replace(GENERATED_MEM_ID, '<mem-id>');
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

/** Semeia os dois Express com o mesmo estado de knowledge/brain/assistentes. */
async function seed(baseUrl, auth) {
  const indexed = await fetchJson(baseUrl, '/api/v1/knowledge/index-text', {
    method: 'POST',
    headers: auth,
    body: {
      doc_name: 'arquitetura.md',
      category: 'projeto',
      content: 'Guia de orquestração multiagente do Calmon Studio.',
    },
  });
  expectStatus(indexed, 201, 'seed POST /knowledge/index-text');
  const second = await fetchJson(baseUrl, '/api/v1/knowledge/index-text', {
    method: 'POST',
    headers: auth,
    body: {
      doc_name: 'política.md',
      category: 'qa_guideline',
      content: 'Aprovação humana obrigatória para operações destrutivas.',
    },
  });
  expectStatus(second, 201, 'seed POST /knowledge/index-text (2)');

  const memory = await fetchJson(baseUrl, MEMORIES, {
    method: 'POST',
    headers: auth,
    body: {
      title: 'Receita de pão',
      content: 'farinha, água e sal',
      tags: ['casa', 'cozinha'],
      pinned: true,
      layer: 'household',
    },
  });
  expectStatus(memory, 201, 'seed POST /brain/memories');
  const secondMemory = await fetchJson(baseUrl, MEMORIES, {
    method: 'POST',
    headers: auth,
    body: {
      title: 'Estudo de Rust',
      content: 'ownership, borrow e lifetimes',
      tags: ['código'],
      layer: 'agent',
      agent_role: 'researcher',
      agent_name: 'Atlas',
    },
  });
  expectStatus(secondMemory, 201, 'seed POST /brain/memories (2)');
  return { memoryId: secondMemory.json.id };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-knowledge-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-knowledge-on-'));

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
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    await seed(expressOffBase, hOff);
    await seed(expressOnBase, hOn);

    // --- GET /knowledge/documents ---
    const offDocuments = await fetchJson(expressOffBase, DOCUMENTS, { headers: hOff });
    const onDocuments = await fetchJson(expressOnBase, DOCUMENTS, { headers: hOn });
    expectStatus(offDocuments, 200, `Express sem proxy ${DOCUMENTS}`);
    expectStatus(onDocuments, 200, `Express com proxy ${DOCUMENTS}`);
    const axumDocuments = await fetchJson(axumBase, DOCUMENTS, { headers: hOn });
    expectStatus(axumDocuments, 200, `Axum ${DOCUMENTS}`);
    assert.equal(offDocuments.json.length, 4, 'documentos semeados (2 default + 2 do contrato)');
    assert.deepEqual(normalizeVolatile(onDocuments.json), normalizeVolatile(offDocuments.json));
    assert.deepEqual(normalizeVolatile(axumDocuments.json), normalizeVolatile(offDocuments.json));
    log(`PASS ${DOCUMENTS} 200 → ${offDocuments.json.length} documentos`);

    // --- POST /knowledge/search ---
    for (const query of ['aprovação', 'ORQUESTRAÇÃO', 'inexistente']) {
      const off = await fetchJson(expressOffBase, SEARCH, {
        method: 'POST',
        headers: hOff,
        body: { query, limit: 10 },
      });
      const on = await fetchJson(expressOnBase, SEARCH, {
        method: 'POST',
        headers: hOn,
        body: { query, limit: 10 },
      });
      const axum = await fetchJson(axumBase, SEARCH, {
        method: 'POST',
        headers: hOn,
        body: { query, limit: 10 },
      });
      expectStatus(off, 200, `Express sem proxy ${SEARCH} ${query}`);
      expectStatus(on, 200, `Express com proxy ${SEARCH} ${query}`);
      expectStatus(axum, 200, `Axum ${SEARCH} ${query}`);
      assert.deepEqual(on.json, off.json, `busca divergente (proxy × Express) ${query}`);
      assert.deepEqual(axum.json, off.json, `busca divergente (Axum × Express) ${query}`);
    }
    log(`PASS ${SEARCH} 200 → resultados idênticos nos 3 backends`);

    // --- GET /brain/memories ---
    for (const query of ['', '?q=p%C3%A3o', '?layer=agent', '?pinned_only=true']) {
      const off = await fetchJson(expressOffBase, `${MEMORIES}${query}`, { headers: hOff });
      const on = await fetchJson(expressOnBase, `${MEMORIES}${query}`, { headers: hOn });
      const axum = await fetchJson(axumBase, `${MEMORIES}${query}`, { headers: hOn });
      expectStatus(off, 200, `Express sem proxy ${MEMORIES}${query}`);
      expectStatus(on, 200, `Express com proxy ${MEMORIES}${query}`);
      expectStatus(axum, 200, `Axum ${MEMORIES}${query}`);
      assert.deepEqual(
        normalizeVolatile(on.json),
        normalizeVolatile(off.json),
        `memórias divergentes (proxy × Express) ${query}`
      );
      assert.deepEqual(
        normalizeVolatile(axum.json),
        normalizeVolatile(off.json),
        `memórias divergentes (Axum × Express) ${query}`
      );
    }
    log(`PASS ${MEMORIES} 200 → hits/contadores idênticos nos 3 backends`);

    // --- GET /assistants/federation ---
    const offFederation = await fetchJson(expressOffBase, FEDERATION, { headers: hOff });
    const onFederation = await fetchJson(expressOnBase, FEDERATION, { headers: hOn });
    expectStatus(offFederation, 200, `Express sem proxy ${FEDERATION}`);
    expectStatus(onFederation, 200, `Express com proxy ${FEDERATION}`);
    const principal = offFederation.json.peers.find((peer) => peer.id === 'peer-principal');
    const axumFederation = await fetchJson(axumBase, FEDERATION, {
      headers: {
        ...hOn,
        'X-Calmon-Federation-Peers': headerSafeJson(offFederation.json.peers),
        'X-Calmon-Federation-Messages': headerSafeJson(offFederation.json.messages),
        'X-Calmon-Shared-Assets': headerSafeJson(offFederation.json.shared_assets),
        'X-Calmon-User-Profiles': headerSafeJson([
          ['admin', { assistantName: principal.assistant_name }],
        ]),
        'X-Calmon-Household-Memories': String(offFederation.json.household_memories_count),
      },
    });
    expectStatus(axumFederation, 200, `Axum ${FEDERATION}`);
    assert.deepEqual(
      normalizeVolatile(onFederation.json),
      normalizeVolatile(offFederation.json),
      'federation divergente (proxy × Express)'
    );
    assert.deepEqual(
      normalizeVolatile(axumFederation.json),
      normalizeVolatile(offFederation.json),
      'federation divergente (Axum × Express)'
    );
    assert.equal(offFederation.json.household_memories_count, 1);
    log(
      `PASS ${FEDERATION} 200 → ${offFederation.json.peers.length} peers, ` +
        `${offFederation.json.shared_assets.length} assets, casa ${offFederation.json.household_memories_count}`
    );

    // --- 401 sem credencial nas migradas ---
    for (const [method, route] of [
      ['GET', DOCUMENTS],
      ['POST', SEARCH],
      ['GET', MEMORIES],
      ['GET', FEDERATION],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) ${route}`);
    }
    log('PASS 401 nas 4 leituras migradas (Express off/on e Axum idênticos)');

    // --- Axum valida os headers internos da federation ---
    const axumInvalid = await fetchJson(axumBase, FEDERATION, {
      headers: { ...hOn, 'X-Calmon-Federation-Peers': '{nao-e-json' },
    });
    expectStatus(axumInvalid, 400, 'Axum header de peers inválido');
    assert.equal(axumInvalid.json.code, 'invalid_federation_peers_header');
    const axumMissing = await fetchJson(axumBase, FEDERATION, { headers: hOn });
    expectStatus(axumMissing, 503, 'Axum sem headers de federation');
    assert.equal(axumMissing.json.code, 'service_unavailable');

    // --- Rotas adiadas: fronteira 401/403/Axum ---
    const deferred = [
      { label: 'POST /knowledge/upload (sem flag)', method: 'POST', route: '/api/v1/knowledge/upload', body: { name: 'x.txt', content: 'x' }, axum: 404 },
      { label: 'POST /knowledge/index-folder (sem flag)', method: 'POST', route: '/api/v1/knowledge/index-folder', body: { folder_path: 'docs' }, axum: 404 },
      { label: 'PUT /assistants/peers/:id', method: 'PUT', route: '/api/v1/assistants/peers/peer-casa-maria', body: { shared_memory_enabled: false }, axum: 404 },
      { label: 'POST /assistants/relay', method: 'POST', route: '/api/v1/assistants/relay', body: { content: 'oi' }, axum: 404 },
      { label: 'POST /assistants/share-asset', method: 'POST', route: '/api/v1/assistants/share-asset', body: { asset_name: 'x' }, axum: 404 },
      { label: 'POST /assistants/shared-assets/:id/accept', method: 'POST', route: '/api/v1/assistants/shared-assets/share_seed_clara/accept', body: {}, axum: 404 },
    ];

    for (const entry of deferred) {
      const off401 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      const on401 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(off401, 401, `${entry.label} sem credencial (Express)`);
      assert.deepEqual(on401.json, off401.json, `${entry.label}: 401 divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        headers: hOn,
        body: entry.body,
      });
      assert.equal(
        axum.status,
        entry.axum,
        `${entry.label}: Axum deveria responder ${entry.axum}, veio ${axum.status}: ${axum.text}`
      );
      if (entry.axum === 404) assert.equal(axum.json.code, 'not_found', entry.label);

      const off403 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOff.cookie },
        body: entry.body,
      });
      const on403 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOn.cookie },
        body: entry.body,
      });
      expectStatus(off403, 403, `${entry.label} cookie sem CSRF (Express)`);
      assert.deepEqual(on403.json, off403.json, `${entry.label}: 403 divergente (proxy × Express)`);

      log(`PASS ${entry.label} → 401 Express (proxy on/off idênticos) · Axum ${entry.axum} (sem flag/adiada)`);
    }

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio knowledge completo (17 rotas: 4 leituras migradas, 9 escritas sob flag — 2 provadas sem flag, 2 adiadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:knowledge] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
