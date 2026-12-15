#!/usr/bin/env node
/**
 * Migração controlada do domínio `skills` (Fase 5, porta G9).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=skills`: as 6 rotas de escrita são atendidas pelo
 *     Axum (via proxy do Express, que nunca cai no handler Express de escrita);
 *  2. escrita via Axum → leitura via Express confirma (snapshot relido);
 *  3. segunda instância/sessão tentando escrever skills é recusada pelo lease;
 *  4. crash do Axum NO MEIO de uma transação (hook só de debug) → reabrir,
 *     `quick_check` ok e nenhum estado parcial (rollback do WAL);
 *  5. flag desligada → o Node volta a escrever e o Axum não expõe as rotas;
 *  6. `quick_check` final.
 *
 * Sobe 3 processos Express e 4 Axum ao longo do script (sequenciais) e encerra
 * tudo no finally. Nenhum banco real é tocado: só um diretório temporário.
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-G9';

const children = [];
const log = (message) => console.log(`[rust-writes:skills] ${message}`);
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

function skillInList(response, id) {
  expectStatus(response, 200, `GET /skills (${id})`);
  assert.ok(Array.isArray(response.json), 'GET /skills deveria devolver array');
  return response.json.find((skill) => skill.id === id);
}

function inspectDatabase(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    return {
      quickCheck: db.prepare('PRAGMA quick_check(1)').get().quick_check,
      partialSkill: db
        .prepare("SELECT COUNT(*) AS total FROM skills WHERE id = 'skill_crash_partial'")
        .get().total,
      snapshot: db
        .prepare("SELECT payload_json FROM app_state_snapshots WHERE namespace = 'skills_list'")
        .get()?.payload_json ?? null,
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-skills-'));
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
      CALMON_RUST_WRITES: 'skills',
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
          CALMON_RUST_WRITES: 'skills',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    let axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const session = await localSession(expressBase);
    await changePassword(expressBase, session.token);
    const auth = { 'X-calmon-Session': session.token };

    // (1) escrita via Axum (proxy) → (2) leitura via Express confirma.
    const created = await fetchJson(expressBase, '/api/v1/skills/create', {
      method: 'POST',
      headers: auth,
      body: {
        id: 'skill_g9_created',
        name: 'G9 Criada',
        description: 'Criada pelo Axum sob lease.',
        domain: 'qa',
        instructions: 'Instruções da porta G9.',
        assigned_agents: ['calmon_master'],
      },
    });
    expectStatus(created, 201, 'POST /skills/create via Axum');
    assert.equal(created.json.id, 'skill_g9_created');
    assert.ok(skillInList(await fetchJson(expressBase, '/api/v1/skills', { headers: auth }), 'skill_g9_created'));
    log('PASS escrita Axum → leitura Express (create 201)');

    const toggled = await fetchJson(expressBase, '/api/v1/skills/skill_g9_created/toggle', {
      method: 'POST',
      headers: auth,
    });
    expectStatus(toggled, 200, 'POST /skills/:id/toggle via Axum');
    assert.equal(toggled.json.is_approved, false);
    assert.equal(
      skillInList(await fetchJson(expressBase, '/api/v1/skills', { headers: auth }), 'skill_g9_created')
        .is_approved,
      false
    );
    log('PASS escrita Axum → leitura Express (toggle 200, is_approved=false)');

    // (3) segunda instância/sessão: o lease está ocupado → escrita recusada.
    const holder = spawnTracked('lease-holder', leaseHolder, [
      '--dir',
      dataDir,
      '--ms',
      '6000',
    ]);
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

    const refused = await fetchJson(expressBase, '/api/v1/skills/skill_g9_created/toggle', {
      method: 'POST',
      headers: auth,
    });
    assert.ok(
      [409, 503].includes(refused.status),
      `segunda instância deveria ser recusada (409/503), veio ${refused.status}: ${refused.text}`
    );
    assert.ok(
      ['writer_busy', 'writer_lease_error', 'stale_epoch'].includes(refused.json.code),
      `envelope inesperado: ${refused.text}`
    );
    assert.equal(
      skillInList(await fetchJson(expressBase, '/api/v1/skills', { headers: auth }), 'skill_g9_created')
        .is_approved,
      false,
      'a escrita recusada não pode ter alterado o estado'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/skills/skill_g9_created/toggle', {
      method: 'POST',
      headers: auth,
    });
    expectStatus(retried, 200, 'toggle após liberar o lease');
    assert.equal(retried.json.is_approved, true);
    const epochAfter = JSON.parse(fs.readFileSync(leaseFile, 'utf8')).epoch;
    assert.ok(epochAfter > epochHeld, `epoch deveria avançar (${epochHeld} → ${epochAfter})`);
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); epoch ${epochHeld} → ${epochAfter}`);

    // (4) crash do Axum no meio da transação → WAL descarta o parcial.
    await stopTracked(axumOn);
    const beforeCrash = inspectDatabase(dbFile);
    assert.equal(beforeCrash.quickCheck, 'ok');

    const axumCrash = spawnTracked('axum-crash', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_TEST_CRASH_IN_TX: '1' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumCrash);

    const crashWrite = await fetchJson(expressBase, '/api/v1/skills/create', {
      method: 'POST',
      headers: auth,
      body: { id: 'skill_crash_should_not_exist', name: 'Não deve existir' },
    });
    assert.equal(
      crashWrite.status,
      503,
      `após o crash o proxy deve responder 503 (sem fallback), veio ${crashWrite.status}: ${crashWrite.text}`
    );
    assert.equal(crashWrite.json.code, 'writer_unavailable');
    const crashExit = await waitExit(axumCrash);
    assert.notEqual(crashExit, 0, 'o Axum deveria ter abortado no meio da transação');

    const afterCrash = inspectDatabase(dbFile);
    assert.equal(afterCrash.quickCheck, 'ok', 'quick_check após o crash');
    assert.equal(afterCrash.partialSkill, 0, 'skill parcial não pode sobreviver');
    assert.equal(afterCrash.snapshot, beforeCrash.snapshot, 'snapshot não pode ficar parcial');
    log(`PASS crash no meio da transação (exit ${crashExit}) → quick_check ok, sem estado parcial`);

    const axumAfter = spawnTracked('axum-after-crash', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumAfter);
    const afterRecovery = await fetchJson(expressBase, '/api/v1/skills/create', {
      method: 'POST',
      headers: auth,
      body: { id: 'skill_g9_after_crash', name: 'Depois do crash' },
    });
    expectStatus(afterRecovery, 201, 'escrita após recovery');
    assert.ok(
      skillInList(await fetchJson(expressBase, '/api/v1/skills', { headers: auth }), 'skill_g9_after_crash')
    );
    log('PASS escrita volta a funcionar após o crash');

    // (5) flag DESLIGADA: Node volta a escrever; Axum não expõe as rotas.
    await stopTracked(axumAfter);
    await stopTracked(expressOn);

    const expressOff = spawnTracked(
      'express-writes-off',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, {
          CALMON_USE_AXUM: '0',
          CALMON_RUST_WRITES: '',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOff);
    // Mesmo banco: a senha já foi trocada, não repete change-password.
    const sessionOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': sessionOff.token };
    const beforeOff = skillInList(
      await fetchJson(expressBase, '/api/v1/skills', { headers: authOff }),
      'skill_g9_created'
    );
    const nodeToggle = await fetchJson(expressBase, '/api/v1/skills/skill_g9_created/toggle', {
      method: 'POST',
      headers: authOff,
    });
    expectStatus(nodeToggle, 200, 'toggle pelo Express com a flag desligada');
    assert.equal(nodeToggle.json.is_approved, !beforeOff.is_approved, 'o Node deve ter escrito');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...axumEnv,
        CALMON_AXUM_PORT: String(axumOffPort),
        CALMON_RUST_WRITES: '',
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    const axumOffWrite = await fetchJson(
      axumOffBase,
      '/api/v1/skills/skill_g9_created/toggle',
      { method: 'POST', headers: authOff }
    );
    assert.equal(
      axumOffWrite.status,
      404,
      `flag desligada: o Axum não pode atender escrita, veio ${axumOffWrite.status}: ${axumOffWrite.text}`
    );
    log('PASS flag desligada → Node escreveu e Axum respondeu 404');

    const final = inspectDatabase(dbFile);
    assert.equal(final.quickCheck, 'ok', 'quick_check final');
    assert.equal(final.partialSkill, 0);
    log('PASS migração controlada completa (quick_check final ok)');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:skills] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
