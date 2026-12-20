#!/usr/bin/env node
/**
 * Contrato único do domínio `notebooks` (11 rotas, Lote B da Fase 4).
 *
 * Migradas (leitura read-only do SQLite / ranking em memória):
 *   GET    /api/v1/notebooks/folders
 *   GET    /api/v1/notebooks/folders/:id/sources
 *   POST   /api/v1/notebooks/folders/:id/query
 *   GET    /api/v1/notebooks/folders/:id/deliverables
 * Migradas sob `CALMON_RUST_WRITES=notebooks` (o Axum as expõe no processo do
 * contrato; o comportamento completo fica em rust-writes-notebooks.mjs):
 *   POST   /api/v1/notebooks/folders
 *   DELETE /api/v1/notebooks/folders/:id
 *   POST   /api/v1/notebooks/folders/:id/sources
 *   POST   /api/v1/notebooks/folders/:id/sources/upload
 *   PATCH  /api/v1/notebooks/folders/:id/sources/:sourceId
 *   DELETE /api/v1/notebooks/folders/:id/sources/:sourceId
 *   POST   /api/v1/notebooks/folders/:id/deliverables
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 quando
 * aplicável. Nas migradas compara Express sem proxy × Express com proxy × Axum
 * direto (o Axum lê o SQLite do proxy); nas sob flag o Axum roda com a flag e o
 * 401 é comparado (o fluxo autenticado continua provado no Express). Só campos
 * voláteis são normalizados: ids aleatórios e timestamps.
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

const FOLDERS = '/api/v1/notebooks/folders';
const folderPath = (id) => `${FOLDERS}/${id}`;
const sourcesPath = (id) => `${folderPath(id)}/sources`;
const uploadPath = (id) => `${sourcesPath(id)}/upload`;
const sourcePath = (folderId, sourceId) => `${sourcesPath(folderId)}/${sourceId}`;
const queryPath = (id) => `${folderPath(id)}/query`;
const deliverablesPath = (id) => `${folderPath(id)}/deliverables`;

const children = [];

const log = (message) => console.log(`[contract:axum:notebooks] ${message}`);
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

function csrfFromCookie(cookie) {
  const match = /(?:^|;\s*)calmon_csrf=([^;]+)/.exec(cookie || '');
  return match ? decodeURIComponent(match[1]) : '';
}

const TS = '<ts>';
const normalizeFolder = (folder) => ({
  ...folder,
  id: '<folder-id>',
  created_at: TS,
  updated_at: TS,
});
const normalizeFolders = (value) => ({ folders: (value.folders ?? []).map(normalizeFolder) });
const normalizeSource = (source) => ({
  ...source,
  id: '<source-id>',
  folder_id: '<folder-id>',
  created_at: TS,
});
const normalizeSources = (value) => ({ sources: (value.sources ?? []).map(normalizeSource) });
const normalizeDeliverable = (deliverable) => ({
  ...deliverable,
  id: '<deliverable-id>',
  folder_id: '<folder-id>',
  created_at: TS,
});
const normalizeDeliverables = (value) => ({
  deliverables: (value.deliverables ?? []).map(normalizeDeliverable),
});
const normalizeQuery = (value) => ({
  ...value,
  citations: (value.citations ?? []).map((citation) => ({ ...citation, sourceId: '<source-id>' })),
});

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

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-notebooks-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-notebooks-on-'));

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
    // /livez não passa pelo proxy: nenhum aviso [axum-proxy] enquanto o Axum sobe.
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    // Axum depois do Express com proxy: ele lê o mesmo SQLite (já criado) e
    // valida as mesmas sessões gravadas pelo Node.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        // Expõe as escritas do domínio (o proxy segue sem a flag e a semeadura
        // continua no Express).
        CALMON_RUST_WRITES: 'notebooks',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // --- Semeadura idêntica nos dois Express (escritas continuam no Node) ---
    const seed = async (base, headers) => {
      const folder = await fetchJson(base, FOLDERS, {
        method: 'POST',
        headers,
        body: {
          name: 'Contrato Notebooks',
          color_hex: '#22c55e',
          icon: 'book',
          description: 'Semeadura do contrato',
        },
      });
      expectStatus(folder, 201, `seed POST folders (${base})`);
      const folderId = folder.json.folder.id;

      const content =
        'O descobrimento do Brasil aconteceu em 1500. A carta de Pero Vaz de Caminha registrou o fato.\n\nSegundo parágrafo sobre a frota de Cabral.';
      const source = await fetchJson(base, sourcesPath(folderId), {
        method: 'POST',
        headers,
        body: { title: 'Capítulo 1', source_type: 'texto', content, selected: true },
      });
      expectStatus(source, 201, `seed POST sources (${base})`);

      const draft = await fetchJson(base, sourcesPath(folderId), {
        method: 'POST',
        headers,
        body: {
          title: 'Rascunho',
          source_type: 'texto',
          content: 'Fonte não marcada não entra na consulta.',
          selected: false,
        },
      });
      expectStatus(draft, 201, `seed POST sources rascunho (${base})`);

      const deliverable = await fetchJson(base, deliverablesPath(folderId), {
        method: 'POST',
        headers,
        body: { kind: 'plano_aula', title: 'Plano do contrato' },
      });
      expectStatus(deliverable, 201, `seed POST deliverables (${base})`);

      return {
        folderId,
        sourceId: source.json.source.id,
        draftSourceId: draft.json.source.id,
        deliverableId: deliverable.json.deliverable.id,
      };
    };

    const seededOff = await seed(expressOffBase, hOff);
    const seededOn = await seed(expressOnBase, hOn);

    // --- Migradas: 200 autenticado nos 3 backends ---
    const foldersOff = await fetchJson(expressOffBase, FOLDERS, { headers: hOff });
    const foldersOn = await fetchJson(expressOnBase, FOLDERS, { headers: hOn });
    const foldersAxum = await fetchJson(axumBase, FOLDERS, { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', foldersOff],
      ['Express com proxy', foldersOn],
      ['Axum', foldersAxum],
    ]) {
      expectStatus(response, 200, `${label} GET folders`);
    }
    assert.deepEqual(normalizeFolders(foldersOn.json), normalizeFolders(foldersOff.json), 'folders divergente (proxy × Express)');
    assert.deepEqual(normalizeFolders(foldersAxum.json), normalizeFolders(foldersOff.json), 'folders divergente (Axum × Express)');
    log(`PASS GET ${FOLDERS} 200 → ${foldersOff.json.folders.length} pasta(s) (proxy e Axum idênticos)`);

    const sourcesOff = await fetchJson(expressOffBase, sourcesPath(seededOff.folderId), { headers: hOff });
    const sourcesOn = await fetchJson(expressOnBase, sourcesPath(seededOn.folderId), { headers: hOn });
    const sourcesAxum = await fetchJson(axumBase, sourcesPath(seededOn.folderId), { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', sourcesOff],
      ['Express com proxy', sourcesOn],
      ['Axum', sourcesAxum],
    ]) {
      expectStatus(response, 200, `${label} GET sources`);
    }
    assert.deepEqual(normalizeSources(sourcesOn.json), normalizeSources(sourcesOff.json), 'sources divergente (proxy × Express)');
    assert.deepEqual(normalizeSources(sourcesAxum.json), normalizeSources(sourcesOff.json), 'sources divergente (Axum × Express)');
    assert.deepEqual(
      sourcesOff.json.sources.map((source) => source.selected),
      [true, false],
      'selected deveria ser booleano e preservar 0/1'
    );
    log(`PASS GET sources 200 → 2 fontes (selected true/false preservado)`);

    const deliverablesOff = await fetchJson(expressOffBase, deliverablesPath(seededOff.folderId), { headers: hOff });
    const deliverablesOn = await fetchJson(expressOnBase, deliverablesPath(seededOn.folderId), { headers: hOn });
    const deliverablesAxum = await fetchJson(axumBase, deliverablesPath(seededOn.folderId), { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', deliverablesOff],
      ['Express com proxy', deliverablesOn],
      ['Axum', deliverablesAxum],
    ]) {
      expectStatus(response, 200, `${label} GET deliverables`);
    }
    assert.deepEqual(normalizeDeliverables(deliverablesOn.json), normalizeDeliverables(deliverablesOff.json), 'deliverables divergente (proxy × Express)');
    assert.deepEqual(normalizeDeliverables(deliverablesAxum.json), normalizeDeliverables(deliverablesOff.json), 'deliverables divergente (Axum × Express)');
    log(`PASS GET deliverables 200 → 1 entrega (proxy e Axum idênticos)`);

    const question = { question: 'descobrimento do Brasil' };
    const queryOff = await fetchJson(expressOffBase, queryPath(seededOff.folderId), { method: 'POST', headers: hOff, body: question });
    const queryOn = await fetchJson(expressOnBase, queryPath(seededOn.folderId), { method: 'POST', headers: hOn, body: question });
    const queryAxum = await fetchJson(axumBase, queryPath(seededOn.folderId), { method: 'POST', headers: hOn, body: question });
    for (const [label, response] of [
      ['Express sem proxy', queryOff],
      ['Express com proxy', queryOn],
      ['Axum', queryAxum],
    ]) {
      expectStatus(response, 200, `${label} POST query`);
    }
    assert.deepEqual(normalizeQuery(queryOn.json), normalizeQuery(queryOff.json), 'query divergente (proxy × Express)');
    assert.deepEqual(normalizeQuery(queryAxum.json), normalizeQuery(queryOff.json), 'query divergente (Axum × Express)');
    assert.ok(queryOff.json.citations.length > 0, 'query deveria citar a fonte selecionada');
    assert.ok(!queryOff.json.citations.some((citation) => citation.sourceTitle === 'Rascunho'), 'fonte não selecionada não pode ser citada');
    log(`PASS POST query 200 → ${queryOff.json.citations.length} citação(ões), rrfScore ${queryOff.json.citations[0].rrfScore} idêntico`);

    // --- Migradas: 401 sem credencial nos 3 backends ---
    for (const [label, route, method, body] of [
      ['GET folders', FOLDERS, 'GET'],
      ['GET sources', sourcesPath(seededOn.folderId), 'GET'],
      ['POST query', queryPath(seededOn.folderId), 'POST', question],
      ['GET deliverables', deliverablesPath(seededOn.folderId), 'GET'],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method, body });
      const on = await fetchJson(expressOnBase, route, { method, body });
      const axum = await fetchJson(axumBase, route, { method, body });
      expectStatus(off, 401, `Express sem proxy ${label}`);
      assert.equal(on.status, off.status, `proxy alterou o 401 de ${label}`);
      assert.equal(axum.status, off.status, `Axum respondeu ${axum.status} em ${label}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${label}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${label}`);
    }
    log('PASS 401 sem credencial nas 4 rotas migradas (Express off/on e Axum)');

    // --- Migradas: 400 de pergunta vazia (envelope {detail, code}) ---
    for (const [label, base, headers, folderId] of [
      ['Express sem proxy', expressOffBase, hOff, seededOff.folderId],
      ['Express com proxy', expressOnBase, hOn, seededOn.folderId],
      ['Axum', axumBase, hOn, seededOn.folderId],
    ]) {
      const response = await fetchJson(base, queryPath(folderId), {
        method: 'POST',
        headers,
        body: { question: '   ' },
      });
      expectStatus(response, 400, `${label} query vazia`);
      assert.deepEqual(response.json, { detail: 'Pergunta obrigatória.', code: 'NOTEBOOK_EMPTY_QUERY' }, label);
    }
    log('PASS POST query 400 → {detail, code} idêntico nos 3 backends');

    // --- Migradas: 403 cookie-only sem X-CSRF-Token ---
    const cookieNoCsrf = { cookie: sessionOff.cookie };
    const off403 = await fetchJson(expressOffBase, queryPath(seededOff.folderId), { method: 'POST', headers: cookieNoCsrf, body: question });
    const on403 = await fetchJson(expressOnBase, queryPath(seededOn.folderId), {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: question,
    });
    const axum403 = await fetchJson(axumBase, queryPath(seededOn.folderId), {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: question,
    });
    for (const [label, response] of [
      ['Express sem proxy', off403],
      ['Express com proxy', on403],
      ['Axum', axum403],
    ]) {
      expectStatus(response, 403, `${label} query cookie sem CSRF`);
      assert.deepEqual(
        response.json,
        {
          detail: 'Requisição bloqueada pela verificação de origem da sessão.',
          code: 'forbidden',
        },
        label
      );
    }
    log('PASS POST query 403 cookie-only sem CSRF → {detail} idêntico nos 3 backends');

    // --- Migradas: cookie + double-submit + Origin same-host passa nos 3 ---
    // No Axum direto simulamos o proxy repassando X-Forwarded-Host, que é o
    // host público usado na allowlist same-host (o Host direto é a porta interna).
    for (const [label, base, folderId, headers] of [
      [
        'Express sem proxy',
        expressOffBase,
        seededOff.folderId,
        {
          cookie: sessionOff.cookie,
          'X-CSRF-Token': csrfFromCookie(sessionOff.cookie),
          Origin: expressOffBase,
        },
      ],
      [
        'Express com proxy',
        expressOnBase,
        seededOn.folderId,
        {
          cookie: sessionOn.cookie,
          'X-CSRF-Token': csrfFromCookie(sessionOn.cookie),
          Origin: expressOnBase,
        },
      ],
      [
        'Axum',
        axumBase,
        seededOn.folderId,
        {
          cookie: sessionOn.cookie,
          'X-CSRF-Token': csrfFromCookie(sessionOn.cookie),
          Origin: expressOnBase,
          'X-Forwarded-Host': expressOnBase.replace('http://', ''),
        },
      ],
    ]) {
      const response = await fetchJson(base, queryPath(folderId), {
        method: 'POST',
        headers,
        body: question,
      });
      expectStatus(response, 200, `${label} query cookie+CSRF`);
    }
    log('PASS POST query 200 cookie + X-CSRF-Token + Origin same-host nos 3 backends');

    // --- Migradas: pasta inexistente devolve listas vazias (sem 404) ---
    for (const [label, route, base, headers] of [
      ['GET sources', sourcesPath('fld_inexistente'), expressOnBase, hOn],
      ['GET deliverables', deliverablesPath('fld_inexistente'), expressOnBase, hOn],
    ]) {
      const on = await fetchJson(base, route, { headers });
      const axum = await fetchJson(axumBase, route, { headers });
      expectStatus(on, 200, `Express ${label} inexistente`);
      assert.deepEqual(axum.json, on.json, `${label}: Axum × Express divergente para pasta inexistente`);
    }
    log('PASS pastas inexistentes → 200 com lista vazia (Axum × Express idênticos)');

    // --- Migradas sob flag: fronteira Axum 401 + 401 Express proxy on/off ---
    const flagWrites = [
      { label: 'POST folders', method: 'POST', route: FOLDERS, body: { name: 'X' } },
      { label: 'DELETE folder', method: 'DELETE', route: folderPath(seededOn.folderId) },
      { label: 'POST sources', method: 'POST', route: sourcesPath(seededOn.folderId), body: { title: 'X', content: 'Y' } },
      { label: 'POST upload', method: 'POST', route: uploadPath(seededOn.folderId), body: { filename: 'a.txt', base64: 'aGVsbG8=' } },
      { label: 'PATCH source', method: 'PATCH', route: sourcePath(seededOn.folderId, seededOn.sourceId), body: { selected: false } },
      { label: 'DELETE source', method: 'DELETE', route: sourcePath(seededOn.folderId, seededOn.draftSourceId) },
      { label: 'POST deliverables', method: 'POST', route: deliverablesPath(seededOn.folderId), body: { kind: 'quiz' } },
    ];
    for (const entry of flagWrites) {
      const off401 = await fetchJson(expressOffBase, entry.route, { method: entry.method, body: entry.body });
      const on401 = await fetchJson(expressOnBase, entry.route, { method: entry.method, body: entry.body });
      expectStatus(off401, 401, `${entry.label} sem credencial (Express)`);
      assert.deepEqual(on401.json, off401.json, `${entry.label}: 401 divergente (proxy × Express)`);

      // Sem credencial o Axum autentica antes do handler: prova que a rota
      // existe sob a flag sem disparar a escrita.
      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(axum, 401, `${entry.label} sem credencial (Axum)`);
      assert.deepEqual(axum.json, off401.json, `${entry.label}: 401 divergente (Axum × Express)`);
      log(`PASS ${entry.label} → 401 Express (on/off) · Axum 401 (migrada sob flag)`);
    }

    // --- Sob flag: sucesso autenticado continua no Express (on/off idênticos) ---
    // Os dois Express têm bancos separados, logo ids próprios: a rota pode
    // variar por instância (routeOff/routeOn).
    async function runBoth(entry) {
      const off = await fetchJson(expressOffBase, entry.routeOff ?? entry.route, {
        method: entry.method,
        headers: hOff,
        body: entry.body,
      });
      const on = await fetchJson(expressOnBase, entry.routeOn ?? entry.route, {
        method: entry.method,
        headers: hOn,
        body: entry.body,
      });
      return { off, on };
    }

    const createdFolder = await runBoth({
      method: 'POST',
      route: FOLDERS,
      body: { name: 'Pasta adiada', color_hex: '#f97316' },
    });
    expectStatus(createdFolder.off, 201, 'POST folders (Express)');
    assert.deepEqual(normalizeFolder(createdFolder.on.json.folder), normalizeFolder(createdFolder.off.json.folder), 'POST folders divergente');
    log('PASS POST folders 201 (Express on/off idênticos)');

    const extraSource = await runBoth({
      method: 'POST',
      routeOff: sourcesPath(seededOff.folderId),
      routeOn: sourcesPath(seededOn.folderId),
      body: { title: 'Fonte adiada', content: 'Conteúdo adiado', selected: true },
    });
    expectStatus(extraSource.off, 201, 'POST sources (Express)');
    assert.deepEqual(normalizeSource(extraSource.on.json.source), normalizeSource(extraSource.off.json.source), 'POST sources divergente');
    log('PASS POST sources 201 (Express on/off idênticos)');

    const upload = await runBoth({
      method: 'POST',
      routeOff: uploadPath(seededOff.folderId),
      routeOn: uploadPath(seededOn.folderId),
      body: { filename: 'nota.txt', base64: Buffer.from('conteúdo do upload').toString('base64') },
    });
    expectStatus(upload.off, 201, 'POST upload (Express)');
    assert.deepEqual(normalizeSource(upload.on.json.source), normalizeSource(upload.off.json.source), 'POST upload divergente');
    const emptyUpload = await runBoth({
      method: 'POST',
      routeOff: uploadPath(seededOff.folderId),
      routeOn: uploadPath(seededOn.folderId),
      body: { filename: 'vazio.txt', base64: '' },
    });
    expectStatus(emptyUpload.off, 400, 'POST upload vazio (Express)');
    assert.deepEqual(emptyUpload.on.json, emptyUpload.off.json, 'POST upload vazio divergente');
    assert.equal(emptyUpload.off.json.code, 'NOTEBOOK_EMPTY_UPLOAD');
    log('PASS POST upload → 201 e 400 NOTEBOOK_EMPTY_UPLOAD (Express on/off idênticos)');

    const patched = await runBoth({
      method: 'PATCH',
      routeOff: sourcePath(seededOff.folderId, seededOff.sourceId),
      routeOn: sourcePath(seededOn.folderId, seededOn.sourceId),
      body: { selected: false },
    });
    expectStatus(patched.off, 200, 'PATCH source (Express)');
    assert.deepEqual(patched.on.json, patched.off.json, 'PATCH source divergente');
    assert.deepEqual(patched.off.json, { updated: true, selected: false });
    log('PASS PATCH source 200 → {updated:true, selected:false} (Express on/off idênticos)');

    const deletedSource = await runBoth({
      method: 'DELETE',
      routeOff: sourcePath(seededOff.folderId, seededOff.draftSourceId),
      routeOn: sourcePath(seededOn.folderId, seededOn.draftSourceId),
    });
    expectStatus(deletedSource.off, 200, 'DELETE source (Express)');
    assert.deepEqual(deletedSource.on.json, deletedSource.off.json, 'DELETE source divergente');
    assert.deepEqual(deletedSource.off.json, { deleted: true });
    const deletedSourceAgain = await runBoth({
      method: 'DELETE',
      routeOff: sourcePath(seededOff.folderId, seededOff.draftSourceId),
      routeOn: sourcePath(seededOn.folderId, seededOn.draftSourceId),
    });
    expectStatus(deletedSourceAgain.off, 404, 'DELETE source inexistente (Express)');
    assert.deepEqual(deletedSourceAgain.on.json, deletedSourceAgain.off.json, 'DELETE source 404 divergente');
    assert.equal(deletedSourceAgain.off.json.code, 'NOTEBOOK_SOURCE_NOT_FOUND');
    log('PASS DELETE source → 200 {deleted:true} · 404 NOTEBOOK_SOURCE_NOT_FOUND (Express on/off idênticos)');

    const deliverable = await runBoth({
      method: 'POST',
      routeOff: deliverablesPath(seededOff.folderId),
      routeOn: deliverablesPath(seededOn.folderId),
      body: { kind: 'quiz', title: 'Quiz do contrato' },
    });
    expectStatus(deliverable.off, 201, 'POST deliverables (Express)');
    assert.deepEqual(normalizeDeliverable(deliverable.on.json.deliverable), normalizeDeliverable(deliverable.off.json.deliverable), 'POST deliverables divergente');
    log('PASS POST deliverables 201 (Express on/off idênticos)');

    const deletedFolder = await runBoth({
      method: 'DELETE',
      routeOff: folderPath(createdFolder.off.json.folder.id),
      routeOn: folderPath(createdFolder.on.json.folder.id),
    });
    expectStatus(deletedFolder.off, 200, 'DELETE folder (Express)');
    assert.deepEqual(deletedFolder.on.json, deletedFolder.off.json, 'DELETE folder divergente');
    assert.deepEqual(deletedFolder.off.json, { deleted: true });
    const deletedFolderAgain = await runBoth({
      method: 'DELETE',
      routeOff: folderPath(createdFolder.off.json.folder.id),
      routeOn: folderPath(createdFolder.on.json.folder.id),
    });
    expectStatus(deletedFolderAgain.off, 404, 'DELETE folder inexistente (Express)');
    assert.deepEqual(deletedFolderAgain.on.json, deletedFolderAgain.off.json, 'DELETE folder 404 divergente');
    assert.equal(deletedFolderAgain.off.json.code, 'NOTEBOOK_FOLDER_NOT_FOUND');
    log('PASS DELETE folder → 200 {deleted:true} · 404 NOTEBOOK_FOLDER_NOT_FOUND (Express on/off idênticos)');

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio notebooks completo (11 rotas: 4 leituras + 7 sob flag migradas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:notebooks] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
