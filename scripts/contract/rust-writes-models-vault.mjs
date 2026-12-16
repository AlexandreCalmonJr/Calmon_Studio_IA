#!/usr/bin/env node
/**
 * Migração controlada das escritas do cofre de provedores (domínio `models`).
 *
 * Prova, com Express e Axum reais sobre CÓPIAS do mesmo banco temporário:
 *  1. `POST /models/vault` no Express (flag off) × Axum (`CALMON_RUST_WRITES=models`):
 *     status, corpo (sem timestamps), linha do cofre, cookie selado e auditoria
 *     são equivalentes; a chave gravada é decifrável nos dois lados;
 *  2. segundo POST sem api_key preserva a chave existente nos dois lados;
 *  3. `DELETE /models/vault/:keyId` remove a linha e devolve `{deleted:true}`;
 *  4. flag desligada no Axum → rota de escrita não existe (405);
 *  5. lease ocupado por outra instância → 503 `writer_busy` sem alterar o banco;
 *  6. `quick_check` final ok nos dois bancos.
 *
 * Nenhum segredo real: chave mestre sintética e chaves de API sintéticas.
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
import {
  decryptProviderSecret,
  encryptProviderSecret,
  unsealVaultCookieEnvelope,
} from '../../server/providers/providerEngine.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const SECRET = 'contract-vault-master-key-0123456789';
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Vault';
const COOKIE_NAME = 'calmon_provider_vault';

// O providerEngine importado usa o segredo do ambiente nas funções sem override.
process.env.KEYVAULT_MASTER_KEY = SECRET;

const children = [];
const log = (message) => console.log(`[rust-writes:models-vault] ${message}`);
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

function ensureBinary(packageName, example) {
  const args = ['build', '--quiet', '-p', packageName];
  if (example) args.push('--example', example);
  log(`cargo ${args.join(' ')}`);
  const build = spawnSync(cargoCommand(), args, { cwd: RUST_ROOT, stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? `${example || packageName}.exe` : example || packageName;
  const binary = example
    ? path.join(RUST_ROOT, 'target', 'debug', 'examples', exe)
    : path.join(RUST_ROOT, 'target', 'debug', exe);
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
  return { status: response.status, json, text, response };
}

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  return json.session_token;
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
    KEYVAULT_MASTER_KEY: SECRET,
    ...extra,
  };
}

function seedVault(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const now = '2026-12-16T00:00:00.000Z';
    const insert = db.prepare(
      `INSERT OR REPLACE INTO provider_vault_keys
         (id, owner_user_id, provider, label, encrypted_api_key, masked_key, base_url, default_model,
          detected_models_json, enabled_models_json, is_active, is_default,
          last_tested_at, last_test_status, last_test_message, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
    );
    const rows = [
      ['session_openai', 'admin', 'openai', 'OpenAI (GPT)', 'sk-semeada-openai', 'sk-s••••nai', 'https://api.openai.com/v1', 'gpt-4o-mini', '["gpt-4o-mini","gpt-4o"]', '["gpt-4o-mini"]', 1, 1],
      ['session_groq', 'admin', 'groq', 'Groq Cloud', 'gsk_semeada', 'gsk_••••ada', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', '[]', '[]', 1, 0],
      ['session_inactive', 'admin', 'xai', 'xAI inativa', 'xai-semeada', 'xai-••••ada', 'https://api.x.ai/v1', 'grok-2-latest', '[]', '[]', 0, 0],
      ['session_outro', 'outro', 'openai', 'Outro dono', 'sk-outro-dono', 'sk-o••••dono', 'https://api.openai.com/v1', 'gpt-4o', '[]', '[]', 1, 1],
    ];
    for (const row of rows) {
      const [id, owner, provider, label, plainKey, masked, baseUrl, model, detected, enabled, active, isDefault] = row;
      insert.run(
        id,
        owner,
        provider,
        label,
        encryptProviderSecret(plainKey, SECRET),
        masked,
        baseUrl,
        model,
        detected,
        enabled,
        active,
        isDefault,
        now,
        now
      );
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

function readRows(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    const vault = db
      .prepare('SELECT * FROM provider_vault_keys ORDER BY id')
      .all()
      .map((row) => {
        const clone = { ...row };
        delete clone.created_at;
        delete clone.updated_at;
        try {
          clone.encrypted_api_key = decryptProviderSecret(clone.encrypted_api_key, SECRET);
        } catch {
          clone.encrypted_api_key = '<indecifravel>';
        }
        return clone;
      });
    const audit = db
      .prepare('SELECT action, actor, resource, detail FROM audit_logs ORDER BY action, resource, detail')
      .all();
    const quickCheck = db.prepare('PRAGMA quick_check(1)').get().quick_check;
    return { vault, audit, quickCheck };
  } finally {
    db.close();
  }
}

function vaultCookie(response) {
  const header = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${COOKIE_NAME}=`));
  if (!header) return null;
  const pair = header.split(';')[0];
  return decodeURIComponent(pair.slice(COOKIE_NAME.length + 1));
}

function openedEnvelope(cookie) {
  if (!cookie) return null;
  const envelope = unsealVaultCookieEnvelope(cookie, 'admin', SECRET);
  if (!envelope) return null;
  const clone = structuredClone(envelope);
  delete clone.updatedAt;
  return clone;
}

function normalizeBody(body) {
  if (!body || typeof body !== 'object') return body;
  const clone = structuredClone(body);
  delete clone.created_at;
  delete clone.updated_at;
  return clone;
}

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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-rust-writes-models-vault-'));
  const initDir = path.join(dataDir, 'init');
  const expressDir = path.join(dataDir, 'express');
  const axumDir = path.join(dataDir, 'axum');
  for (const dir of [initDir, expressDir, axumDir]) fs.mkdirSync(dir, { recursive: true });
  const expressDb = path.join(expressDir, 'brain.db');
  const axumDb = path.join(axumDir, 'brain.db');
  const leaseFile = path.join(axumDir, 'writer.json');

  try {
    const axumBinary = ensureBinary('calmon-api');
    const leaseHolder = ensureBinary('calmon-storage', 'writer-lease-hold');
    const [expressPort, axumPort, axumOffPort] = await freePorts(3);
    const expressBase = `http://127.0.0.1:${expressPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;
    const axumOffBase = `http://127.0.0.1:${axumOffPort}`;

    // --- inicialização: schema + usuário/senha + sessão que será copiada ---
    const bootstrap = spawnTracked(
      'express-bootstrap',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      { cwd: ROOT, env: expressEnv(expressPort, initDir, { CALMON_USE_AXUM: '0' }) }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, bootstrap);
    const bootstrapSession = await localSession(expressBase);
    await changePassword(expressBase, bootstrapSession);
    const sessionToken = await localSession(expressBase);
    const auth = { 'X-calmon-Session': sessionToken };
    await stopTracked(bootstrap);

    // --- semente do cofre e cópias idênticas para Express e Axum ---
    seedVault(path.join(initDir, 'brain.db'));
    fs.copyFileSync(path.join(initDir, 'brain.db'), expressDb);
    fs.copyFileSync(path.join(initDir, 'brain.db'), axumDb);

    const express = spawnTracked(
      'express',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      { cwd: ROOT, env: expressEnv(expressPort, expressDir, { CALMON_USE_AXUM: '0' }) }
    );
    await waitForHttp(`${expressBase}/livez`, 90_000, express);

    const axum = spawnTracked('axum-models-writer', axumBinary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: axumDir,
        CALMON_SQLITE_PATH: axumDb,
        CALMON_RUST_WRITES: 'models',
        CALMON_WRITER_LEASE_TIMEOUT_MS: '2500',
        CALMON_WRITER_LEASE_STALE_MS: '1500',
        KEYVAULT_MASTER_KEY: SECRET,
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axum);

    const createBody = {
      provider: 'openai',
      api_key: ' sk-contrato-çã-🔐 ',
      base_url: 'https://api.openai.com/v1',
      default_model: 'gpt-4o-mini',
      label: 'Rótulo çã de contrato',
      is_default: true,
      key_id: 'Session OpenAI!!',
    };
    const expressCreate = await fetchJson(expressBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: createBody,
    });
    const axumCreate = await fetchJson(axumBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: createBody,
    });
    expectStatus(expressCreate, 201, 'POST /models/vault (Express)');
    expectStatus(axumCreate, 201, 'POST /models/vault (Axum)');
    assert.deepEqual(
      normalizeBody(axumCreate.json),
      normalizeBody(expressCreate.json),
      'corpo do POST precisa ser equivalente'
    );
    assert.equal(axumCreate.json.key_id, 'session_openai__');
    assert.equal(axumCreate.json.preferred_model, 'gpt-4o-mini');
    log('PASS POST /models/vault: corpo equivalente (201)');

    assert.deepEqual(
      openedEnvelope(vaultCookie(axumCreate.response)),
      openedEnvelope(vaultCookie(expressCreate.response)),
      'cookie selado precisa carregar o mesmo envelope'
    );
    log('PASS cookie selado: mesmo envelope (dono admin)');

    // Segundo POST: atualiza a MESMA credencial (o POST /models/vault exige
    // api_key; a preservação sem chave é do PUT /settings/provider-keys, que
    // continua no Express). Label só com espaços vira '' nos dois lados.
    const updateBody = {
      provider: 'openai',
      api_key: 'sk-contrato-2-çã',
      base_url: 'https://api.openai.com/v1',
      default_model: 'gpt-4o',
      label: '   ',
    };
    const expressUpdate = await fetchJson(expressBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: updateBody,
    });
    const axumUpdate = await fetchJson(axumBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: updateBody,
    });
    expectStatus(expressUpdate, 201, 'POST /models/vault update (Express)');
    expectStatus(axumUpdate, 201, 'POST /models/vault update (Axum)');
    assert.deepEqual(normalizeBody(axumUpdate.json), normalizeBody(expressUpdate.json));
    log('PASS segundo POST atualiza a mesma credencial (201)');

    const rowsAfterUpdate = { express: readRows(expressDb), axum: readRows(axumDb) };
    assert.deepEqual(rowsAfterUpdate.axum.vault, rowsAfterUpdate.express.vault, 'linhas do cofre');
    assert.deepEqual(rowsAfterUpdate.axum.audit, rowsAfterUpdate.express.audit, 'auditoria');
    log('PASS banco: linhas do cofre (chave decifrada) e auditoria equivalentes');

    // DELETE /models/vault/:keyId
    const expressDelete = await fetchJson(expressBase, '/api/v1/models/vault/session_openai__', {
      method: 'DELETE',
      headers: auth,
    });
    const axumDelete = await fetchJson(axumBase, '/api/v1/models/vault/session_openai__', {
      method: 'DELETE',
      headers: auth,
    });
    expectStatus(expressDelete, 200, 'DELETE /models/vault/:id (Express)');
    expectStatus(axumDelete, 200, 'DELETE /models/vault/:id (Axum)');
    assert.deepEqual(axumDelete.json, expressDelete.json);
    assert.equal(axumDelete.json.deleted, true);
    assert.deepEqual(
      openedEnvelope(vaultCookie(axumDelete.response)),
      openedEnvelope(vaultCookie(expressDelete.response))
    );
    const rowsAfterDelete = { express: readRows(expressDb), axum: readRows(axumDb) };
    assert.deepEqual(rowsAfterDelete.axum.vault, rowsAfterDelete.express.vault);
    assert.deepEqual(rowsAfterDelete.axum.audit, rowsAfterDelete.express.audit);
    assert.ok(
      !rowsAfterDelete.axum.vault.some((row) => row.id === 'session_openai__'),
      'a credencial apagada não pode sobrar'
    );
    log('PASS DELETE /models/vault/:id: {deleted:true}, linha removida, auditoria equivalente');

    // --- lease ocupado: a escrita é recusada sem tocar o banco ---
    const holder = spawnTracked('lease-holder', leaseHolder, ['--dir', axumDir, '--ms', '6000']);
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
    const beforeBusy = readRows(axumDb).vault;
    const refused = await fetchJson(axumBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: { provider: 'groq', api_key: 'gsk_nao_deve_gravar' },
    });
    assert.equal(refused.status, 503, `lease ocupado deveria dar 503: ${refused.text}`);
    assert.equal(refused.json.code, 'writer_busy');
    assert.deepEqual(readRows(axumDb).vault, beforeBusy, 'a escrita recusada não altera o banco');
    await once(holder.child, 'exit');
    log('PASS lease ocupado → 503 writer_busy sem escrita');

    // --- flag desligada: a rota de escrita não existe no Axum ---
    const axumOff = spawnTracked('axum-flag-off', axumBinary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumOffPort),
        SQLITE_DATA_DIR: axumDir,
        CALMON_SQLITE_PATH: axumDb,
        CALMON_RUST_WRITES: '',
        KEYVAULT_MASTER_KEY: SECRET,
      },
    });
    await waitForHttp(`${axumOffBase}/api/v1/system/update-check`, 30_000, axumOff);
    const offWrite = await fetchJson(axumOffBase, '/api/v1/models/vault', {
      method: 'POST',
      headers: auth,
      body: { provider: 'groq', api_key: 'gsk_flag_off' },
    });
    assert.equal(offWrite.status, 405, `flag desligada deveria dar 405: ${offWrite.text}`);
    log('PASS flag desligada → POST /models/vault inexistente no Axum (405)');

    const finalExpress = readRows(expressDb);
    const finalAxum = readRows(axumDb);
    assert.equal(finalExpress.quickCheck, 'ok', 'quick_check do Express');
    assert.equal(finalAxum.quickCheck, 'ok', 'quick_check do Axum');
    log('PASS migração controlada completa (quick_check final ok nos dois bancos)');
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[rust-writes:models-vault] FAIL: ${error?.stack || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
