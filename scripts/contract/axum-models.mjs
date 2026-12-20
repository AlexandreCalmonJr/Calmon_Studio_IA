#!/usr/bin/env node
/**
 * Contrato único do domínio `models` (26 rotas, Lote Q da Fase 4).
 *
 * Migradas (leitura pura, estado do Node via headers internos ou SELECT do
 * cofre; várias parciais, com o probe/estado do Node declarado no header do
 * `routes/models.rs`):
 *   POST /api/v1/models/detect-provider
 *   GET  /api/v1/models/huggingface/curated
 *   GET  /api/v1/models/agent-recommendations
 *   GET  /api/v1/models/vault
 *   as demais 16 rotas do router (ver MIGRATED_AUTH), incluindo as escritas do
 *   cofre/hardware/hybrid-config sob CALMON_RUST_WRITES=models.
 * Adiadas (rede externa, IA/download, estado do Node):
 *   as 6 restantes, listadas em DEFERRED.
 *
 * Para cada rota migrada: sucesso autenticado em Express sem proxy × Express com
 * proxy × Axum direto, 401 sem credencial e os erros do domínio (403 CSRF
 * cookie-only, 400 de JSON inválido, 400/503 de headers internos). Para as
 * adiadas: 401 idêntico off/on, Axum 404 (405 quando o caminho existe para outro
 * método) e nenhum aviso [axum-proxy].
 *
 * Sobe 2 Express (diretórios SQLite separados e semeados igualmente; o Axum lê o
 * do proxy) + 1 Axum em portas livres e encerra todos no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const DETECT = '/api/v1/models/detect-provider';
const CURATED = '/api/v1/models/huggingface/curated';
const RECOMMENDATIONS = '/api/v1/models/agent-recommendations';
const VAULT = '/api/v1/models/vault';
const HARDWARE = '/api/v1/models/hardware';

/** As 6 rotas adiadas (método, caminho, status esperado no Axum). */
const DEFERRED = [
  ['GET', '/api/v1/models', 404],
  ['PUT', '/api/v1/models/providers', 404],
  ['POST', '/api/v1/models/recommendations/apply', 404],
  ['GET', '/api/v1/models/huggingface/search', 404],
  ['POST', '/api/v1/models/huggingface/install', 404],
  ['POST', '/api/v1/models/calmon-ia/provision', 404],
];

/**
 * As 20 rotas migradas restantes (método, caminho): o Axum roda com
 * `CALMON_RUST_WRITES=models` e o 401 sem credencial prova a exposição sem
 * disparar escrita. O comportamento autenticado fica em
 * rust-writes-models-vault.mjs.
 */
const MIGRATED_AUTH = [
  ['GET', HARDWARE],
  ['PUT', HARDWARE],
  ['POST', '/api/v1/models/arena'],
  ['GET', '/api/v1/models/hybrid-config'],
  ['POST', '/api/v1/models/hybrid-config'],
  ['POST', '/api/v1/models/hybrid-config/test'],
  ['GET', '/api/v1/settings/provider-keys'],
  ['PUT', '/api/v1/settings/provider-keys/openai'],
  ['POST', '/api/v1/settings/provider-keys/openai/test'],
  ['POST', '/api/v1/settings/provider-keys/health'],
  ['POST', '/api/v1/settings/provider-keys/openai/default'],
  ['DELETE', '/api/v1/settings/provider-keys/openai'],
  ['POST', VAULT],
  ['DELETE', `${VAULT}/session_openai`],
  ['POST', `${VAULT}/session_openai/default`],
  ['POST', `${VAULT}/session_openai/test`],
];

const children = [];
const log = (message) => console.log(`[contract:axum:models] ${message}`);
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
  for (const entry of [...children].reverse()) {
    await stopTracked(entry);
  }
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

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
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

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.equal(json.status, 'authenticated', `auth/local inesperado: ${text}`);
  assert.ok(typeof json.session_token === 'string' && json.session_token.length > 0);
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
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
  const text = await response.text();
  assert.equal(response.status, 200, `change-password respondeu ${response.status}: ${text}`);
}

function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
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

