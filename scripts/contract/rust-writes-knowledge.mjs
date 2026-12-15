#!/usr/bin/env node
/**
 * Migração controlada do domínio `knowledge` (Fase 5, porta G9, Lote G).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=knowledge`: as 7 escritas de dados são atendidas pelo
 *     Axum via proxy do Express (que nunca cai no handler Express de escrita);
 *  2. cada escrita via Axum é confirmada por leitura via Express (estado em
 *     memória recarregado do snapshot) e/ou por leitura direta do SQLite;
 *  3. upload/index-folder e as escritas dos assistentes continuam no Express
 *     (documentadas como adiadas: multipart, disco e estado em memória);
 *  4. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  5. Axum morto → 503 `writer_unavailable` e NENHUMA escrita no Express;
 *  6. flag desligada (com domínio desconhecido na lista) → o Node volta a
 *     escrever, o Axum responde 404/405 e a flag inválida é ignorada;
 *  7. `quick_check` final.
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Know';

const children = [];
const log = (message) => console.log(`[rust-writes:knowledge] ${message}`);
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

const DOCUMENTS = '/api/v1/knowledge/documents';
const MEMORIES = '/api/v1/brain/memories';

async function documents(baseUrl, auth) {
  const response = await fetchJson(baseUrl, DOCUMENTS, { headers: auth });
  expectStatus(response, 200, 'GET /knowledge/documents');
  return response.json;
}

async function memories(baseUrl, auth) {
  const response = await fetchJson(baseUrl, MEMORIES, { headers: auth });
  expectStatus(response, 200, 'GET /brain/memories');
  return response.json.memories.map((hit) => hit.memory);
}

function inspectDatabase(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    const read = (namespace) => {
      const row = db
        .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
        .get(namespace);
      return row ? JSON.parse(row.payload_json) : null;
    };
    return {
      quickCheck: db.prepare('PRAGMA quick_check(1)').get().quick_check,
      knowledgeDocs: read('knowledge_docs'),
      brainMemories: read('brain_memories'),
      securityFlags: read('security_flags'),
      knowledgeTable: db.prepare('SELECT COUNT(*) AS total FROM knowledge_documents').get().total,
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-knowledge-'));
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
      CALMON_RUST_WRITES: 'knowledge',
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
          CALMON_RUST_WRITES: 'knowledge',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };

    // (1) POST /knowledge/index-text via Axum → leitura Express confirma.
    const indexed = await fetchJson(expressBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: auth,
      body: {
        doc_name: 'guia-g9.md',
        category: 'projeto',
        content: 'Guia escrito pelo Axum sob lease com acentuação ção.',
      },
    });
    expectStatus(indexed, 201, 'POST /knowledge/index-text via Axum');
    assert.equal(indexed.json.name, 'guia-g9.md');
    assert.ok(
      (await documents(expressBase, auth)).some((doc) => doc.name === 'guia-g9.md'),
      'GET Express não viu o documento criado pelo Axum (reload do estado)'
    );
    assert.ok(
      inspectDatabase(dbFile).knowledgeDocs.some((doc) => doc.name === 'guia-g9.md'),
      'snapshot SQLite não contém o documento criado'
    );
    log('PASS escrita Axum → leitura Express (index-text 201)');

    // (2) DELETE /knowledge/documents/:name via Axum.
    const deleted = await fetchJson(expressBase, `${DOCUMENTS}/${encodeURIComponent('guia-g9.md')}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deleted, 200, 'DELETE /knowledge/documents/:name via Axum');
    assert.deepEqual(deleted.json, { deleted: true });
    assert.ok(
      !(await documents(expressBase, auth)).some((doc) => doc.name === 'guia-g9.md'),
      'GET Express ainda vê o documento removido pelo Axum'
    );
    // Espelho upsert-only: a linha permanece em knowledge_documents (quirk do Node).
    assert.ok(
      inspectDatabase(dbFile).knowledgeDocs.every((doc) => doc.name !== 'guia-g9.md'),
      'snapshot ainda contém o documento removido'
    );
    log('PASS escrita Axum → leitura Express (delete document 200)');

    // (3) POST /brain/memories via Axum → leitura Express confirma.
    const createdMemory = await fetchJson(expressBase, MEMORIES, {
      method: 'POST',
      headers: auth,
      body: {
        title: 'Memória G9',
        content: 'criada no Axum sob lease',
        tags: ['g9', 'rust'],
        layer: 'household',
      },
    });
    expectStatus(createdMemory, 201, 'POST /brain/memories via Axum');
    const memoryId = createdMemory.json.id;
    assert.ok(String(memoryId).startsWith('mem_'), `id inesperado: ${memoryId}`);
    assert.equal(createdMemory.json.owner_name, 'Administrador');
    assert.ok(
      (await memories(expressBase, auth)).some((memory) => memory.id === memoryId),
      'GET Express não viu a memória criada pelo Axum'
    );
    log('PASS escrita Axum → leitura Express (create memory 201)');

    // (4) PUT /brain/memories/:id via Axum.
    const updatedMemory = await fetchJson(expressBase, `${MEMORIES}/${memoryId}`, {
      method: 'PUT',
      headers: auth,
      body: { title: 'Memória Editada', pinned: true, tags: ['editada'] },
    });
    expectStatus(updatedMemory, 200, 'PUT /brain/memories/:id via Axum');
    assert.equal(updatedMemory.json.title, 'Memória Editada');
    assert.equal(updatedMemory.json.pinned, true);
    assert.ok(
      (await memories(expressBase, auth)).some(
        (memory) => memory.id === memoryId && memory.title === 'Memória Editada'
      ),
      'GET Express não viu a edição do Axum'
    );
    log('PASS escrita Axum → leitura Express (update memory 200)');

    // (5) POST /brain/distill via Axum (destilação determinística, sem IA).
    const distilled = await fetchJson(expressBase, '/api/v1/brain/distill', {
      method: 'POST',
      headers: auth,
      body: { prompt: 'Como fazer pão?', answer: 'Use farinha, água e sal.' },
    });
    expectStatus(distilled, 201, 'POST /brain/distill via Axum');
    assert.equal(distilled.json.title, 'Como fazer pão?');
    assert.ok(
      (await memories(expressBase, auth)).some((memory) => memory.id === distilled.json.id),
      'GET Express não viu a memória destilada pelo Axum'
    );
    log('PASS escrita Axum → leitura Express (distill 201)');

    // (6) PUT /brain/settings via Axum (snapshot com as flags do Node).
    const settings = await fetchJson(expressBase, '/api/v1/brain/settings', {
      method: 'PUT',
      headers: auth,
      body: { auto_distill_enabled: false },
    });
    expectStatus(settings, 200, 'PUT /brain/settings via Axum');
    assert.deepEqual(settings.json, { auto_distill_enabled: false });
    assert.equal(inspectDatabase(dbFile).securityFlags.brainAutoDistill, false);
    log('PASS escrita Axum → snapshot SQLite (settings 200)');

    // (7) DELETE /brain/memories/:id via Axum.
    const deletedMemory = await fetchJson(expressBase, `${MEMORIES}/${memoryId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deletedMemory, 200, 'DELETE /brain/memories/:id via Axum');
    assert.deepEqual(deletedMemory.json, { deleted: true });
    assert.ok(
      !(await memories(expressBase, auth)).some((memory) => memory.id === memoryId),
      'GET Express ainda vê a memória removida pelo Axum'
    );
    log('PASS escrita Axum → leitura Express (delete memory 200)');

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
    const beforeRefused = inspectDatabase(dbFile).knowledgeDocs.length;
    const refused = await fetchJson(expressBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: auth,
      body: { doc_name: 'nao-pode.md', content: 'x' },
    });
    assert.equal(refused.status, 503, `esperado 503, veio ${refused.status}: ${refused.text}`);
    assert.equal(refused.json.code, 'writer_busy', `envelope inesperado: ${refused.text}`);
    assert.equal(
      inspectDatabase(dbFile).knowledgeDocs.length,
      beforeRefused,
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: auth,
      body: { doc_name: 'depois-do-lease.md', content: 'x' },
    });
    expectStatus(retried, 201, 'index-text após liberar o lease');
    const epochAfter = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    assert.ok(epochAfter > epochHeld, `epoch deveria avançar (${epochHeld} → ${epochAfter})`);
    log(`PASS segunda instância recusada (503 writer_busy); epoch ${epochHeld} → ${epochAfter}`);

    // (9) sem fallback: Axum morto → 503 e o Express NÃO escreve.
    await stopTracked(axumOn);
    const beforeDown = inspectDatabase(dbFile).knowledgeDocs.length;
    const down = await fetchJson(expressBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: auth,
      body: { doc_name: 'nao-pode-cair.md', content: 'x' },
    });
    assert.equal(down.status, 503, `esperado 503, veio ${down.status}: ${down.text}`);
    assert.equal(down.json.code, 'writer_unavailable');
    assert.equal(
      inspectDatabase(dbFile).knowledgeDocs.length,
      beforeDown,
      'não pode haver fallback para o Express'
    );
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
          CALMON_RUST_WRITES: 'skills,knowledge_typo',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const sessionOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    const nodeCreated = await fetchJson(expressBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: authOff,
      body: { doc_name: 'pelo-node.md', content: 'x' },
    });
    expectStatus(nodeCreated, 201, 'index-text pelo Express com a flag desligada');
    assert.ok(
      (await documents(expressBase, authOff)).some((doc) => doc.name === 'pelo-node.md')
    );
    assert.ok(
      expressOff.lines.some((line) =>
        line.includes('domínio desconhecido ignorado: knowledge_typo')
      ),
      'domínio desconhecido deveria ser ignorado com log'
    );

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: 'skills,knowledge_typo',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    const axumPost = await fetchJson(axumOffBase, '/api/v1/knowledge/index-text', {
      method: 'POST',
      headers: authOff,
      body: { doc_name: 'nao-deve-gravar.md', content: 'x' },
    });
    assert.equal(axumPost.status, 404, `POST /knowledge/index-text sem flag: veio ${axumPost.status}`);
    const axumPostMemory = await fetchJson(axumOffBase, MEMORIES, {
      method: 'POST',
      headers: authOff,
      body: { title: 'x', content: 'y' },
    });
    assert.equal(axumPostMemory.status, 405, `POST /brain/memories sem flag: veio ${axumPostMemory.status}`);
    const axumPutSettings = await fetchJson(axumOffBase, '/api/v1/brain/settings', {
      method: 'PUT',
      headers: authOff,
      body: { auto_distill_enabled: true },
    });
    assert.equal(axumPutSettings.status, 404, `PUT /brain/settings sem flag: veio ${axumPutSettings.status}`);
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
    console.error(`[rust-writes:knowledge] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
