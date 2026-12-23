#!/usr/bin/env node
/**
 * Contrato de rotas do domínio `presentations` (Express off × on × Axum).
 *
 * Cobre as 10 rotas de `server/routes/presentationsRouter.ts` mais a rota
 * binária que só existe no Axum (`POST /presentations/:id/export/file`):
 *
 *   GET    /presentations · GET /presentations/:id
 *   POST   /presentations · PUT/DELETE /presentations/:id
 *   POST   /presentations/:id/slides
 *   PATCH/DELETE /presentations/:id/slides/:slideId
 *   POST   /presentations/:id/ai-edit · POST /presentations/:id/export
 *   POST   /presentations/:id/export/file   (Axum; proxy do Express em CALMON_USE_AXUM)
 *
 * Para as rotas do Node compara Express sem proxy × Express com proxy (Axum
 * escritor) × Axum direto: mesmo status e mesmo JSON (ids `deck_`/`slide_` e
 * timestamps ISO normalizados). A rota binária prova a fronteira: Express sem
 * proxy responde 404 da API, Express com proxy e Axum devolvem o arquivo
 * (PPTX/PDF) e o 501 do PNG; 401 é idêntico nos três.
 *
 * Sobe 2 Express (SQLite separados) + 1 Axum em portas livres e encerra tudo no
 * finally. Nada de rede externa: `GEMINI_API_KEY` vazio força o template local
 * do export.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const DECK = '/api/v1/presentations/deck_seed';
const FILE_ROUTE = `${DECK}/export/file`;

const children = [];
const log = (message) => console.log(`[contract:axum:presentations] ${message}`);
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
    signal: AbortSignal.timeout(20_000),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, buffer, text: buffer.toString('utf8') };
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
  let json;
  try {
    json = JSON.parse(raw.text);
  } catch {
    json = raw.text;
  }
  return { status: raw.status, json, text: raw.text, headers: raw.headers, buffer: raw.buffer };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-P';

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
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DECK_ID = /^deck_[0-9a-f]{10}$/;
const SLIDE_ID = /^slide_[0-9a-f]{8}$/;
const ARTIFACT_ID = /^art_[0-9a-z]+$/;

/** Só o volátil entre processos: ids gerados e timestamps ISO. */
function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (DECK_ID.test(value)) return '<deck-id>';
    if (SLIDE_ID.test(value)) return '<slide-id>';
    if (ARTIFACT_ID.test(value)) return '<artifact-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function same(actual, expected, label) {
  assert.deepEqual(normalize(actual), normalize(expected), `${label}: respostas divergem`);
}

function seedNamespace(dbFile, namespace, payload) {
  const db = new DatabaseSync(dbFile);
  try {
    db.prepare(
      `INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json,
                                           updated_at = excluded.updated_at`
    ).run(namespace, JSON.stringify(payload), T1);
  } finally {
    db.close();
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
    // Export determinístico: sem chave a IA do Node não é chamada.
    GEMINI_API_KEY: '',
    ...extra,
  };
}

/** Deck semeado igual nos três backends (nenhuma op muta este deck). */
const SEEDED_DECKS = [
  {
    id: 'deck_seed',
    title: 'Deck do contrato',
    subtitle: 'subtítulo semeado',
    theme: 'Tema Semeado',
    slides: [
      { id: 'slide_seed_1', title: 'Um', bullets: ['a', 'b'], layout: 'titulo', notes: 'nota' },
      { id: 'slide_seed_2', title: 'Dois', bullets: [], layout: 'topicos' },
    ],
    createdAt: T1,
    updatedAt: T1,
  },
];

const PPTX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/**
 * Sequência autenticada idêntica em cada backend. Ela cria um deck próprio,
 * exercita todas as mutações sobre ele e o apaga no fim: o deck semeado (e a
 * listagem) volta ao estado inicial, então o próximo backend parte do mesmo.
 */
