#!/usr/bin/env node
/**
 * Contrato do domínio `studio-extensions` (Lote M): Express (proxy off/on) × Axum.
 *
 * Cobre as 28 rotas registradas em `server/routes/studioExtensionsRouter.ts`:
 *  - 9 migradas nesta fase (leituras): chat folders, studio projects (lista e
 *    detalhe), prompts (lista e versões), versões de artefato, cotas,
 *    pgvector-schema e preferências de estúdio;
 *  - 15 escritas cobertas pelo contrato de escrita com a flag
 *    (`contract:rust-writes:studio-extensions`): pastas e projetos
 *    (create/patch/delete), documento (delete), prompts (create/patch/delete/
 *    use), versões de artefato, cotas (put) e preferências (visit/favorite);
 *  - 4 adiadas: `POST /studio-projects/:id/documents` (IA/embeddings),
 *    `.../documents/upload` (base64 + IA), `POST /artifacts/inline-edit` (IA) e
 *    `POST /system/provider-diagnostics` (probes de rede + cofre).
 *
 * Para cada rota:
 *  - migrada: 401 sem credencial nos 3 backends; sucesso autenticado
 *    comparado nos 3 backends (Axum lê o MESMO SQLite do Express com proxy);
 *  - escrita/adiada: Express off/on mantém o contrato e Axum 404/405.
 *
 * Normalização declarada:
 *  - timestamps ISO-8601 (`created_at`, `updated_at`, `last_opened_at`,
 *    `checked_at`) → `<ts>`;
 *  - ids aleatórios `fld_/prj_/prm_/prmv_/artv_/usg_` + 12 hex → `<...-id>`;
 *  - `provider-diagnostics` compara só status e forma estável (probes reais).
 * Nada mais é normalizado: quotas/avaliação, SQL do pgvector e preferências são
 * comparados exatos.
 *
 * Sobe 2 Express (um por modo, SQLite separados) + 1 Axum em portas livres e
 * encerra todos os processos no finally.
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
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';

const children = [];
const log = (message) => console.log(`[contract:axum:studio-extensions] ${message}`);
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
    signal: AbortSignal.timeout(30_000),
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
const RANDOM_ID = /^(fld|prj|prm|prmv|pchk|artv|usg)_[0-9a-f]{12}$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    const match = RANDOM_ID.exec(value);
    if (match) return `<${match[1]}-id>`;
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

function expressEnv(port, dataDir, extra) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    SQLITE_DATA_DIR: dataDir,
    STATIC_DIST_DIR: path.join(dataDir, 'static'),
    CALMON_ENABLE_PYTHON_WORKER: '0',
    GEMINI_API_KEY: '',
    ADMIN_PASSWORD,
    ...extra,
  };
}

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-studioext-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-studioext-on-'));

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
        CALMON_RUST_WRITES: '',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // ---------------- semeia dados reais pelo Express ----------------
    const promptIds = {};
    for (const [label, base, auth] of [
      ['off', expressOffBase, hOff],
      ['on', expressOnBase, hOn],
    ]) {
      const folder = await fetchJson(base, '/api/v1/chat/folders', {
        method: 'POST',
        headers: auth,
        body: { name: 'Pasta contrato', color: '#123456' },
      });
      expectStatus(folder, 201, `seed folder ${label}`);
      const project = await fetchJson(base, '/api/v1/studio-projects', {
        method: 'POST',
        headers: auth,
        body: { name: 'Projeto contrato', description: 'desc', system_instructions: 'inst' },
      });
      expectStatus(project, 201, `seed project ${label}`);
      const seeded = await fetchJson(base, '/api/v1/prompts', { headers: auth });
      expectStatus(seeded, 200, `seed prompts ${label}`);
      const prompt = await fetchJson(base, '/api/v1/prompts', {
        method: 'POST',
        headers: auth,
        body: { title: 'Prompt contrato', content: 'Olá {{nome}}' },
      });
      expectStatus(prompt, 201, `seed prompt ${label}`);
      promptIds[label] = prompt.json.prompt.id;
      const artifact = await fetchJson(base, '/api/v1/artifacts/art-contrato/versions', {
        method: 'POST',
        headers: auth,
        body: { content: 'v1', title: 'Artefato', kind: 'code', language: 'ts' },
      });
      expectStatus(artifact, 201, `seed artifact ${label}`);
      const quota = await fetchJson(base, '/api/v1/usage/quotas', {
        method: 'PUT',
        headers: auth,
        body: { daily_request_limit: 20, monthly_cost_limit_usd: 2.5, enforcement_mode: 'warn_only' },
      });
      expectStatus(quota, 200, `seed quota ${label}`);
      const visit = await fetchJson(base, '/api/v1/studios/preferences/visit', {
        method: 'POST',
        headers: auth,
        body: { module_id: 'chat' },
      });
      expectStatus(visit, 200, `seed visit ${label}`);
      const favorite = await fetchJson(base, '/api/v1/studios/preferences/favorite', {
        method: 'POST',
        headers: auth,
        body: { module_id: 'chat', is_favorite: true },
      });
      expectStatus(favorite, 200, `seed favorite ${label}`);
    }

    // ---------------- 9 leituras migradas ----------------
    const MIGRATED = [
      { method: 'GET', route: () => '/api/v1/chat/folders' },
      { method: 'GET', route: () => '/api/v1/studio-projects' },
      { method: 'GET', route: () => '/api/v1/studio-projects/inexistente', expect: 404 },
      { method: 'GET', route: () => '/api/v1/prompts', sort: true },
      { method: 'GET', route: (ids) => `/api/v1/prompts/${ids.on}/versions` },
      { method: 'GET', route: () => '/api/v1/artifacts/art-contrato/versions' },
      { method: 'GET', route: () => '/api/v1/usage/quotas' },
      { method: 'GET', route: () => '/api/v1/usage/pgvector-schema' },
      { method: 'GET', route: () => '/api/v1/studios/preferences' },
    ];

    // 401 sem credencial nos 3 backends (as rotas existem no Axum).
    for (const { method, route } of MIGRATED) {
      const target = route({ on: 'qualquer' });
      const off = await fetchJson(expressOffBase, target, { method });
      const on = await fetchJson(expressOnBase, target, { method });
      const axum = await fetchJson(axumBase, target, { method });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, 401, `401 ${method} ${target} (${label})`);
        assert.equal(response.json.code, 'unauthorized', `envelope 401 (${label})`);
      }
      same(on.json, off.json, `401 ${method} ${target} off × on`);
      same(axum.json, off.json, `401 ${method} ${target} off × Axum`);
    }
    log(`PASS 401 das ${MIGRATED.length} leituras migradas nos 3 backends`);

    // Sucesso autenticado nos 3 backends (Axum lê o SQLite do proxy).
    // `GET /prompts` ordena por `usage_count DESC, updated_at DESC`: como os
    // prompts são criados quase no mesmo milissegundo em cada Express, a ordem
    // entre empates é volátil; o contrato ordena por título antes de comparar
    // (normalização declarada).
    const sortPrompts = (json) =>
      json && Array.isArray(json.prompts)
        ? {
            ...json,
            prompts: [...json.prompts].sort((a, b) =>
              String(a.title).localeCompare(String(b.title))
            ),
          }
        : json;
    for (const entry of MIGRATED) {
      const { method, route, expect = 200, sort = false } = entry;
      const transform = sort ? sortPrompts : (json) => json;
      const targetOn = route({ on: promptIds.on });
      const targetOff = route({ on: promptIds.off });
      const off = await fetchJson(expressOffBase, targetOff, { method, headers: hOff });
      const on = await fetchJson(expressOnBase, targetOn, { method, headers: hOn });
      const axum = await fetchJson(axumBase, targetOn, { method, headers: hOn });
      for (const [label, response] of [['off', off], ['on', on], ['axum', axum]]) {
        expectStatus(response, expect, `${method} ${targetOn} (${label})`);
      }
      same(transform(on.json), transform(off.json), `${method} ${targetOn} off × on`);
      same(transform(axum.json), transform(off.json), `${method} ${targetOn} off × Axum`);
    }
    log(`PASS sucesso das ${MIGRATED.length} leituras migradas idêntico nos 3 backends`);

    // ---------------- 15 escritas com a flag desligada ----------------
    // Express atende (off × on normalizado) e o Axum não expõe.
    const WRITES = [
      { method: 'POST', route: () => '/api/v1/chat/folders', body: { name: 'Nova' }, expect: 201, axum: 405 },
      { method: 'PATCH', route: () => '/api/v1/chat/folders/inexistente', body: { name: 'x' }, expect: 404, axum: 404 },
      { method: 'DELETE', route: () => '/api/v1/chat/folders/inexistente', expect: 404, axum: 404 },
      { method: 'POST', route: () => '/api/v1/studio-projects', body: { name: 'P2' }, expect: 201, axum: 405 },
      { method: 'PATCH', route: () => '/api/v1/studio-projects/inexistente', body: {}, expect: 404, axum: 405 },
      { method: 'DELETE', route: () => '/api/v1/studio-projects/inexistente', expect: 404, axum: 405 },
      { method: 'DELETE', route: () => '/api/v1/studio-projects/inexistente/documents/d', expect: 404, axum: 404 },
      { method: 'POST', route: () => '/api/v1/prompts', body: { title: 'P2', content: 'c {{v}}' }, expect: 201, axum: 405 },
      { method: 'PATCH', route: () => '/api/v1/prompts/inexistente', body: {}, expect: 404, axum: 404 },
      { method: 'DELETE', route: () => '/api/v1/prompts/inexistente', expect: 404, axum: 404 },
      { method: 'POST', route: () => '/api/v1/prompts/inexistente/use', expect: 200, axum: 404 },
      { method: 'POST', route: () => '/api/v1/artifacts/art2/versions', body: { content: 'x' }, expect: 201, axum: 405 },
      { method: 'PUT', route: () => '/api/v1/usage/quotas', body: { daily_request_limit: 30 }, expect: 200, axum: 405 },
      { method: 'POST', route: () => '/api/v1/studios/preferences/visit', body: { module_id: 'm2' }, expect: 200, axum: 404 },
      { method: 'POST', route: () => '/api/v1/studios/preferences/favorite', body: { module_id: 'm2' }, expect: 200, axum: 404 },
    ];
    for (const entry of WRITES) {
      const target = entry.route();
      const options = { method: entry.method, body: entry.body };
      const off = await fetchJson(expressOffBase, target, { ...options, headers: hOff });
      const on = await fetchJson(expressOnBase, target, { ...options, headers: hOn });
      expectStatus(off, entry.expect, `Express sem proxy ${entry.method} ${target}`);
      expectStatus(on, entry.expect, `Express com proxy ${entry.method} ${target}`);
      same(on.json, off.json, `escrita ${entry.method} ${target} off × on`);
      const axum = await fetchJson(axumBase, target, { ...options, headers: hOn });
      expectStatus(axum, entry.axum, `Axum não deveria expor ${entry.method} ${target}`);
    }
    log(`PASS ${WRITES.length} escritas (Express atende; Axum 404/405)`);

    // 403 cookie-only sem CSRF e 400 de validação: Express off/on idênticos.
    for (const [method, route, body] of [
      ['POST', '/api/v1/chat/folders', { name: 'x' }],
      ['POST', '/api/v1/prompts', { title: 'x', content: 'y' }],
    ]) {
      const off = await fetchJson(expressOffBase, route, {
        method,
        headers: { cookie: sessionOff.cookie },
        body,
      });
      const on = await fetchJson(expressOnBase, route, {
        method,
        headers: { cookie: sessionOn.cookie },
        body,
      });
      for (const [label, response] of [['off', off], ['on', on]]) {
        expectStatus(response, 403, `403 cookie sem CSRF (${label}) ${route}`);
        assert.equal(response.json.code, 'forbidden', `envelope 403 (${label})`);
      }
      same(on.json, off.json, `403 CSRF ${route}`);
    }
    for (const [route, body] of [
      ['/api/v1/chat/folders', {}],
      ['/api/v1/prompts', { title: 'sem conteúdo' }],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, route, { method: 'POST', headers: hOn, body });
      expectStatus(off, 400, `400 Express sem proxy ${route}`);
      expectStatus(on, 400, `400 Express com proxy ${route}`);
      same(on.json, off.json, `400 ${route}`);
    }
    log('PASS 403 cookie-only sem CSRF e 400 de validação idênticos off × on');

    // ---------------- 4 rotas adiadas ----------------
    const DEFERRED = [
      {
        method: 'POST',
        route: () => '/api/v1/studio-projects/inexistente/documents',
        body: { title: 't', content: 'c' },
        expect: 404,
        axum: 404,
      },
      {
        method: 'POST',
        route: () => '/api/v1/studio-projects/inexistente/documents/upload',
        body: {},
        expect: 404,
        axum: 404,
      },
      {
        method: 'POST',
        route: () => '/api/v1/artifacts/inline-edit',
        body: { full_content: '   ' },
        expect: 400,
        axum: 404,
      },
    ];
    for (const entry of DEFERRED) {
      const target = entry.route();
      const options = { method: entry.method, body: entry.body };
      const off = await fetchJson(expressOffBase, target, { ...options, headers: hOff });
      const on = await fetchJson(expressOnBase, target, { ...options, headers: hOn });
      expectStatus(off, entry.expect, `Express sem proxy ${entry.method} ${target}`);
      expectStatus(on, entry.expect, `Express com proxy ${entry.method} ${target}`);
      same(on.json, off.json, `adiada ${entry.method} ${target} off × on`);
      const axum = await fetchJson(axumBase, target, { ...options, headers: hOn });
      expectStatus(axum, entry.axum, `Axum não deveria expor ${entry.method} ${target}`);
    }

    // provider-diagnostics: probes reais; compara só status e forma estável.
    {
      const off = await fetchJson(expressOffBase, '/api/v1/system/provider-diagnostics', {
        method: 'POST',
        headers: hOff,
      });
      const on = await fetchJson(expressOnBase, '/api/v1/system/provider-diagnostics', {
        method: 'POST',
        headers: hOn,
      });
      expectStatus(off, 200, 'diagnostics Express sem proxy');
      expectStatus(on, 200, 'diagnostics Express com proxy');
      assert.ok(Array.isArray(off.json.providers), 'diagnostics deve listar providers');
      assert.equal(off.json.providers[0].id, 'gemini');
      assert.equal(on.json.providers[0].status, off.json.providers[0].status);
      const axum = await fetchJson(axumBase, '/api/v1/system/provider-diagnostics', {
        method: 'POST',
        headers: hOn,
      });
      expectStatus(axum, 404, 'Axum não deveria expor provider-diagnostics');
    }
    log('PASS 4 rotas adiadas (Express atende; Axum 404)');

    // Nenhum fallback silencioso: o Axum esteve de pé durante todo o contrato.
    // Única exceção declarada: o primeiro `GET /prompts` do owner sem prompts
    // recebe 503 do Axum (o seed é escrita incidental do Express) e cai no
    // Express, que cria os 3 modelos. Depois do seed a leitura é do Axum.
    await delay(250);
    const expectedSeedFallback =
      '[axum-proxy] GET /api/v1/prompts indisponível no Axum; usando Express: axum_http_503';
    const fallbackLines = expressOnEntry.lines.filter(
      (line) => line.includes('[axum-proxy]') || line.includes('[axum-writer]')
    );
    assert.deepEqual(
      fallbackLines,
      [expectedSeedFallback],
      'só o fallback declarado do seed de prompts é esperado'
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
    console.error(`[contract:axum:studio-extensions] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
