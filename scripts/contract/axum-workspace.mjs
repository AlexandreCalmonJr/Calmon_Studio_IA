#!/usr/bin/env node
/**
 * Contrato único do domínio `workspace` (21 rotas, Lote E da Fase 4).
 *
 * As 21 rotas de `server/routes/workspaceRouter.ts` estão migradas para o
 * Axum (`src-rust/crates/calmon-api/src/routes/workspace.rs`).
 *
 * Migradas (leitura/estado do Node via headers internos):
 *   GET  /api/v1/workspace/projects
 *   GET  /api/v1/workspace/projects/:id/memory
 *   GET  /api/v1/workspace/projects/:id/git-history
 *   GET  /api/v1/workspace/projects/:id/preview
 *   GET  /api/v1/workspace/projects/:id/file
 *   GET  /api/v1/workspace/projects/:id/export-zip
 *   POST /api/v1/workspace/open-root
 *   POST /api/v1/workspace/projects/:id/open-folder
 *   POST /api/v1/workspace/projects/:id/open-code
 *   POST /api/v1/workspace/symbols
 *   GET  /api/v1/architecture/analyze
 *   GET  /api/v1/ide/workspace
 * Migradas sob `CALMON_RUST_WRITES=workspace` (o Axum as expõe no processo do
 * contrato; o comportamento completo fica em rust-writes-workspace.mjs):
 *   POST /api/v1/workspace/import
 *   POST /api/v1/workspace/projects/:id/memory
 *   POST /api/v1/workspace/projects/:id/files/write
 *   POST /api/v1/workspace/projects/:id/rollback
 *   POST /api/v1/workspace/projects/:id/dockerize
 *   POST /api/v1/ide/propose
 *   POST /api/v1/ide/apply
 *   POST /api/v1/ide/checkpoints/:id/restore
 *   DELETE /api/v1/workspace/projects/:id
 *
 * A tabela ALL_ROUTES é a fonte única da enumeração: `migrated: true` só para
 * rota provada aqui (401 do Axum idêntico ao Express). Para cada rota: 401 sem
 * credencial; as adiadas (se houver) provam que o proxy não as intercepta
 * (Express on/off idênticos), que o Axum não as expõe (404) e que o guard CSRF
 * do Express bloqueia cookie-only sem X-CSRF-Token (403). Nas leituras migradas
 * compara Express sem proxy × Express com proxy × Axum direto; no export-zip
 * compara as entradas e o conteúdo do ZIP (os bytes diferem entre o JSZip do
 * Node e o escritor armazenado do Rust). Só campos voláteis são normalizados:
 * ids gerados (proj_/chk_/pm_) e timestamps.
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
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const children = [];
const log = (message) => console.log(`[contract:axum:workspace] ${message}`);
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
  return { status: response.status, json, text };
}

/** GET binário (ZIP): mantém os bytes e os headers de download. */
async function fetchBinary(baseUrl, route, headers = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    disposition: response.headers.get('content-disposition'),
    buffer,
    text: buffer.toString('utf8'),
  };
}

/** Entradas de um ZIP (nome → conteúdo), lido com o mesmo `jszip` do Node. */
async function zipEntries(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const entries = {};
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    entries[name] = await entry.async('string');
  }
  return entries;
}

/** O README carrega o timestamp do processo: só ele é normalizado. */
function normalizeZip(entries) {
  return Object.fromEntries(
    Object.entries(entries)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, content]) => [
        name,
        name === 'README.calmon.md'
          ? content.replace(/Exportado em [^\n]+ pelo/, 'Exportado em <ts> pelo')
          : content,
      ])
  );
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-WS';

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

const GENERATED_IDS = /\b(proj_[a-z0-9_]+_[a-z0-9]+|chk_[0-9a-f]+|pm_\d+|inc_[0-9a-f]+)\b/g;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    return value.replace(GENERATED_IDS, '<generated-id>');
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        // `hash` do git-history é `checkpoint.id.slice(-7)` (sufixo aleatório).
        key === 'hash' && typeof item === 'string' ? '<hash>' : key,
        key === 'hash' && typeof item === 'string' ? '<hash>' : normalize(item),
      ])
    );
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

/** Lê os quatro namespaces de `persistWorkspace` direto do banco do proxy. */
function snapshotState(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const load = (namespace, fallback) => {
      const row = db
        .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
        .get(namespace);
      return row ? JSON.parse(row.payload_json) : fallback;
    };
    return {
      projects: load('workspace_projects', []),
      files: load('ide_files', []),
      checkpoints: load('ide_checkpoints', []),
      memories: load('project_memories', []),
    };
  } finally {
    db.close();
  }
}