async function runSequence(call, headers, label) {
  const entries = [];
  const record = (name, response, status) => {
    expectStatus(response, status, `${label} ${name}`);
    entries.push({ name, status: response.status, json: normalize(response.json) });
    return response;
  };

  record('GET lista', await call('/api/v1/presentations', { headers }), 200);
  record('GET deck semeado', await call(DECK, { headers }), 200);
  record('GET deck ausente', await call('/api/v1/presentations/deck_nada', { headers }), 404);

  const created = record(
    'POST cria',
    await call('/api/v1/presentations', {
      method: 'POST',
      headers,
      body: { title: '  Contrato  ', subtitle: '  sub  ', theme: '' },
    }),
    201
  );
  const deckId = created.json.deck.id;
  const seededSlideId = created.json.deck.slides[0].id;
  assert.match(deckId, DECK_ID, `${label}: id do deck criado`);
  assert.equal(created.json.deck.title, 'Contrato');
  assert.equal(created.json.deck.subtitle, 'sub');
  assert.equal(created.json.deck.theme, 'Minimalista Claro · Inter / Inter Mono');

  record(
    'PUT atualiza',
    await call(`/api/v1/presentations/${deckId}`, {
      method: 'PUT',
      headers,
      body: { title: '  Renomeado  ', theme: '  Tema 2  ' },
    }),
    200
  );
  record(
    'PUT ausente',
    await call('/api/v1/presentations/deck_nada', {
      method: 'PUT',
      headers,
      body: { title: 'x' },
    }),
    404
  );

  const added = record(
    'POST slide',
    await call(`/api/v1/presentations/${deckId}/slides`, {
      method: 'POST',
      headers,
      body: { title: '  Novo  ', bullets: [' a ', '', 'b', 1, null], layout: 'metrica' },
    }),
    201
  );
  const slideId = added.json.slide.id;
  assert.match(slideId, SLIDE_ID, `${label}: id do slide criado`);
  record(
    'POST slide inválido',
    await call(`/api/v1/presentations/${deckId}/slides`, {
      method: 'POST',
      headers,
      body: { layout: 'invalido', title: '   ', bullets: 'nao-array' },
    }),
    201
  );

  record(
    'PATCH slide',
    await call(`/api/v1/presentations/${deckId}/slides/${slideId}`, {
      method: 'PATCH',
      headers,
      body: { title: '  Editado  ', notes: '  nota  ', layout: 'tabela' },
    }),
    200
  );
  record(
    'PATCH slide ausente',
    await call(`/api/v1/presentations/${deckId}/slides/slide_nada`, {
      method: 'PATCH',
      headers,
      body: { title: 'x' },
    }),
    404
  );

  record(
    'DELETE slide',
    await call(`/api/v1/presentations/${deckId}/slides/${slideId}`, {
      method: 'DELETE',
      headers,
    }),
    200
  );
  record(
    'DELETE slide repetido',
    await call(`/api/v1/presentations/${deckId}/slides/${slideId}`, {
      method: 'DELETE',
      headers,
    }),
    404
  );

  record(
    'ai-edit ausente',
    await call('/api/v1/presentations/deck_nada/ai-edit', {
      method: 'POST',
      headers,
      body: { instruction: 'ajuste' },
    }),
    404
  );
  record(
    'ai-edit sem instrução',
    await call(`${DECK}/ai-edit`, {
      method: 'POST',
      headers,
      body: { instruction: '   ' },
    }),
    400
  );

  const exported = record(
    'export pptx',
    await call(`${DECK}/export`, { method: 'POST', headers, body: { kind: 'pptx' } }),
    200
  );
  assert.equal(exported.json.artifact.kind, 'pptx');
  assert.equal(exported.json.artifact.title, 'Deck do contrato');
  const exportedPng = record(
    'export png',
    await call(`${DECK}/export`, { method: 'POST', headers, body: { kind: 'png' } }),
    200
  );
  assert.equal(exportedPng.json.artifact.kind, 'png');
  record(
    'export inválido',
    await call(`${DECK}/export`, { method: 'POST', headers, body: { kind: 'docx' } }),
    400
  );
  record(
    'export ausente',
    await call('/api/v1/presentations/deck_nada/export', {
      method: 'POST',
      headers,
      body: { kind: 'pptx' },
    }),
    404
  );

  record(
    'DELETE deck',
    await call(`/api/v1/presentations/${deckId}`, { method: 'DELETE', headers }),
    200
  );
  record(
    'DELETE deck repetido',
    await call(`/api/v1/presentations/${deckId}`, { method: 'DELETE', headers }),
    404
  );
  record('GET lista final', await call('/api/v1/presentations', { headers }), 200);

  // Sanidade da sequência: o seed continua lá e o deck criado sumiu.
  const finalList = entries.at(-1).json.decks;
  assert.equal(finalList.length, 1, `${label}: lista final deveria ter só o seed`);
  assert.equal(finalList[0].id, 'deck_seed', `${label}: seed preservado`);
  return entries;
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-presentations-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-presentations-on-'));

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
          CALMON_RUST_WRITES: 'presentations',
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
        CALMON_RUST_WRITES: 'presentations',
        CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    // Semeia o MESMO namespace depois do boot (os routers releem por request).
    for (const dataDir of [dataDirOff, dataDirOn]) {
      seedNamespace(path.join(dataDir, 'brain.db'), 'presentation_decks', SEEDED_DECKS);
    }

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // ---------- 401 sem credencial nas 11 rotas (inclui a binária) ----------
    const routes = [
      ['GET', '/api/v1/presentations'],
      ['GET', DECK],
      ['POST', '/api/v1/presentations'],
      ['PUT', DECK],
      ['DELETE', DECK],
      ['POST', `${DECK}/slides`],
      ['PATCH', `${DECK}/slides/slide_x`],
      ['DELETE', `${DECK}/slides/slide_x`],
      ['POST', `${DECK}/ai-edit`],
      ['POST', `${DECK}/export`],
      ['POST', FILE_ROUTE],
    ];
    for (const [method, route] of routes) {
      const options = method === 'GET' ? { method } : { method, body: {} };
      const off = await fetchJson(expressOffBase, route, options);
      const on = await fetchJson(expressOnBase, route, options);
      const axum = await fetchJson(axumBase, route, options);
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      same(on.json, off.json, `401 proxy × Express ${method} ${route}`);
      same(axum.json, off.json, `401 Axum × Express ${method} ${route}`);
    }
    log('PASS 401 nas 11 rotas (Express off/on e Axum idênticos)');

    // ---------- 403 do CSRF em cookie-only sem X-CSRF-Token ----------
    for (const [method, route] of routes.filter(([method]) => method !== 'GET')) {
      const off = await fetchJson(expressOffBase, route, {
        method,
        headers: { cookie: sessionOff.cookie },
        body: {},
      });
      const on = await fetchJson(expressOnBase, route, {
        method,
        headers: { cookie: sessionOn.cookie },
        body: {},
      });
      expectStatus(off, 403, `Express sem proxy CSRF ${method} ${route}`);
      same(on.json, off.json, `403 CSRF proxy × Express ${method} ${route}`);
    }
    log('PASS 403 do guard CSRF (cookie sem X-CSRF-Token) nas 10 escritas');

    // ---------- sequência autenticada nos 3 backends ----------
    const offSequence = await runSequence(
      (route, options) => fetchJson(expressOffBase, route, options),
      hOff,
      'Express sem proxy'
    );
    const onSequence = await runSequence(
      (route, options) => fetchJson(expressOnBase, route, options),
      hOn,
      'Express com proxy (Axum)'
    );
    const axumSequence = await runSequence(
      (route, options) => fetchJson(axumBase, route, options),
      hOn,
      'Axum direto'
    );
    assert.equal(onSequence.length, offSequence.length);
    assert.equal(axumSequence.length, offSequence.length);
    for (let index = 0; index < offSequence.length; index += 1) {
      const expected = offSequence[index];
      for (const [label, actual] of [
        ['proxy', onSequence[index]],
        ['Axum', axumSequence[index]],
      ]) {
        assert.equal(actual.name, expected.name, `${label}#${index}: etapa divergente`);
        assert.equal(actual.status, expected.status, `${label}#${index} ${expected.name}`);
        assert.deepEqual(
          actual.json,
          expected.json,
          `${label}#${index} ${expected.name}: respostas divergem`
        );
      }
    }
    log(`PASS sequência de ${offSequence.length} etapas idêntica nos 3 backends`);

    // ---------- export/file: rota só do Axum ----------
    // Express sem proxy: 404 padrão da API (a rota não existe no Node).
    const offFile = await fetchJson(expressOffBase, FILE_ROUTE, {
      method: 'POST',
      headers: hOff,
      body: { kind: 'pptx' },
    });
    expectStatus(offFile, 404, 'Express sem proxy POST export/file');
    assert.equal(offFile.json.code, 'not_found');
    assert.equal(offFile.json.error, 'Not Found');

    // Express com proxy × Axum: mesmo arquivo binário e headers.
    const onFile = await fetchRaw(expressOnBase, FILE_ROUTE, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pptx' }),
    });
    const axumFile = await fetchRaw(axumBase, FILE_ROUTE, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pptx' }),
    });
    for (const [label, response] of [
      ['Express com proxy', onFile],
      ['Axum', axumFile],
    ]) {
      assert.equal(response.status, 200, `${label} export/file pptx`);
      assert.equal(response.headers.get('content-type'), PPTX_CONTENT_TYPE, label);
      assert.match(
        response.headers.get('content-disposition') || '',
        /^attachment; filename="deck-do-contrato-pptx\.pptx"$/,
        label
      );
      assert.equal(response.buffer.subarray(0, 2).toString(), 'PK', `${label}: PPTX é ZIP`);
    }

    // PDF: o gerador é determinístico, então os bytes batem entre proxy e Axum.
    const onPdf = await fetchRaw(expressOnBase, FILE_ROUTE, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pdf' }),
    });
    const axumPdf = await fetchRaw(axumBase, FILE_ROUTE, {
      method: 'POST',
      headers: { ...hOn, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pdf' }),
    });
    for (const [label, response] of [
      ['Express com proxy', onPdf],
      ['Axum', axumPdf],
    ]) {
      assert.equal(response.status, 200, `${label} export/file pdf`);
      assert.equal(response.headers.get('content-type'), 'application/pdf', label);
      assert.match(
        response.headers.get('content-disposition') || '',
        /^attachment; filename="deck-do-contrato-pdf\.pdf"$/,
        label
      );
      assert.equal(response.buffer.subarray(0, 8).toString(), '%PDF-1.4', label);
    }
    assert.deepEqual(onPdf.buffer, axumPdf.buffer, 'PDF divergente (proxy × Axum)');

    // PNG: 501 do Axum atravessa o proxy (sem fallback ao 404 do Express).
    for (const [label, base] of [
      ['Express com proxy', expressOnBase],
      ['Axum', axumBase],
    ]) {
      const png = await fetchJson(base, FILE_ROUTE, {
        method: 'POST',
        headers: hOn,
        body: { kind: 'png' },
      });
      expectStatus(png, 501, `${label} export/file png`);
      assert.equal(png.json.code, 'internal_error');
      assert.match(png.json.detail, /PNG/);
    }
    // Deck ausente e formato inválido: 404/400 idênticos entre proxy e Axum.
    const onMissing = await fetchJson(expressOnBase, '/api/v1/presentations/deck_nada/export/file', {
      method: 'POST',
      headers: hOn,
      body: { kind: 'pptx' },
    });
    const axumMissing = await fetchJson(axumBase, '/api/v1/presentations/deck_nada/export/file', {
      method: 'POST',
      headers: hOn,
      body: { kind: 'pptx' },
    });
    expectStatus(onMissing, 404, 'proxy export/file deck ausente');
    same(axumMissing.json, onMissing.json, '404 export/file proxy × Axum');
    assert.equal(onMissing.json.code, 'not_found');

    const onInvalid = await fetchJson(expressOnBase, FILE_ROUTE, {
      method: 'POST',
      headers: hOn,
      body: { kind: 'docx' },
    });
    const axumInvalid = await fetchJson(axumBase, FILE_ROUTE, {
      method: 'POST',
      headers: hOn,
      body: { kind: 'docx' },
    });
    expectStatus(onInvalid, 400, 'proxy export/file formato inválido');
    same(axumInvalid.json, onInvalid.json, '400 export/file proxy × Axum');
    log('PASS export/file: Express off 404 · proxy e Axum 200 binário (PPTX/PDF), 501 PNG, 404/400');

    // Prova de que as chamadas proxied foram atendidas pelo Axum.
    await delay(250);
    const proxyWarnings = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(proxyWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio presentations: 10 rotas do Node + export/file (Axum)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:presentations] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