/** Semeia as mesmas credenciais (metadados) nos dois diretórios SQLite. */
function seedVaultDatabase(dataDir) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Contrato models',
    assistantName: 'calmon',
  });
  try {
    store.upsertProviderVaultKey({
      key_id: 'session_openai',
      owner_user_id: 'admin',
      provider: 'openai',
      label: 'OpenAI Contrato',
      encrypted_api_key: 'nao-decifravel-no-contrato',
      masked_key: 'sk-***1',
      base_url: 'https://api.openai.com/v1',
      default_model: 'gpt-4o-mini',
      is_active: true,
      is_default: true,
    });
    store.upsertProviderVaultKey({
      key_id: 'session_groq',
      owner_user_id: 'admin',
      provider: 'groq',
      label: 'Groq Contrato',
      encrypted_api_key: 'nao-decifravel-no-contrato',
      masked_key: 'gsk_***2',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'llama-3.3-70b-versatile',
      is_active: true,
      is_default: false,
    });
  } finally {
    store.close();
  }
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-models-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-models-on-'));

  try {
    seedVaultDatabase(dataDirOff);
    seedVaultDatabase(dataDirOn);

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
    // `CALMON_RUST_WRITES=models` habilita as escritas do cofre/hardware no
    // proxy; o Axum do contrato recebe a mesma flag abaixo.
    const expressOnEntry = spawnTracked(
      'express-com-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOnPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressOnPort, dataDirOn, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          CALMON_RUST_WRITES: 'models',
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
        CALMON_RUST_WRITES: 'models',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // Desliga o probe do Ollama (sem serviço no contrato) antes de qualquer
    // rota do advisor: `providerConnectivity.ollama_connected = false` faz o
    // restante do domínio ser determinístico e rápido.
    for (const [base, headers] of [
      [expressOffBase, hOff],
      [expressOnBase, hOn],
    ]) {
      const providers = await fetchJson(base, '/api/v1/models/providers', {
        method: 'PUT',
        headers,
        body: { ollama_connected: false, huggingface_connected: true },
      });
      expectStatus(providers, 200, `PUT /models/providers (${base})`);
    }

    // ===================== rotas migradas =====================

    // --- POST /models/detect-provider (função pura) ---
    for (const apiKey of [
      'sk-ant-abc',
      'SK-OR-v1-xyz',
      'gsk_123',
      'xai-1',
      'xai_2',
      'nvapi-3',
      'sk-4',
      'AIzaSyNaoDetectado',
      '',
    ]) {
      const body = { api_key: apiKey };
      const off = await fetchJson(expressOffBase, DETECT, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, DETECT, { method: 'POST', headers: hOn, body });
      const axum = await fetchJson(axumBase, DETECT, { method: 'POST', headers: hOn, body });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${label} ${DETECT} (${apiKey || 'vazio'})`);
      }
      assert.deepEqual(on.json, off.json, `detect divergente (proxy × Express): ${apiKey}`);
      assert.deepEqual(axum.json, off.json, `detect divergente (Axum × Express): ${apiKey}`);
    }
    log(`PASS POST ${DETECT} → 9 chaves 200 × 3 backends`);

    const detect401Off = await fetchJson(expressOffBase, DETECT, { method: 'POST', body: {} });
    const detect401On = await fetchJson(expressOnBase, DETECT, { method: 'POST', body: {} });
    const detect401Axum = await fetchJson(axumBase, DETECT, { method: 'POST', body: {} });
    expectStatus(detect401Off, 401, `Express sem proxy ${DETECT}`);
    assert.deepEqual(detect401On.json, detect401Off.json, `401 divergente em ${DETECT}`);
    assert.deepEqual(detect401Axum.json, detect401Off.json, `401 Axum em ${DETECT}`);

    const detectCsrfOff = await fetchJson(expressOffBase, DETECT, {
      method: 'POST',
      headers: { cookie: sessionOff.cookie },
      body: {},
    });
    const detectCsrfOn = await fetchJson(expressOnBase, DETECT, {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: {},
    });
    const detectCsrfAxum = await fetchJson(axumBase, DETECT, {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: {},
    });
    expectStatus(detectCsrfOff, 403, `POST ${DETECT} cookie sem CSRF (Express)`);
    assert.deepEqual(detectCsrfOn.json, detectCsrfOff.json, '403 divergente (proxy × Express)');
    assert.deepEqual(detectCsrfAxum.json, detectCsrfOff.json, '403 divergente (Axum × Express)');

    const invalidJsonOff = await fetchJson(expressOffBase, DETECT, {
      method: 'POST',
      headers: hOff,
      rawBody: '{nao-e-json',
    });
    const invalidJsonOn = await fetchJson(expressOnBase, DETECT, {
      method: 'POST',
      headers: hOn,
      rawBody: '{nao-e-json',
    });
    const invalidJsonAxum = await fetchJson(axumBase, DETECT, {
      method: 'POST',
      headers: hOn,
      rawBody: '{nao-e-json',
    });
    expectStatus(invalidJsonOff, 400, `POST ${DETECT} JSON inválido (Express)`);
    assert.equal(invalidJsonOff.json.code, 'invalid_json');
    assert.deepEqual(invalidJsonOn.json, invalidJsonOff.json, '400 JSON divergente (proxy × Express)');
    assert.deepEqual(invalidJsonAxum.json, invalidJsonOff.json, '400 JSON divergente (Axum × Express)');
    log(`PASS POST ${DETECT} → 401/403/400 idênticos (Express off/on e Axum)`);

    // --- Perfil de hardware determinístico para curated/recommendations ---
    const profileBody = {
      profile: {
        id: 'nb-contrato',
        label: 'Notebook do Contrato',
        owner: 'Contrato',
        cpu: 'CPU de Contrato',
        ram_gb: 32,
        gpu_name: 'GPU de Contrato',
        vram_gb: 8,
        ollama_url: 'http://127.0.0.1:11434',
      },
    };
    const putOff = await fetchJson(expressOffBase, HARDWARE, {
      method: 'PUT',
      headers: hOff,
      body: profileBody,
    });
    const putOn = await fetchJson(expressOnBase, HARDWARE, {
      method: 'PUT',
      headers: hOn,
      body: profileBody,
    });
    expectStatus(putOff, 200, `PUT ${HARDWARE} (Express sem proxy)`);
    expectStatus(putOn, 200, `PUT ${HARDWARE} (Express com proxy)`);
    const activeProfileOff = putOff.json.profiles.find((profile) => profile.is_active);
    const activeProfileOn = putOn.json.profiles.find((profile) => profile.is_active);
    assert.ok(activeProfileOff && activeProfileOn, 'perfil ativo na resposta do advisor');
    assert.deepEqual(activeProfileOn, activeProfileOff, 'perfil ativo divergente off/on');
    log('PASS PUT /models/hardware 200 off/on (escrita migrada sob CALMON_RUST_WRITES=models)');

    // --- GET /models/huggingface/curated (estado via header) ---
    const curatedOff = await fetchJson(expressOffBase, CURATED, { headers: hOff });
    const curatedOn = await fetchJson(expressOnBase, CURATED, { headers: hOn });
    const curatedAxum = await fetchJson(axumBase, CURATED, {
      headers: {
        ...hOn,
        'X-Calmon-Hf-Connected': '1',
        'X-Calmon-Hardware-Profile': headerSafeJson(activeProfileOn),
      },
    });
    expectStatus(curatedOff, 200, `Express sem proxy ${CURATED}`);
    expectStatus(curatedOn, 200, `Express com proxy ${CURATED}`);
    expectStatus(curatedAxum, 200, `Axum ${CURATED}`);
    assert.equal(curatedOff.json.length, 6, 'catálogo curado completo');
    assert.deepEqual(curatedOn.json, curatedOff.json, 'curated divergente (proxy × Express)');
    assert.deepEqual(curatedAxum.json, curatedOff.json, 'curated divergente (Axum × Express)');
    log(`PASS GET ${CURATED} → ${curatedOff.json.length} modelos × 3 backends`);

    const curatedAxumDisconnected = await fetchJson(axumBase, CURATED, {
      headers: { ...hOn, 'X-Calmon-Hf-Connected': '0' },
    });
    expectStatus(curatedAxumDisconnected, 200, `Axum ${CURATED} hf=0`);
    assert.deepEqual(curatedAxumDisconnected.json, [], 'hf desconectado devolve []');

    const curatedAxumMissing = await fetchJson(axumBase, CURATED, { headers: hOn });
    expectStatus(curatedAxumMissing, 503, `Axum ${CURATED} sem header`);
    const curatedAxumInvalid = await fetchJson(axumBase, CURATED, {
      headers: { ...hOn, 'X-Calmon-Hf-Connected': '1', 'X-Calmon-Hardware-Profile': '{nao-json' },
    });
    expectStatus(curatedAxumInvalid, 400, `Axum ${CURATED} perfil inválido`);

    // --- GET /models/agent-recommendations (estado via header) ---
    const recsOff = await fetchJson(expressOffBase, RECOMMENDATIONS, { headers: hOff });
    const recsOn = await fetchJson(expressOnBase, RECOMMENDATIONS, { headers: hOn });
    expectStatus(recsOff, 200, `Express sem proxy ${RECOMMENDATIONS}`);
    expectStatus(recsOn, 200, `Express com proxy ${RECOMMENDATIONS}`);
    assert.deepEqual(recsOn.json, recsOff.json, 'recommendations divergente (proxy × Express)');
    assert.ok(Object.keys(recsOff.json).length > 0, 'há recomendações para os agentes seed');

    const compactRecs = Object.entries(recsOff.json).map(([role, value]) => ({
      agent_role: role,
      recommended_model: value.model,
      reason: value.reason,
      execution_mode: value.execution_mode,
    }));
    const recsAxum = await fetchJson(axumBase, RECOMMENDATIONS, {
      headers: { ...hOn, 'X-Calmon-Agent-Recommendations': headerSafeJson(compactRecs) },
    });
    expectStatus(recsAxum, 200, `Axum ${RECOMMENDATIONS}`);
    assert.deepEqual(recsAxum.json, recsOff.json, 'recommendations divergente (Axum × Express)');
    log(
      `PASS GET ${RECOMMENDATIONS} → ${compactRecs.length} agentes × 3 backends`
    );

    const recsAxumMissing = await fetchJson(axumBase, RECOMMENDATIONS, { headers: hOn });
    expectStatus(recsAxumMissing, 503, `Axum ${RECOMMENDATIONS} sem header`);
    const recsAxumInvalid = await fetchJson(axumBase, RECOMMENDATIONS, {
      headers: { ...hOn, 'X-Calmon-Agent-Recommendations': '[{"agent_role":1}]' },
    });
    expectStatus(recsAxumInvalid, 400, `Axum ${RECOMMENDATIONS} header inválido`);

    // --- GET /models/vault (SELECT de metadados em cópias do banco) ---
    const vaultOff = await fetchJson(expressOffBase, VAULT, { headers: hOff });
    const vaultOn = await fetchJson(expressOnBase, VAULT, { headers: hOn });
    const vaultAxum = await fetchJson(axumBase, VAULT, { headers: hOn });
    expectStatus(vaultOff, 200, `Express sem proxy ${VAULT}`);
    expectStatus(vaultOn, 200, `Express com proxy ${VAULT}`);
    expectStatus(vaultAxum, 200, `Axum ${VAULT}`);
    assert.equal(vaultOff.json.keys.length, 2, 'duas credenciais semeadas');
    assert.equal(vaultOff.json.keys[0].key_id, 'session_openai', 'default primeiro');
    assert.equal(vaultOff.json.keys[0].provider_name, 'OpenAI (GPT)');
    assert.equal(vaultOff.json.keys[0].preferred_model, 'gpt-4o-mini');
    assert.deepEqual(vaultOn.json, vaultOff.json, 'vault divergente (proxy × Express)');
    assert.deepEqual(vaultAxum.json, vaultOff.json, 'vault divergente (Axum × Express)');
    assert.equal(vaultAxum.text.includes('encrypted_api_key'), false, 'chave cifrada nunca sai');
    log(`PASS GET ${VAULT} → ${vaultOff.json.keys.length} credenciais × 3 backends`);

    // --- 401 das 4 migradas (off/on/Axum) ---
    for (const [method, route] of [
      ['GET', CURATED],
      ['GET', RECOMMENDATIONS],
      ['GET', VAULT],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }
    log('PASS 401 nas 4 rotas migradas (Express off/on e Axum idênticos)');

    // --- 401 das 16 restantes migradas (sob flag): Axum expõe, Express também ---
    for (const [method, route] of MIGRATED_AUTH) {
      const hasBody = method !== 'GET' && method !== 'DELETE';
      const off = await fetchJson(expressOffBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      const on = await fetchJson(expressOnBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `${method} ${route}: 401 divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      expectStatus(axum, 401, `Axum ${method} ${route}`);
      assert.deepEqual(axum.json, off.json, `${method} ${route}: 401 divergente (Axum × Express)`);
    }
    log(`PASS 401 nas ${MIGRATED_AUTH.length} rotas migradas restantes (Axum × Express)`);

    // ===================== rotas adiadas =====================
    for (const [method, route, axumStatus] of DEFERRED) {
      const hasBody = method !== 'GET' && method !== 'DELETE';
      const off = await fetchJson(expressOffBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      const on = await fetchJson(expressOnBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      expectStatus(off, 401, `Express sem proxy ${method} ${route}`);
      assert.deepEqual(on.json, off.json, `${method} ${route}: 401 divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, route, {
        method,
        // Sessão válida só para atravessar o middleware do caminho que existe
        // em outro método (POST /models/vault → 405); no 404 o fallback ignora.
        headers: hOn,
        ...(hasBody ? { body: {} } : {}),
      });
      assert.equal(
        axum.status,
        axumStatus,
        `Axum ${method} ${route}: esperado ${axumStatus}, veio ${axum.status}: ${axum.text}`
      );
    }
    log(`PASS ${DEFERRED.length} rotas adiadas → 401 off/on idênticos · Axum 404/405`);

    // Nenhum fallback silencioso durante o contrato inteiro.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log(`PASS domínio models completo (26 rotas: 20 migradas, 6 adiadas documentadas)`);
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:models] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
