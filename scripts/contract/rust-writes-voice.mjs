#!/usr/bin/env node
/**
 * Migração controlada das escritas do domínio `voice` (Fase 4/5, Lote R).
 *
 * Prova, num banco temporário e com Express + Axum reais:
 *  1. `CALMON_RUST_WRITES=voice`: `DELETE /devices/:id` e `PUT /push/config` são
 *     atendidos pelo Axum via proxy, sem fallback, e a leitura Express seguinte
 *     confirma (o proxy recarrega a memória);
 *  2. segunda instância/sessão tentando escrever é recusada pelo lease;
 *  3. Axum morto → 503 `writer_unavailable`, NENHUM fallback para o Express e
 *     nada gravado;
 *  4. flag desligada → o Node volta a escrever e o Axum não expõe as rotas;
 *  5. `quick_check` final.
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-R';

const children = [];
const log = (message) => console.log(`[rust-writes:voice] ${message}`);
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
  return json.session_token;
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

function readSnapshot(dbFile, namespace) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
      .get(namespace);
    return row ? JSON.parse(row.payload_json) : null;
  } finally {
    db.close();
  }
}

function readPairedDevice(dbFile, id) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare('SELECT revoked_at FROM paired_devices WHERE id = ?').get(id) || null;
  } finally {
    db.close();
  }
}

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
  } finally {
    db.close();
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

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-voice-'));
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
      CALMON_RUST_WRITES: 'voice',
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
          CALMON_RUST_WRITES: 'voice',
        }),
      }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, expressOn);

    const axumOn = spawnTracked('axum-writes-on', binary, [], { cwd: RUST_ROOT, env: axumEnv });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOn);

    const token = await localSession(expressBase);
    await changePassword(expressBase, token);
    const auth = { 'X-calmon-Session': token };

    // (1) Pareia um dispositivo pelo Node (rota adiada) e apaga via Axum.
    const pairing = await fetchJson(expressBase, '/api/v1/devices', { headers: auth });
    expectStatus(pairing, 200, 'GET /devices antes do pareamento');
    const confirm = await fetchJson(expressBase, '/api/v1/devices/pair/confirm', {
      method: 'POST',
      headers: auth,
      body: {
        pairingCode: pairing.json.pairing.pairing_code,
        deviceName: 'Celular do Contrato',
        model: 'Android',
        osVersion: 'Android 15',
      },
    });
    expectStatus(confirm, 201, 'POST /devices/pair/confirm');
    const deviceId = confirm.json.device.id;

    const removed = await fetchJson(expressBase, `/api/v1/devices/${deviceId}`, {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(removed, 200, 'DELETE /devices/:id via Axum');
    assert.equal(removed.json.deleted, true);
    assert.deepEqual(removed.json.devices, []);
    const afterDelete = await fetchJson(expressBase, '/api/v1/devices', { headers: auth });
    assert.deepEqual(afterDelete.json.devices, [], 'o proxy precisa recarregar a memória');
    assert.ok(readPairedDevice(dbFile, deviceId)?.revoked_at, 'revoked_at gravado no SQLite');
    log('PASS escrita Axum → leitura Express (DELETE /devices/:id)');

    // (2) PUT /push/config via Axum → leitura Express e snapshot.
    const updated = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: auth,
      body: {
        webhook_url: 'https://example.com/hook',
        telegram_enabled: true,
        telegram_chat_id: '42',
        channels: { task_completed: false },
      },
    });
    expectStatus(updated, 200, 'PUT /push/config via Axum');
    assert.equal(updated.json.webhook_url, 'https://example.com/hook');
    assert.equal(updated.json.telegram_enabled, true);
    assert.equal(updated.json.telegram_chat_id, '42');
    assert.equal(updated.json.channels.task_completed, false);
    const pushRead = await fetchJson(expressBase, '/api/v1/push/config', { headers: auth });
    assert.equal(pushRead.json.webhook_url, 'https://example.com/hook');
    assert.equal(pushRead.json.telegram_enabled, true);
    assert.equal(readSnapshot(dbFile, 'push_bridge_config').webhook_url, 'https://example.com/hook');
    log('PASS escrita Axum → leitura Express (PUT /push/config)');

    // (3) Validação preservada: webhook local → 400 e nada gravado.
    const invalid = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: auth,
      body: { webhook_url: 'http://127.0.0.1/hook' },
    });
    expectStatus(invalid, 400, 'PUT /push/config webhook local');
    assert.equal(invalid.json.code, 'api_error');
    assert.equal(readSnapshot(dbFile, 'push_bridge_config').webhook_url, 'https://example.com/hook');
    log('PASS webhook local recusado (400) sem gravação');

    // (4) segunda instância: o lease está ocupado → escrita recusada.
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
    const refused = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: auth,
      body: { webhook_url: 'https://example.com/outro' },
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
      readSnapshot(dbFile, 'push_bridge_config').webhook_url,
      'https://example.com/hook',
      'a escrita recusada não pode gravar'
    );
    await waitExit(holder);
    const retried = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: auth,
      body: { webhook_url: 'https://example.com/outro' },
    });
    expectStatus(retried, 200, 'PUT /push/config após liberar o lease');
    assert.equal(retried.json.webhook_url, 'https://example.com/outro');
    log(`PASS segunda instância recusada (${refused.status} ${refused.json.code}); retry 200`);

    // (5) Axum morto: 503 sem fallback e nada gravado.
    await stopTracked(axumOn);
    const unavailable = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: auth,
      body: { webhook_url: 'https://example.com/nao-grava' },
    });
    expectStatus(unavailable, 503, 'PUT /push/config com Axum morto');
    assert.equal(unavailable.json.code, 'writer_unavailable');
    assert.equal(
      readSnapshot(dbFile, 'push_bridge_config').webhook_url,
      'https://example.com/outro',
      'sem Axum a escrita NÃO pode cair no Express'
    );
    log('PASS Axum morto → 503 writer_unavailable, sem fallback e sem gravação');

    // (6) flag DESLIGADA: Node volta a escrever; Axum sem a flag não expõe.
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
    const tokenOff = await localSession(expressBase);
    const authOff = { 'X-calmon-Session': tokenOff };

    const nodeWrite = await fetchJson(expressBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: authOff,
      body: { webhook_url: 'https://example.com/node' },
    });
    expectStatus(nodeWrite, 200, 'PUT pelo Express com a flag desligada');
    assert.equal(nodeWrite.json.webhook_url, 'https://example.com/node');
    assert.equal(readSnapshot(dbFile, 'push_bridge_config').webhook_url, 'https://example.com/node');
    log('PASS flag desligada → Node atende e grava (200)');

    const axumOff = spawnTracked('axum-writes-off', binary, [], {
      cwd: RUST_ROOT,
      env: { ...axumEnv, CALMON_RUST_WRITES: '' },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumOff);
    const boundaryPut = await fetchJson(axumBase, '/api/v1/push/config', {
      method: 'PUT',
      headers: authOff,
      body: {},
    });
    expectStatus(boundaryPut, 405, 'PUT /push/config no Axum sem flag');
    const boundaryDelete = await fetchJson(axumBase, '/api/v1/devices/dev_x', {
      method: 'DELETE',
      headers: authOff,
    });
    expectStatus(boundaryDelete, 404, 'DELETE /devices/:id no Axum sem flag');
    const readOff = await fetchJson(axumBase, '/api/v1/voice/local-models', {
      headers: authOff,
    });
    expectStatus(readOff, 200, 'GET /voice/local-models no Axum sem flag (leitura migrada)');
    log('PASS Axum sem flag → escritas 405/404, leitura 200');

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
    console.error(`[rust-writes:voice] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
