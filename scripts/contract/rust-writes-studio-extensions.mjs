#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `studio-extensions` (Fase 4/5,
 * Lote M).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=studio-extensions`: as 15 escritas (pastas 3, projetos
 *     4, prompts 4, versões de artefato 1, cotas 1, preferências 2) são
 *     atendidas pelo Axum via proxy do Express, sem fallback;
 *  2. escrita Axum → leitura via Express confirma e o snapshot do SQLite bate;
 *  3. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  4. Axum morto → 503 `writer_unavailable`, NENHUM fallback e nada gravado;
 *  5. flag desligada → o Node volta a escrever e o Axum não expõe as rotas;
 *  6. `quick_check` final.
 *
 * Encerra todos os processos no finally; nenhum banco real é tocado.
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
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';

const children = [];
const log = (message) => console.log(`[rust-writes:studio-extensions] ${message}`);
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

async function waitExit(entry) {
  if (entry.child.exitCode !== null || entry.child.signalCode !== null) return entry.child.exitCode;
  const [code] = await once(entry.child, 'exit');
  return code;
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

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error(`timeout esperando: ${label}`);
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

function ensureLeaseHolderBinary() {
  log('cargo build -p calmon-storage --example writer-lease-hold');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'writer-lease-hold'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build do lease-holder falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'writer-lease-hold.exe' : 'writer-lease-hold';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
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
    signal: AbortSignal.timeout(20_000),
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
  assert.equal(response.status, 200, `change-password respondeu ${response.status}`);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function readOnly(dbFile, fn) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function count(dbFile, table, where = '', params = []) {
  return readOnly(dbFile, (db) =>
    Number(
      db
        .prepare(`SELECT COUNT(*) AS total FROM ${table} ${where}`)
        .get(...params).total
    )
  );
}

function quickCheck(dbFile) {
  return readOnly(dbFile, (db) => Object.values(db.prepare('PRAGMA quick_check(1)').get())[0]);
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-studio-ext-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');

  try {
    const binary = ensureAxumBinary();
    const leaseHolder = ensureLeaseHolderBinary();
    const [expressPort, axumPort] = await freePorts(2);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: dbFile,
      CALMON_RUST_WRITES: 'studio-extensions',
      CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
      CALMON_WRITER_LEASE_STALE_MS: '1500',
    };

    // --- flag LIGADA: Express (proxy de escrita) + Axum escritor ---
    const expressOn = spawnTracked(
      'express-writes-on',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '0',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'studio-extensions',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    const token = session.token;
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };

    // 403 do guard CSRF no Axum (cookie-only sem X-CSRF-Token), repassado pelo
    // proxy de escrita: a validação é a mesma do Express.
    const csrfBlocked = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: { cookie: session.cookie },
      body: { name: 'sem csrf' },
    });
    expectStatus(csrfBlocked, 403, 'POST folder cookie-only sem CSRF');
    assert.equal(csrfBlocked.json.code, 'forbidden');
    assert.equal(count(dbFile, 'chat_folders'), 0);
    log('PASS 403 do guard CSRF servido pelo Axum');

    // (1) pastas: create → patch → delete pelo Axum, confirmado por leitura.
    const folder = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: auth,
      body: { name: '  Sob flag  ', color: '#abcdef' },
    });
    expectStatus(folder, 201, 'POST folder via Axum');
    assert.equal(folder.json.folder.name, 'Sob flag');
    const folderId = folder.json.folder.id;
    assert.equal(count(dbFile, 'chat_folders', 'WHERE id = ?', [folderId]), 1);
    let folders = await fetchJson(expressBase, '/api/v1/chat/folders', { headers: auth });
    assert.ok(folders.json.folders.some((entry) => entry.id === folderId));
    const patchedFolder = await fetchJson(expressBase, `/api/v1/chat/folders/${folderId}`, {
      method: 'PATCH',
      headers: auth,
      body: { name: 'Renomeada', position: 3.9 },
    });
    expectStatus(patchedFolder, 200, 'PATCH folder via Axum');
    assert.equal(patchedFolder.json.folder.name, 'Renomeada');
    assert.equal(patchedFolder.json.folder.position, 3);
    const deletedFolder = await fetchJson(expressBase, `/api/v1/chat/folders/${folderId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedFolder, 200, 'DELETE folder via Axum');
    assert.equal(count(dbFile, 'chat_folders', 'WHERE id = ?', [folderId]), 0);
    log('PASS pastas: POST/PATCH/DELETE pelo Axum confirmados por leitura e SQLite');

    // (2) projetos + documento (o documento é semeado direto no SQLite, já que
    // a rota de criação depende de IA e segue no Express).
    const project = await fetchJson(expressBase, '/api/v1/studio-projects', {
      method: 'POST',
      headers: auth,
      body: { name: 'Projeto flag', description: 'd' },
    });
    expectStatus(project, 201, 'POST project via Axum');
    const projectId = project.json.project.id;
    {
      const db = new DatabaseSync(dbFile);
      try {
        db.prepare(
          `INSERT INTO studio_project_documents (id, project_id, owner_user_id, title, source_type, content, size_bytes, created_at)
           VALUES ('pdoc_flag', ?, 'admin', 'Doc', 'markdown', 'conteúdo', 8, ?)`
        ).run(projectId, new Date().toISOString());
      } finally {
        db.close();
      }
    }
    const patchedProject = await fetchJson(expressBase, `/api/v1/studio-projects/${projectId}`, {
      method: 'PATCH',
      headers: auth,
      body: { name: 'Projeto flag 2', default_agent_role: 'auditor' },
    });
    expectStatus(patchedProject, 200, 'PATCH project via Axum');
    assert.equal(patchedProject.json.project.name, 'Projeto flag 2');
    assert.equal(patchedProject.json.project.document_count, 1);
    const deletedDoc = await fetchJson(
      expressBase,
      `/api/v1/studio-projects/${projectId}/documents/pdoc_flag`,
      { method: 'DELETE', headers: auth }
    );
    expectStatus(deletedDoc, 200, 'DELETE document via Axum');
    assert.equal(count(dbFile, 'studio_project_documents', 'WHERE id = ?', ['pdoc_flag']), 0);
    const deletedProject = await fetchJson(expressBase, `/api/v1/studio-projects/${projectId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedProject, 200, 'DELETE project via Axum');
    log('PASS projetos: POST/PATCH/DELETE documento/projeto pelo Axum');

    // (3) prompts: create → versions → patch (v2) → use → delete.
    const prompt = await fetchJson(expressBase, '/api/v1/prompts', {
      method: 'POST',
      headers: auth,
      body: { title: 'Prompt flag', content: 'Olá {{nome}}' },
    });
    expectStatus(prompt, 201, 'POST prompt via Axum');
    const promptId = prompt.json.prompt.id;
    assert.equal(prompt.json.prompt.variables[0], 'nome');
    const edited = await fetchJson(expressBase, `/api/v1/prompts/${promptId}`, {
      method: 'PATCH',
      headers: auth,
      body: { content: 'Novo {{alvo}}', change_note: 'flag' },
    });
    expectStatus(edited, 200, 'PATCH prompt via Axum');
    assert.equal(edited.json.prompt.version, 2);
    const versions = await fetchJson(expressBase, `/api/v1/prompts/${promptId}/versions`, {
      headers: auth,
    });
    assert.equal(versions.json.versions.length, 2);
    const used = await fetchJson(expressBase, `/api/v1/prompts/${promptId}/use`, {
      method: 'POST',
      headers: auth,
    });
    expectStatus(used, 200, 'POST prompt use via Axum');
    assert.equal(used.json.updated, true);
    const deletedPrompt = await fetchJson(expressBase, `/api/v1/prompts/${promptId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedPrompt, 200, 'DELETE prompt via Axum');
    assert.equal(count(dbFile, 'prompt_templates', 'WHERE id = ?', [promptId]), 0);
    log('PASS prompts: POST/PATCH/use/DELETE pelo Axum (versões no SQLite)');

    // (4) versões de artefato.
    for (const content of ['a', 'b']) {
      const saved = await fetchJson(expressBase, '/api/v1/artifacts/art-flag/versions', {
        method: 'POST',
        headers: auth,
        body: { content },
      });
      expectStatus(saved, 201, 'POST artifact version via Axum');
    }
    const artifactVersions = await fetchJson(expressBase, '/api/v1/artifacts/art-flag/versions', {
      headers: auth,
    });
    assert.equal(artifactVersions.json.versions.length, 2);
    assert.equal(artifactVersions.json.versions[0].version_number, 2);
    log('PASS artefatos: 2 versões pelo Axum confirmadas pela leitura');

    // (5) cotas e preferências.
    const quota = await fetchJson(expressBase, '/api/v1/usage/quotas', {
      method: 'PUT',
      headers: auth,
      body: { daily_request_limit: 5, monthly_cost_limit_usd: 1.0, enforcement_mode: 'warn_only' },
    });
    expectStatus(quota, 200, 'PUT quotas via Axum');
    assert.equal(quota.json.quota.daily_request_limit, 5);
    assert.equal(count(dbFile, 'user_quotas', 'WHERE owner_user_id = ?', ['admin']), 1);
    const visit = await fetchJson(expressBase, '/api/v1/studios/preferences/visit', {
      method: 'POST',
      headers: auth,
      body: { module_id: 'flag' },
    });
    expectStatus(visit, 200, 'POST preference visit via Axum');
    assert.equal(visit.json.preference.open_count, 1);
    const favorite = await fetchJson(expressBase, '/api/v1/studios/preferences/favorite', {
      method: 'POST',
      headers: auth,
      body: { module_id: 'flag', is_favorite: true },
    });
    expectStatus(favorite, 200, 'POST preference favorite via Axum');
    assert.equal(favorite.json.preference.is_favorite, true);
    log('PASS cotas e preferências: PUT/visit/favorite pelo Axum');

    // (6) segunda instância: o lease está ocupado → escrita recusada.
    const holder = spawnTracked('lease-holder', leaseHolder, ['--dir', dataDir, '--ms', '6000']);
    await waitFor(
      () => {
        try {
          const meta = JSON.parse(fs.readFileSync(leaseFile, 'utf8'));
          return meta.released === false && meta.owner?.pid === holder.child.pid;
        } catch {
          return false;
        }
      },
      15_000,
      'segundo escritor adquirir o lease'
    );
    const before = count(dbFile, 'chat_folders');
    const refused = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: auth,
      body: { name: 'não deve gravar' },
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    assert.equal(count(dbFile, 'chat_folders'), before, 'a escrita recusada não pode gravar');
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: auth,
      body: { name: 'depois do lease' },
    });
    expectStatus(retried, 201, 'POST folder após liberar o lease');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 201`);

    // (7) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const beforeDead = count(dbFile, 'chat_folders');
    const unavailable = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: auth,
      body: { name: 'sem axum' },
    });
    expectStatus(unavailable, 503, 'POST com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(count(dbFile, 'chat_folders'), beforeDead, 'sem Axum a escrita NÃO cai no Express');
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (8) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
    await stopTracked(expressOn);
    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, { CALMON_USE_AXUM: '0', CALMON_RUST_WRITES: '' }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const tokenOff = (await localSession(expressBase)).token;
    const authOff = { 'X-calmon-Session': tokenOff };
    const nodeFolder = await fetchJson(expressBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: authOff,
      body: { name: 'pelo node' },
    });
    expectStatus(nodeFolder, 201, 'POST folder pelo Express com a flag desligada');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundaryFolder = await fetchJson(axumBase, '/api/v1/chat/folders', {
      method: 'POST',
      headers: authOff,
      body: { name: 'x' },
    });
    expectStatus(boundaryFolder, 405, 'POST folders no Axum sem flag');
    const boundaryPrompt = await fetchJson(axumBase, '/api/v1/prompts/p1/use', {
      method: 'POST',
      headers: authOff,
    });
    expectStatus(boundaryPrompt, 404, 'POST prompt use no Axum sem flag');
    const readOff = await fetchJson(axumBase, '/api/v1/chat/folders', { headers: authOff });
    expectStatus(readOff, 200, 'GET folders no Axum sem flag (leitura migrada)');
    assert.ok(readOff.json.folders.some((entry) => entry.name === 'pelo node'));
    log('PASS flag desligada → Node atende e grava (201); Axum escritas 405/404, leitura 200');

    assert.equal(quickCheck(dbFile), 'ok', 'quick_check final');
    log('PASS quick_check final ok');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:studio-extensions] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
