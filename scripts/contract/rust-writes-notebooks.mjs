#!/usr/bin/env node
/**
 * Migração controlada do domínio `notebooks` (Fase 5, porta G9).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=notebooks`: as 7 rotas de escrita são atendidas pelo
 *     Axum via proxy do Express (que nunca cai no handler Express de escrita);
 *  2. cada escrita via Axum é confirmada por leitura via Express;
 *  3. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  4. Axum morto → 503 `writer_unavailable` e NENHUMA escrita no Express;
 *  5. flag desligada (com domínio desconhecido na lista) → o Node volta a
 *     escrever, o Axum responde 404/405 e a flag inválida é ignorada;
 *  6. `quick_check` final.
 *
 * O teste de crash no meio da transação não é repetido aqui: já foi provado na
 * porta G9 do piloto skills com o mesmo mecanismo de lease/WAL.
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-NB';

const children = [];
const log = (message) => console.log(`[rust-writes:notebooks] ${message}`);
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
  return { token: json.session_token };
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
  assert.equal(response.status, 200, `change-password respondeu ${response.status}`);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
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

const FOLDERS = '/api/v1/notebooks/folders';
const folderPath = (id) => `${FOLDERS}/${id}`;
const sourcesPath = (id) => `${folderPath(id)}/sources`;
const uploadPath = (id) => `${sourcesPath(id)}/upload`;
const sourcePath = (folderId, sourceId) => `${sourcesPath(folderId)}/${sourceId}`;
const deliverablesPath = (id) => `${folderPath(id)}/deliverables`;

async function folders(baseUrl, auth) {
  const response = await fetchJson(baseUrl, FOLDERS, { headers: auth });
  expectStatus(response, 200, 'GET /notebooks/folders');
  return response.json.folders;
}

async function sources(baseUrl, auth, folderId) {
  const response = await fetchJson(baseUrl, sourcesPath(folderId), { headers: auth });
  expectStatus(response, 200, 'GET /notebooks/folders/:id/sources');
  return response.json.sources;
}

async function deliverables(baseUrl, auth, folderId) {
  const response = await fetchJson(baseUrl, deliverablesPath(folderId), { headers: auth });
  expectStatus(response, 200, 'GET /notebooks/folders/:id/deliverables');
  return response.json.deliverables;
}

function inspectDatabase(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    return {
      quickCheck: db.prepare('PRAGMA quick_check(1)').get().quick_check,
      folders: db.prepare('SELECT COUNT(*) AS total FROM assistant_folders').get().total,
      sources: db.prepare('SELECT COUNT(*) AS total FROM assistant_folder_sources').get().total,
      deliverables: db
        .prepare('SELECT COUNT(*) AS total FROM assistant_folder_deliverables')
        .get().total,
    };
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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-notebooks-'));
  const dbFile = path.join(dataDir, 'brain.db');
  const leaseFile = path.join(dataDir, 'writer.json');

  try {
    const binary = ensureAxumBinary();
    const leaseHolder = ensureLeaseHolderBinary();
    const [expressPort, axumPort, axumOffPort] = await freePorts(3);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    const axumOffBase = `http://127.0.0.1:${axumOffPort}`;

    const axumEnv = {
      ...process.env,
      CALMON_AXUM_PORT: String(axumPort),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: dbFile,
      CALMON_RUST_WRITES: 'notebooks',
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
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'notebooks',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };

    // (1) POST /folders via Axum → leitura Express confirma.
    const createdFolder = await fetchJson(expressBase, FOLDERS, {
      method: 'POST',
      headers: auth,
      body: { name: 'Pasta G9', color_hex: '#112233', icon: 'book', description: 'criada' },
    });
    expectStatus(createdFolder, 201, 'POST /notebooks/folders via Axum');
    const folder = createdFolder.json.folder;
    assert.ok(folder.id.startsWith('fld_'), `id inesperado: ${folder.id}`);
    assert.ok((await folders(expressBase, auth)).some((entry) => entry.id === folder.id));
    log('PASS escrita Axum → leitura Express (create folder 201)');

    // (2) add source (texto) → leitura confirma.
    const addedSource = await fetchJson(expressBase, sourcesPath(folder.id), {
      method: 'POST',
      headers: auth,
      body: { title: 'Capítulo G9', source_type: 'texto', content: 'conteúdo da fonte' },
    });
    expectStatus(addedSource, 201, 'POST sources via Axum');
    const sourceId = addedSource.json.source.id;
    assert.ok(sourceId.startsWith('src_'), `id inesperado: ${sourceId}`);
    let list = await sources(expressBase, auth, folder.id);
    assert.equal(list.length, 1);
    assert.equal(list[0].content, 'conteúdo da fonte');
    assert.equal(list[0].selected, true);
    log('PASS escrita Axum → leitura Express (add source 201)');

    // (3) upload (extração no Node, escrita no Axum) → leitura confirma.
    const fileText = 'linha do arquivo enviado';
    const uploaded = await fetchJson(expressBase, uploadPath(folder.id), {
      method: 'POST',
      headers: auth,
      body: {
        filename: 'notas.txt',
        base64: Buffer.from(fileText, 'utf8').toString('base64'),
      },
    });
    expectStatus(uploaded, 201, 'POST sources/upload via Axum');
    list = await sources(expressBase, auth, folder.id);
    const uploadedSource = list.find((entry) => entry.id === uploaded.json.source.id);
    assert.ok(uploadedSource, 'fonte do upload não apareceu na leitura Express');
    assert.equal(uploadedSource.title, 'notas.txt');
    assert.equal(uploadedSource.content, fileText);
    log('PASS escrita Axum → leitura Express (upload 201)');

    // (4) patch source → leitura confirma.
    const patched = await fetchJson(expressBase, sourcePath(folder.id, sourceId), {
      method: 'PATCH',
      headers: auth,
      body: { selected: false },
    });
    expectStatus(patched, 200, 'PATCH source via Axum');
    assert.equal(patched.json.selected, false);
    list = await sources(expressBase, auth, folder.id);
    assert.equal(list.find((entry) => entry.id === sourceId).selected, false);
    log('PASS escrita Axum → leitura Express (patch selected=false)');

    // (5) deliverable → leitura confirma.
    const deliverable = await fetchJson(expressBase, deliverablesPath(folder.id), {
      method: 'POST',
      headers: auth,
      body: { kind: 'quiz' },
    });
    expectStatus(deliverable, 201, 'POST deliverables via Axum');
    const deliverableList = await deliverables(expressBase, auth, folder.id);
    assert.equal(deliverableList.length, 1);
    assert.equal(deliverableList[0].id, deliverable.json.deliverable.id);
    assert.equal(deliverableList[0].kind, 'quiz');
    log('PASS escrita Axum → leitura Express (deliverable 201)');

    // (6) delete source → leitura confirma.
    const deletedSource = await fetchJson(expressBase, sourcePath(folder.id, sourceId), {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedSource, 200, 'DELETE source via Axum');
    assert.ok(!(await sources(expressBase, auth, folder.id)).some((entry) => entry.id === sourceId));
    log('PASS escrita Axum → leitura Express (delete source)');

    // (7) delete folder → leitura confirma (cascata das fontes/entregas).
    const deletedFolder = await fetchJson(expressBase, folderPath(folder.id), {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedFolder, 200, 'DELETE folder via Axum');
    assert.ok(!(await folders(expressBase, auth)).some((entry) => entry.id === folder.id));
    assert.equal((await sources(expressBase, auth, folder.id)).length, 0);
    log('PASS escrita Axum → leitura Express (delete folder + cascata)');

    // (8) segunda instância/sessão: lease ocupado → recusa sem alterar estado.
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
    const epochHeld = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    const beforeRefused = inspectDatabase(dbFile).folders;
    const refused = await fetchJson(expressBase, FOLDERS, {
      method: 'POST',
      headers: auth,
      body: { name: 'Não pode gravar' },
    });
    assert.equal(refused.status, 503, `esperado 503, veio ${refused.status}: ${refused.text}`);
    assert.equal(refused.json.code, 'writer_busy', `envelope inesperado: ${refused.text}`);
    assert.equal(inspectDatabase(dbFile).folders, beforeRefused, 'a escrita recusada não pode gravar');
    await waitExit(holder);
    const retried = await fetchJson(expressBase, FOLDERS, {
      method: 'POST',
      headers: auth,
      body: { name: 'Depois do lease' },
    });
    expectStatus(retried, 201, 'create folder após liberar o lease');
    const epochAfter = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    assert.ok(epochAfter > epochHeld, `epoch deveria avançar (${epochHeld} → ${epochAfter})`);
    log(`PASS segunda instância recusada (503 writer_busy); epoch ${epochHeld} → ${epochAfter}`);

    // (9) sem fallback: Axum morto → 503 e o Express NÃO escreve.
    await stopTracked(axumOn);
    const beforeDown = inspectDatabase(dbFile).folders;
    const down = await fetchJson(expressBase, FOLDERS, {
      method: 'POST',
      headers: auth,
      body: { name: 'Não pode cair no Express' },
    });
    assert.equal(down.status, 503, `esperado 503, veio ${down.status}: ${down.text}`);
    assert.equal(down.json.code, 'writer_unavailable');
    assert.equal(inspectDatabase(dbFile).folders, beforeDown, 'não pode haver fallback para o Express');
    log('PASS Axum indisponível → 503 writer_unavailable, sem fallback');

    // (10) flag DESLIGADA: Node volta a escrever; Axum não expõe as rotas.
    await stopTracked(expressOn);
    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '0',
          CALMON_RUST_WRITES: 'skills,notebooks_typo',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const sessionOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    const nodeCreated = await fetchJson(expressBase, FOLDERS, {
      method: 'POST',
      headers: authOff,
      body: { name: 'Pelo Node' },
    });
    expectStatus(nodeCreated, 201, 'create folder pelo Express com a flag desligada');
    assert.ok(
      (await folders(expressBase, authOff)).some((entry) => entry.id === nodeCreated.json.folder.id)
    );
    assert.ok(
      expressOff.lines.some((line) => line.includes('domínio desconhecido ignorado: notebooks_typo')),
      'domínio desconhecido deveria ser ignorado com log'
    );

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: 'skills,notebooks_typo',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    const axumPost = await fetchJson(axumOffBase, FOLDERS, {
      method: 'POST',
      headers: authOff,
      body: { name: 'Não deve gravar' },
    });
    assert.equal(axumPost.status, 405, `POST /folders sem flag: veio ${axumPost.status}`);
    const axumDelete = await fetchJson(axumOffBase, folderPath('fld_x'), {
      method: 'DELETE',
      headers: authOff,
    });
    assert.equal(axumDelete.status, 404, `DELETE /folders/:id sem flag: veio ${axumDelete.status}`);
    log('PASS flag desligada → Node escreveu e Axum respondeu 405/404');

    const final = inspectDatabase(dbFile);
    assert.equal(final.quickCheck, 'ok', 'quick_check final');
    log('PASS migração controlada completa (quick_check final ok)');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:notebooks] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
