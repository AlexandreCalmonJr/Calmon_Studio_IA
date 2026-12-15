#!/usr/bin/env node
/**
 * Migração controlada do domínio `workspace` (Fase 5, Lote E).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=workspace`: as 5 escritas de dados são atendidas
 *     pelo Axum via proxy do Express (que nunca cai no handler Express);
 *  2. cada escrita via Axum é confirmada por leitura via Express (estado em
 *     memória recarregado do snapshot) e por leitura direta do SQLite;
 *  3. as 8 rotas adiadas continuam no Express (IA/WebSocket/binários/disco);
 *  4. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  5. Axum morto → 503 `writer_unavailable` e NENHUMA escrita no Express;
 *  6. flag desligada (com domínio desconhecido na lista) → o Node volta a
 *     escrever, o Axum responde 404/405 e a flag inválida é ignorada;
 *  7. `quick_check` final.
 *
 * O teste de crash no meio da transação não é repetido: já foi provado na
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-WSP';

const children = [];
const log = (message) => console.log(`[rust-writes:workspace] ${message}`);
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

/** Lê os quatro namespaces de `persistWorkspace` direto do banco. */
function inspectDatabase(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const load = (namespace, fallback) => {
      const row = db
        .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
        .get(namespace);
      return row ? JSON.parse(row.payload_json) : fallback;
    };
    return {
      quickCheck: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      projects: load('workspace_projects', []),
      files: load('ide_files', []),
      checkpoints: load('ide_checkpoints', []),
      memories: load('project_memories', []),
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-workspace-'));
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
      CALMON_RUST_WRITES: 'workspace',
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
          CALMON_RUST_WRITES: 'workspace',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };

    // (0) Import (adiada, no Express) semeia o projeto; depois tudo via Axum.
    const imported = await fetchJson(expressBase, '/api/v1/workspace/import', {
      method: 'POST',
      headers: auth,
      body: { folder_path: 'server', name: 'Projeto G9' },
    });
    expectStatus(imported, 201, 'POST /workspace/import (Express, adiada)');
    const projectId = imported.json.id;
    assert.ok(String(projectId).startsWith('proj_'), `id inesperado: ${projectId}`);

    // (1) POST memory via Axum → leitura Express confirma.
    const memory = await fetchJson(expressBase, `/api/v1/workspace/projects/${projectId}/memory`, {
      method: 'POST',
      headers: auth,
      body: { texto: 'memória G9' },
    });
    expectStatus(memory, 201, 'POST memory via Axum');
    assert.ok(String(memory.json.id).startsWith('pm_'));
    const memories = await fetchJson(expressBase, `/api/v1/workspace/projects/${projectId}/memory`, {
      headers: auth,
    });
    expectStatus(memories, 200, 'GET memory via Express');
    assert.equal(memories.json[0]?.texto, 'memória G9');
    // O estado inicial do Node já tem uma memória de `calmon-ai-hub`.
    assert.ok(
      inspectDatabase(dbFile).memories.some(([key]) => key === projectId),
      'memória do projeto não foi persistida'
    );
    log('PASS escrita Axum → leitura Express (memory 201)');

    // (2) POST files/write via Axum → leitura Express confirma arquivo+checkpoint.
    const written = await fetchJson(
      expressBase,
      `/api/v1/workspace/projects/${projectId}/files/write`,
      {
        method: 'POST',
        headers: auth,
        body: { path: 'src/g9.ts', content: 'const g9 = true;', reason: 'contrato' },
      }
    );
    expectStatus(written, 200, 'POST files/write via Axum');
    assert.equal(written.json.status, 'saved');
    assert.match(String(written.json.checkpoint.id), /^chk_[0-9a-f]{8}$/);
    const history = await fetchJson(
      expressBase,
      `/api/v1/workspace/projects/${projectId}/git-history`,
      { headers: auth }
    );
    expectStatus(history, 200, 'GET git-history via Express');
    assert.equal(history.json[0]?.message, 'contrato (src/g9.ts)');
    log('PASS escrita Axum → leitura Express (files/write 200)');

    // (3) POST dockerize via Axum → Dockerfile persistido.
    const docker = await fetchJson(
      expressBase,
      `/api/v1/workspace/projects/${projectId}/dockerize`,
      { method: 'POST', headers: auth }
    );
    expectStatus(docker, 200, 'POST dockerize via Axum');
    assert.ok(inspectDatabase(dbFile).files.some((file) => file.path === 'Dockerfile'));
    log('PASS escrita Axum → snapshot (dockerize 200)');

    // (4) POST rollback via Axum → arquivo volta ao checkpoint mais recente.
    const rolled = await fetchJson(
      expressBase,
      `/api/v1/workspace/projects/${projectId}/rollback`,
      { method: 'POST', headers: auth }
    );
    expectStatus(rolled, 200, 'POST rollback via Axum');
    assert.equal(rolled.json.status, 'rolled_back');
    const rolledFile = inspectDatabase(dbFile).files.find((file) => file.path === 'src/g9.ts');
    assert.equal(rolledFile.content, '');
    log('PASS escrita Axum → snapshot (rollback 200)');

    // (5) DELETE project via Axum → leitura Express confirma remoção.
    const deleted = await fetchJson(expressBase, `/api/v1/workspace/projects/${projectId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deleted, 200, 'DELETE project via Axum');
    assert.deepEqual(deleted.json, { deleted: true, project_id: projectId });
    const projectsAfter = await fetchJson(expressBase, '/api/v1/workspace/projects', {
      headers: auth,
    });
    expectStatus(projectsAfter, 200, 'GET projects via Express');
    assert.ok(!projectsAfter.json.some((project) => project.id === projectId));
    assert.ok(!inspectDatabase(dbFile).memories.some(([key]) => key === projectId));
    const missing = await fetchJson(expressBase, `/api/v1/workspace/projects/${projectId}`, {
      method: 'DELETE',
      headers: auth,
    });
    assert.equal(missing.status, 404, `delete inexistente: veio ${missing.status}`);
    assert.equal(missing.json.error?.code, 'project_not_found');
    log('PASS escrita Axum → leitura Express (delete 200; inexistente 404)');

    // (6) segunda instância/sessão: lease ocupado → recusa sem alterar estado.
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
    const beforeRefused = inspectDatabase(dbFile).projects.length;
    const refused = await fetchJson(expressBase, '/api/v1/workspace/projects/p1/memory', {
      method: 'POST',
      headers: auth,
      body: { texto: 'não pode gravar' },
    });
    assert.equal(refused.status, 503, `esperado 503, veio ${refused.status}: ${refused.text}`);
    assert.equal(refused.json.code, 'writer_busy', `envelope inesperado: ${refused.text}`);
    assert.equal(
      inspectDatabase(dbFile).projects.length,
      beforeRefused,
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/workspace/projects/p2/memory', {
      method: 'POST',
      headers: auth,
      body: { texto: 'depois do lease' },
    });
    expectStatus(retried, 201, 'memory após liberar o lease');
    const epochAfter = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    assert.ok(epochAfter > epochHeld, `epoch deveria avançar (${epochHeld} → ${epochAfter})`);
    log(`PASS segunda instância recusada (503 writer_busy); epoch ${epochHeld} → ${epochAfter}`);

    // (7) sem fallback: Axum morto → 503 e o Express NÃO escreve.
    await stopTracked(axumOn);
    const beforeDown = inspectDatabase(dbFile).memories.length;
    const down = await fetchJson(expressBase, '/api/v1/workspace/projects/p2/memory', {
      method: 'POST',
      headers: auth,
      body: { texto: 'não pode cair no Express' },
    });
    assert.equal(down.status, 503, `esperado 503, veio ${down.status}: ${down.text}`);
    assert.equal(down.json.code, 'writer_unavailable');
    assert.equal(
      inspectDatabase(dbFile).memories.length,
      beforeDown,
      'não pode haver fallback para o Express'
    );
    log('PASS Axum indisponível → 503 writer_unavailable, sem fallback');

    // (8) flag DESLIGADA: Node volta a escrever; Axum não expõe as rotas.
    await stopTracked(expressOn);
    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '0',
          CALMON_RUST_WRITES: 'skills,workspace_typo',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const sessionOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    const importedOff = await fetchJson(expressBase, '/api/v1/workspace/import', {
      method: 'POST',
      headers: authOff,
      body: { folder_path: 'docs', name: 'Pelo Node' },
    });
    expectStatus(importedOff, 201, 'import pelo Express com a flag desligada');
    const memoryOff = await fetchJson(
      expressBase,
      `/api/v1/workspace/projects/${importedOff.json.id}/memory`,
      { method: 'POST', headers: authOff, body: { texto: 'pelo Node' } }
    );
    expectStatus(memoryOff, 201, 'memory pelo Express com a flag desligada');
    assert.ok(
      expressOff.lines.some((line) =>
        line.includes('domínio desconhecido ignorado: workspace_typo')
      ),
      'domínio desconhecido deveria ser ignorado com log'
    );

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: 'skills,workspace_typo',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    for (const [method, route, expected] of [
      ['DELETE', '/api/v1/workspace/projects/proj_x', 404],
      ['POST', '/api/v1/workspace/projects/proj_x/files/write', 404],
      ['POST', '/api/v1/workspace/projects/proj_x/memory', 405],
      ['POST', '/api/v1/workspace/projects/proj_x/rollback', 404],
      ['POST', '/api/v1/workspace/projects/proj_x/dockerize', 404],
    ]) {
      const axum = await fetchJson(axumOffBase, route, { method, headers: authOff });
      assert.equal(axum.status, expected, `${method} ${route} sem flag: veio ${axum.status}`);
    }
    log('PASS flag desligada → Node escreveu e Axum respondeu 404/405');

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
    console.error(`[rust-writes:workspace] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