/** Semeia os mesmos dados nos dois Express (bancos separados). */
async function seed(baseUrl, auth) {
  const imported = await fetchJson(baseUrl, '/api/v1/workspace/import', {
    method: 'POST',
    headers: auth,
    body: { folder_path: 'server' },
  });
  expectStatus(imported, 201, 'seed POST /workspace/import');
  const projectId = imported.json.id;

  const memory = await fetchJson(baseUrl, `/api/v1/workspace/projects/${projectId}/memory`, {
    method: 'POST',
    headers: auth,
    body: { texto: 'memória do contrato ção' },
  });
  expectStatus(memory, 201, 'seed POST memory');

  const written = await fetchJson(
    baseUrl,
    `/api/v1/workspace/projects/${projectId}/files/write`,
    {
      method: 'POST',
      headers: auth,
      body: { path: 'src/a.ts', content: 'const a = 1;', reason: 'contrato' },
    }
  );
  expectStatus(written, 200, 'seed POST files/write');

  const docker = await fetchJson(baseUrl, `/api/v1/workspace/projects/${projectId}/dockerize`, {
    method: 'POST',
    headers: auth,
  });
  expectStatus(docker, 200, 'seed POST dockerize');
  return projectId;
}

/**
 * As 21 rotas do domínio `workspace`, na mesma enumeração de
 * `src-rust/crates/calmon-api/src/routes/workspace.rs`.
 *
 * `migrated` só vira `true` quando a rota passa neste contrato (Axum expõe a
 * rota e responde o mesmo 401 do Express). Ids de path são placeholders: o 401
 * acontece antes do handler.
 */
const ALL_ROUTES = [
  { method: 'GET', route: '/api/v1/workspace/projects', migrated: true },
  { method: 'GET', route: '/api/v1/workspace/projects/proj_x/memory', migrated: true },
  { method: 'GET', route: '/api/v1/workspace/projects/proj_x/git-history', migrated: true },
  { method: 'GET', route: '/api/v1/workspace/projects/proj_x/preview', migrated: true },
  { method: 'GET', route: '/api/v1/workspace/projects/proj_x/file?path=server.ts', migrated: true },
  { method: 'GET', route: '/api/v1/workspace/projects/proj_x/export-zip', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/open-root', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/open-folder', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/open-code', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/symbols', migrated: true },
  { method: 'GET', route: '/api/v1/architecture/analyze', migrated: true },
  { method: 'GET', route: '/api/v1/ide/workspace', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/import', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/memory', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/files/write', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/rollback', migrated: true },
  { method: 'POST', route: '/api/v1/workspace/projects/proj_x/dockerize', migrated: true },
  { method: 'POST', route: '/api/v1/ide/propose', migrated: true },
  { method: 'POST', route: '/api/v1/ide/apply', migrated: true },
  { method: 'POST', route: '/api/v1/ide/checkpoints/chk_x/restore', migrated: true },
  { method: 'DELETE', route: '/api/v1/workspace/projects/proj_x', migrated: true },
];

