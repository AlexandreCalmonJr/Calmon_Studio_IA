#!/usr/bin/env node
/**
 * Migração controlada do domínio `workflows` (Fase 5, porta G9, Lote F).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=workflows`: as 4 rotas de CRUD são atendidas pelo
 *     Axum via proxy do Express (que nunca cai no handler Express de escrita);
 *  2. cada escrita via Axum é confirmada por leitura via Express (estado em
 *     memória recarregado do snapshot) e por leitura direta do SQLite;
 *  3. `POST /workflows/:id/run` é atendida pelo Axum (proxy da flag);
 *     `POST /office/roundtable` segue no Express neste processo;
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-WF';

const children = [];
const log = (message) => console.log(`[rust-writes:workflows] ${message}`);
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

const WORKFLOWS = '/api/v1/workflows';

async function workflows(baseUrl, auth) {
  const response = await fetchJson(baseUrl, WORKFLOWS, { headers: auth });
  expectStatus(response, 200, 'GET /workflows');
  return response.json.workflows;
}

function inspectDatabase(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    const snapshot = db
      .prepare("SELECT payload_json FROM app_state_snapshots WHERE namespace = 'saved_workflows'")
      .get();
    return {
      quickCheck: db.prepare('PRAGMA quick_check(1)').get().quick_check,
      savedWorkflows: JSON.parse(snapshot?.payload_json ?? '[]'),
      workflowsTable: db.prepare('SELECT COUNT(*) AS total FROM workflows').get().total,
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-workflows-'));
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
      CALMON_RUST_WRITES: 'workflows',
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
          CALMON_RUST_WRITES: 'workflows',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };

    // (1) POST /workflows via Axum → leitura Express confirma.
    const created = await fetchJson(expressBase, WORKFLOWS, {
      method: 'POST',
      headers: auth,
      body: {
        title: 'Fluxo G9',
        description: 'criado no Axum',
        schedule_enabled: true,
        schedule_cron: '*/5 * * * *',
        nodes: [{ id: 'node-trigger', type: 'trigger' }],
        connections: [],
      },
    });
    expectStatus(created, 201, 'POST /workflows via Axum');
    const workflowId = created.json.id;
    assert.ok(String(workflowId).startsWith('wf_'), `id inesperado: ${workflowId}`);
    assert.equal(created.json.created_at, created.json.updated_at);
    assert.ok(
      (await workflows(expressBase, auth)).some((entry) => entry.id === workflowId),
      'GET Express não viu o fluxo criado pelo Axum (reload do estado)'
    );
    log('PASS escrita Axum → leitura Express (create 201)');

    // (2) PUT /workflows/:id via Axum → leitura Express confirma.
    const updated = await fetchJson(expressBase, `${WORKFLOWS}/${workflowId}`, {
      method: 'PUT',
      headers: auth,
      body: { title: 'Fluxo Renomeado', description: 'editado no Axum', nodes: [] },
    });
    expectStatus(updated, 200, 'PUT /workflows/:id via Axum');
    const afterUpdate = (await workflows(expressBase, auth)).find(
      (entry) => entry.id === workflowId
    );
    assert.equal(afterUpdate.title, 'Fluxo Renomeado');
    assert.equal(afterUpdate.description, 'editado no Axum');
    log('PASS escrita Axum → leitura Express (update 200)');

    // (3) POST /workflows/generate via Axum (parser determinístico) → leitura.
    const generated = await fetchJson(expressBase, `${WORKFLOWS}/generate`, {
      method: 'POST',
      headers: auth,
      body: { prompt: 'Todo dia às 8h quero um resumo matinal com prioridades' },
    });
    expectStatus(generated, 201, 'POST /workflows/generate via Axum');
    assert.equal(generated.json.schedule_cron, '0 8 * * *');
    assert.equal(generated.json.schedule_enabled, true);
    assert.ok(
      (await workflows(expressBase, auth)).some((entry) => entry.id === generated.json.id),
      'GET Express não viu o fluxo gerado pelo Axum'
    );
    log('PASS escrita Axum → leitura Express (generate 201)');

    // (3b) POST /workflows/:id/run via Axum (sem runtime de IA: fallback
    // textual nos nós `agent`, como o Node sem provedor).
    const ran = await fetchJson(expressBase, `${WORKFLOWS}/${generated.json.id}/run`, {
      method: 'POST',
      headers: auth,
    });
    expectStatus(ran, 200, 'POST /workflows/:id/run via Axum');
    assert.equal(ran.json.status, 'success');
    assert.ok(ran.json.steps.length >= 2, 'o fluxo gerado tem etapas');
    assert.ok(String(ran.json.summary).includes('executado com sucesso'));
    const afterRun = (await workflows(expressBase, auth)).find(
      (entry) => entry.id === generated.json.id
    );
    assert.equal(afterRun.last_run_status, 'success');
    log('PASS run via Axum → run record e last_run_status no snapshot');

    // (4) DELETE /workflows/:id via Axum → leitura Express confirma.
    const deleted = await fetchJson(expressBase, `${WORKFLOWS}/${workflowId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(deleted, 200, 'DELETE /workflows/:id via Axum');
    assert.deepEqual(deleted.json, { deleted: true });
    assert.ok(
      !(await workflows(expressBase, auth)).some((entry) => entry.id === workflowId),
      'GET Express ainda vê o fluxo removido pelo Axum'
    );
    assert.ok(
      !inspectDatabase(dbFile).savedWorkflows.some((entry) => entry.id === workflowId),
      'snapshot SQLite ainda contém o fluxo removido'
    );
    log('PASS escrita Axum → leitura Express (delete 200)');

    // (5) run é atendida pelo Axum via proxy da flag; roundtable segue no
    // Express (o Axum só a recebe direto) e o cancel é sempre do Express.
    const run = await fetchJson(expressBase, `${WORKFLOWS}/wf_inexistente/run`, {
      method: 'POST',
      headers: auth,
    });
    expectStatus(run, 404, 'POST /workflows/:id/run via Axum');
    assert.equal(run.json.detail, 'Fluxo não encontrado para execução.');
    assert.equal(run.json.code, 'not_found');
    const roundtable = await fetchJson(expressBase, '/api/v1/office/roundtable', {
      method: 'POST',
      headers: auth,
      body: {},
    });
    expectStatus(roundtable, 400, 'POST /office/roundtable no Express');
    assert.equal(roundtable.json.detail, 'Informe um tema para a Mesa Redonda.');
    assert.equal(roundtable.json.code, 'api_error');
    const cancel = await fetchJson(expressBase, `${WORKFLOWS}/wf_inexistente/cancel`, {
      method: 'POST',
      headers: auth,
    });
    expectStatus(cancel, 200, 'POST /workflows/:id/cancel');
    assert.deepEqual(cancel.json, {
      cancelled: false,
      detail: 'Nenhuma execução ativa para este fluxo.',
    });
    log('PASS run migrada (404 do Axum), roundtable no Express e cancel 200');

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
    const beforeRefused = inspectDatabase(dbFile).savedWorkflows.length;
    const refused = await fetchJson(expressBase, WORKFLOWS, {
      method: 'POST',
      headers: auth,
      body: { title: 'Não pode gravar' },
    });
    assert.equal(refused.status, 503, `esperado 503, veio ${refused.status}: ${refused.text}`);
    assert.equal(refused.json.code, 'writer_busy', `envelope inesperado: ${refused.text}`);
    assert.equal(
      inspectDatabase(dbFile).savedWorkflows.length,
      beforeRefused,
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, WORKFLOWS, {
      method: 'POST',
      headers: auth,
      body: { title: 'Depois do lease' },
    });
    expectStatus(retried, 201, 'create workflow após liberar o lease');
    const epochAfter = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    assert.ok(epochAfter > epochHeld, `epoch deveria avançar (${epochHeld} → ${epochAfter})`);
    log(`PASS segunda instância recusada (503 writer_busy); epoch ${epochHeld} → ${epochAfter}`);

    // (7) sem fallback: Axum morto → 503 e o Express NÃO escreve.
    await stopTracked(axumOn);
    const beforeDown = inspectDatabase(dbFile).savedWorkflows.length;
    const down = await fetchJson(expressBase, WORKFLOWS, {
      method: 'POST',
      headers: auth,
      body: { title: 'Não pode cair no Express' },
    });
    assert.equal(down.status, 503, `esperado 503, veio ${down.status}: ${down.text}`);
    assert.equal(down.json.code, 'writer_unavailable');
    assert.equal(
      inspectDatabase(dbFile).savedWorkflows.length,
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
          CALMON_RUST_WRITES: 'skills,workflows_typo',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    const sessionOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    const nodeCreated = await fetchJson(expressBase, WORKFLOWS, {
      method: 'POST',
      headers: authOff,
      body: { title: 'Pelo Node' },
    });
    expectStatus(nodeCreated, 201, 'create workflow pelo Express com a flag desligada');
    assert.ok(
      (await workflows(expressBase, authOff)).some((entry) => entry.id === nodeCreated.json.id)
    );
    assert.ok(
      expressOff.lines.some((line) =>
        line.includes('domínio desconhecido ignorado: workflows_typo')
      ),
      'domínio desconhecido deveria ser ignorado com log'
    );

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: 'skills,workflows_typo',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    const axumPost = await fetchJson(axumOffBase, WORKFLOWS, {
      method: 'POST',
      headers: authOff,
      body: { title: 'Não deve gravar' },
    });
    assert.equal(axumPost.status, 405, `POST /workflows sem flag: veio ${axumPost.status}`);
    const axumPut = await fetchJson(axumOffBase, `${WORKFLOWS}/wf_x`, {
      method: 'PUT',
      headers: authOff,
      body: { title: 'x' },
    });
    assert.equal(axumPut.status, 404, `PUT /workflows/:id sem flag: veio ${axumPut.status}`);
    const axumDelete = await fetchJson(axumOffBase, `${WORKFLOWS}/wf_x`, {
      method: 'DELETE',
      headers: authOff,
    });
    assert.equal(axumDelete.status, 404, `DELETE /workflows/:id sem flag: veio ${axumDelete.status}`);
    const axumGenerate = await fetchJson(axumOffBase, `${WORKFLOWS}/generate`, {
      method: 'POST',
      headers: authOff,
      body: { prompt: 'x' },
    });
    assert.equal(axumGenerate.status, 404, `POST /workflows/generate sem flag: veio ${axumGenerate.status}`);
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
    console.error(`[rust-writes:workflows] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