async function main() {
  assert.equal(ALL_ROUTES.length, 21, 'o contrato precisa cobrir as 21 rotas do domínio');
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-workspace-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-workspace-on-'));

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
        // Expõe as escritas do domínio (o proxy segue sem a flag e mantém o
        // seed no Express); a semântica completa está em rust-writes-workspace.
        CALMON_RUST_WRITES: 'workspace',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    const projectOff = await seed(expressOffBase, hOff);
    const projectOn = await seed(expressOnBase, hOn);
    const snapshots = snapshotState(path.join(dataDirOn, 'brain.db'));
    const vault = await fetchJson(expressOffBase, '/api/v1/ide/workspace', { headers: hOff });
    expectStatus(vault, 200, 'seed GET /ide/workspace');

    const stateHeaders = {
      'X-Calmon-Workspace-Projects': headerSafeJson(snapshots.projects),
      'X-Calmon-Project-Memories': headerSafeJson(snapshots.memories),
      'X-Calmon-Ide-Files': headerSafeJson(snapshots.files),
      'X-Calmon-Ide-Checkpoints': headerSafeJson(snapshots.checkpoints),
      'X-Calmon-Vault-Locked': vault.json.vault_locked ? '1' : '0',
    };

    /**
     * Compara Express off × on × Axum direto (JSON ou texto). `route` pode ser
     * uma função do id do projeto de cada backend (os seeds têm ids distintos).
     */
    const compareRoute = async ({ label, method = 'GET', route, axumHeaders = {}, text = false }) => {
      const routeFor = (projectId) =>
        typeof route === 'function' ? route(projectId) : route;
      const off = await fetchJson(expressOffBase, routeFor(projectOff), {
        method,
        headers: hOff,
      });
      const on = await fetchJson(expressOnBase, routeFor(projectOn), {
        method,
        headers: hOn,
      });
      const axum = await fetchJson(axumBase, routeFor(projectOn), {
        method,
        headers: { ...hOn, ...axumHeaders },
      });
      expectStatus(off, 200, `Express sem proxy ${label}`);
      expectStatus(on, 200, `Express com proxy ${label}`);
      expectStatus(axum, 200, `Axum ${label}`);
      if (text) {
        assert.equal(normalize(on.json), normalize(off.json), `${label} divergente (proxy × Express)`);
        assert.equal(normalize(axum.json), normalize(off.json), `${label} divergente (Axum × Express)`);
      } else {
        assert.deepEqual(normalize(on.json), normalize(off.json), `${label} divergente (proxy × Express)`);
        assert.deepEqual(normalize(axum.json), normalize(off.json), `${label} divergente (Axum × Express)`);
      }
      log(`PASS ${label} 200 (Express off/on e Axum idênticos)`);
      return { off, on, axum };
    };

    await compareRoute({
      label: 'GET /workspace/projects',
      route: '/api/v1/workspace/projects',
      axumHeaders: { 'X-Calmon-Workspace-Projects': headerSafeJson(snapshots.projects) },
    });
    await compareRoute({
      label: 'GET /workspace/projects/:id/memory',
      route: (id) => `/api/v1/workspace/projects/${id}/memory`,
      axumHeaders: {
        'X-Calmon-Workspace-Projects': headerSafeJson(snapshots.projects),
        'X-Calmon-Project-Memories': headerSafeJson(snapshots.memories),
      },
    });
    await compareRoute({
      label: 'GET /workspace/projects/:id/git-history',
      route: (id) => `/api/v1/workspace/projects/${id}/git-history`,
      axumHeaders: { 'X-Calmon-Ide-Checkpoints': headerSafeJson(snapshots.checkpoints) },
    });
    await compareRoute({
      label: 'GET /workspace/projects/:id/preview',
      route: (id) => `/api/v1/workspace/projects/${id}/preview`,
      axumHeaders: { 'X-Calmon-Workspace-Projects': headerSafeJson(snapshots.projects) },
      text: true,
    });
    await compareRoute({
      label: 'POST /workspace/open-root',
      method: 'POST',
      route: '/api/v1/workspace/open-root',
    });
    await compareRoute({
      label: 'POST /workspace/projects/:id/open-folder',
      method: 'POST',
      route: (id) => `/api/v1/workspace/projects/${id}/open-folder`,
      axumHeaders: { 'X-Calmon-Workspace-Projects': headerSafeJson(snapshots.projects) },
    });
    await compareRoute({
      label: 'POST /workspace/projects/:id/open-code',
      method: 'POST',
      route: `/api/v1/workspace/projects/${projectOff}/open-code`,
    });
    await compareRoute({
      label: 'GET /ide/workspace',
      route: '/api/v1/ide/workspace',
      axumHeaders: {
        'X-Calmon-Ide-Files': headerSafeJson(snapshots.files),
        'X-Calmon-Ide-Checkpoints': headerSafeJson(snapshots.checkpoints),
        'X-Calmon-Vault-Locked': vault.json.vault_locked ? '1' : '0',
      },
    });

    // --- export-zip: ZIP binário; entradas e conteúdo devem bater ---
    const zipResponses = [
      ['Express sem proxy', expressOffBase, projectOff, hOff],
      ['Express com proxy', expressOnBase, projectOn, hOn],
      ['Axum', axumBase, projectOn, hOn],
    ];
    const zips = [];
    for (const [label, base, projectId, headers] of zipResponses) {
      const response = await fetchBinary(
        base,
        `/api/v1/workspace/projects/${projectId}/export-zip`,
        headers
      );
      expectStatus(response, 200, `GET export-zip ${label}`);
      assert.ok(
        String(response.contentType).startsWith('application/zip'),
        `${label}: content-type ${response.contentType}`
      );
      assert.ok(
        String(response.disposition).includes(`filename="${projectId}.zip"`),
        `${label}: content-disposition ${response.disposition}`
      );
      zips.push([label, normalizeZip(await zipEntries(response.buffer))]);
    }
    const [zipLabel, zipBase] = zips[0];
    for (const name of ['src/a.ts', 'Dockerfile', 'README.calmon.md']) {
      assert.ok(name in zipBase, `${zipLabel}: entrada ${name} ausente`);
    }
    for (const [label, entries] of zips.slice(1)) {
      assert.deepEqual(entries, zipBase, `export-zip divergente (${label} × ${zipLabel})`);
    }
    log('PASS GET /workspace/projects/:id/export-zip (entradas e conteúdo idênticos nos 3 backends)');

    // O projeto criado no seed aparece na leitura migrada.
    assert.equal(snapshots.projects[0].id, projectOn);

    // --- 401 sem credencial nas 21 rotas do domínio ---
    for (const { method, route, migrated } of ALL_ROUTES) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.equal(on.status, off.status, `proxy alterou o 401 de ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${method} ${route}`);
      if (migrated) {
        assert.equal(axum.status, off.status, `Axum respondeu ${axum.status} em ${method} ${route}`);
        assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${method} ${route}`);
      } else {
        expectStatus(axum, 404, `Axum ainda não expõe ${method} ${route}`);
        assert.equal(axum.json.code, 'not_found', `envelope do Axum em ${method} ${route}`);
      }
    }
    log(
      `PASS 401 nas ${ALL_ROUTES.filter((route) => route.migrated).length} rotas migradas (Express off/on e Axum idênticos)`
    );

    // --- Axum valida os headers internos ---
    const missing = await fetchJson(axumBase, '/api/v1/workspace/projects', { headers: hOn });
    expectStatus(missing, 503, 'Axum sem header de projetos');
    assert.equal(missing.json.code, 'service_unavailable');

    const invalid = await fetchJson(axumBase, '/api/v1/workspace/projects', {
      headers: { ...hOn, 'X-Calmon-Workspace-Projects': '{nao-e-json' },
    });
    expectStatus(invalid, 400, 'Axum header de projetos inválido');
    assert.equal(invalid.json.code, 'invalid_workspace_projects_header');

    const invalidVault = await fetchJson(axumBase, '/api/v1/ide/workspace', {
      headers: {
        ...hOn,
        'X-Calmon-Ide-Files': '[]',
        'X-Calmon-Ide-Checkpoints': '[]',
        'X-Calmon-Vault-Locked': 'sim',
      },
    });
    expectStatus(invalidVault, 400, 'Axum vault lock inválido');
    assert.equal(invalidVault.json.code, 'invalid_vault_locked_header');

    // --- rotas adiadas (hoje nenhuma): fronteira 401/403/Axum ---
    const deferred = ALL_ROUTES.filter((entry) => !entry.migrated);
    for (const entry of deferred) {
      const off401 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
      });
      const on401 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
      });
      expectStatus(off401, 401, `${entry.method} ${entry.route} sem credencial (Express)`);
      assert.deepEqual(
        on401.json,
        off401.json,
        `${entry.method} ${entry.route}: 401 divergente (proxy × Express)`
      );

      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        headers: hOn,
      });
      assert.equal(
        axum.status,
        404,
        `${entry.method} ${entry.route}: Axum deveria responder 404, veio ${axum.status}`
      );
      assert.equal(axum.json.code, 'not_found', entry.route);

      if (entry.method === 'POST') {
        const off403 = await fetchJson(expressOffBase, entry.route, {
          method: entry.method,
          headers: { cookie: sessionOff.cookie },
        });
        const on403 = await fetchJson(expressOnBase, entry.route, {
          method: entry.method,
          headers: { cookie: sessionOn.cookie },
        });
        expectStatus(off403, 403, `${entry.route} cookie sem CSRF (Express)`);
        assert.deepEqual(
          on403.json,
          off403.json,
          `${entry.route}: 403 divergente (proxy × Express)`
        );
      }
      log(`PASS ${entry.method} ${entry.route} → 401 Express (proxy on/off idênticos) · Axum 404 (adiada)`);
    }

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log(
      `PASS domínio workspace completo (${ALL_ROUTES.length} rotas: ${ALL_ROUTES.filter((route) => route.migrated).length} migradas, ${deferred.length} adiadas)`
    );
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:workspace] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
