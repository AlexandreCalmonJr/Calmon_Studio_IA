#!/usr/bin/env node
/**
 * Contrato único do domínio `models` (26 rotas, Lote Q da Fase 4).
 *
 * Migradas: as 20 rotas de ALL_ROUTES (`migrated: true`), incluindo as
 * escritas do cofre/hardware/hybrid-config sob CALMON_RUST_WRITES=models e as
 * sondas HTTP (provider-keys test/health, vault test, hybrid-config test),
 * comparadas autenticadas contra o Express: os registros semeados não
 * decifram, então caem nos caminhos determinísticos do Node, sem rede.
 * Ações externas não executadas por este contrato (busca pública/download):
 *   permanecem em DEFERRED para que o teste não consuma rede nem baixe modelos.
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

/**
 * As 26 rotas do domínio (método, caminho, `migrated`).
 *
 * `migrated: true` só para rota provada neste contrato: o Axum responde o
 * mesmo 401 do Express sem credencial (as escritas rodam com
 * `CALMON_RUST_WRITES=models`, então nenhuma dispara). O comportamento
 * autenticado das escritas do cofre fica em rust-writes-models-vault.mjs.
 * As adiadas ainda não existem no Axum (`axumStatus` esperado).
 */
const ALL_ROUTES = [
  { method: 'POST', route: DETECT, migrated: true },
  { method: 'GET', route: CURATED, migrated: true },
  { method: 'GET', route: RECOMMENDATIONS, migrated: true },
  { method: 'GET', route: VAULT, migrated: true },
  { method: 'GET', route: HARDWARE, migrated: true },
  { method: 'PUT', route: HARDWARE, migrated: true },
  { method: 'POST', route: '/api/v1/models/arena', migrated: true },
  { method: 'GET', route: '/api/v1/models/hybrid-config', migrated: true },
  { method: 'POST', route: '/api/v1/models/hybrid-config', migrated: true },
  { method: 'POST', route: '/api/v1/models/hybrid-config/test', migrated: true },
  { method: 'GET', route: '/api/v1/settings/provider-keys', migrated: true },
  { method: 'PUT', route: '/api/v1/settings/provider-keys/openai', migrated: true },
  { method: 'POST', route: '/api/v1/settings/provider-keys/openai/test', migrated: true },
  { method: 'POST', route: '/api/v1/settings/provider-keys/health', migrated: true },
  { method: 'POST', route: '/api/v1/settings/provider-keys/openai/default', migrated: true },
  { method: 'DELETE', route: '/api/v1/settings/provider-keys/openai', migrated: true },
  { method: 'POST', route: VAULT, migrated: true },
  { method: 'DELETE', route: `${VAULT}/session_openai`, migrated: true },
  { method: 'POST', route: `${VAULT}/session_openai/default`, migrated: true },
  { method: 'POST', route: `${VAULT}/session_openai/test`, migrated: true },
  { method: 'GET', route: '/api/v1/models', migrated: true },
  { method: 'PUT', route: '/api/v1/models/providers', migrated: false, axumStatus: 404 },
  { method: 'POST', route: '/api/v1/models/recommendations/apply', migrated: false, axumStatus: 404 },
  // Handlers nativos: o contrato verifica apenas validação de entrada (400),
  // sem chamar o Hub externo nem iniciar um download real no Ollama.
  { method: 'GET', route: '/api/v1/models/huggingface/search', migrated: false, axumStatus: 400 },
  { method: 'POST', route: '/api/v1/models/huggingface/install', migrated: false, axumStatus: 400 },
  { method: 'POST', route: '/api/v1/models/calmon-ia/provision', migrated: false, axumStatus: 404 },
];

const MIGRATED_ROUTES = ALL_ROUTES.filter((entry) => entry.migrated);
const DEFERRED = ALL_ROUTES.filter((entry) => !entry.migrated);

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

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Campos de cota que são memória do processo Node (`tokenQuotaManager`) e não
 * têm estado equivalente no Axum (diferença declarada no header de
 * `routes/models.rs`): normalizados nos dois lados.
 */
const QUOTA_KEYS = new Set(['daily_token_limit', 'tokens_used_today', 'rate_limited_until']);

/** Normalização declarada: timestamps ISO viram `<ts>` (relógios distintos). */
function normalize(value, key = '') {
  if (QUOTA_KEYS.has(key)) return `<${key}>`;
  if (typeof value === 'string') return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, item]) => [entryKey, normalize(item, entryKey)])
    );
  }
  return value;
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
    // Mesma chave mestra nos dois processos: o cofre semeado não decifra de
    // qualquer forma, mas as rotas de sonda exigem a chave configurada.
    KEYVAULT_MASTER_KEY: 'contract-models-master-key-0123456789',
    // Sem probe real do Gemini: o health responde `gemini_health: null`.
    GEMINI_API_KEY: '',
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
  assert.equal(ALL_ROUTES.length, 26, 'o contrato precisa cobrir as 26 rotas do domínio');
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
        KEYVAULT_MASTER_KEY: 'contract-models-master-key-0123456789',
        GEMINI_API_KEY: '',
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

    // --- GET /models (inventário; estado do Node via headers) ---
    // O advisor de hardware do Express é a fonte do estado de conectividade e
    // do perfil ativo; a config híbrida vem do GET equivalente.
    const hardwareForInventory = await fetchJson(expressOffBase, HARDWARE, { headers: hOff });
    expectStatus(hardwareForInventory, 200, `GET ${HARDWARE} (estado do inventário)`);
    const hybridForInventory = await fetchJson(
      expressOffBase,
      '/api/v1/models/hybrid-config',
      { headers: hOff }
    );
    expectStatus(hybridForInventory, 200, 'GET /models/hybrid-config (estado do inventário)');
    const inventoryState = {
      profiles: hardwareForInventory.json.profiles,
      active_profile_id: hardwareForInventory.json.active_profile_id,
      provider_connectivity: {
        ollama_connected: hardwareForInventory.json.providers.ollama_connected,
        huggingface_connected: hardwareForInventory.json.providers.huggingface_connected,
        gemini_connected: hardwareForInventory.json.providers.gemini_connected,
      },
      ollama_probe: {
        reachable: hardwareForInventory.json.providers.ollama_reachable,
        latencyMs: hardwareForInventory.json.providers.ollama_latency_ms,
        models: [],
      },
    };
    const inventoryOff = await fetchJson(expressOffBase, '/api/v1/models', { headers: hOff });
    const inventoryAxum = await fetchJson(axumBase, '/api/v1/models', {
      headers: {
        ...hOn,
        'X-Calmon-Hardware-State': headerSafeJson(inventoryState),
        'X-Calmon-Hybrid-Config': headerSafeJson(hybridForInventory.json),
      },
    });
    expectStatus(inventoryOff, 200, 'Express sem proxy GET /models');
    expectStatus(inventoryAxum, 200, 'Axum GET /models');
    assert.deepEqual(inventoryAxum.json, inventoryOff.json, 'inventário divergente (Axum × Express)');
    assert.equal(inventoryOff.json.status, 'online');
    assert.equal(inventoryOff.json.local_models.length, 0);
    log('PASS GET /models → inventário idêntico (Axum × Express)');

    // --- probes HTTP migradas: provider-keys test/health, vault test e
    // hybrid-config/test. Os registros semeados não decifram no contrato, então
    // todas as sondas caem nos caminhos determinísticos do Node (sem rede). ---
    const probeCases = [
      ['POST', '/api/v1/settings/provider-keys/openai/test', 400],
      ['POST', '/api/v1/settings/provider-keys/health', 200],
      ['POST', '/api/v1/models/vault/session_openai/test', 400],
    ];
    for (const [method, route, status] of probeCases) {
      const off = await fetchJson(expressOffBase, route, { method, headers: hOff, body: {} });
      const on = await fetchJson(expressOnBase, route, { method, headers: hOn, body: {} });
      const axum = await fetchJson(axumBase, route, { method, headers: hOn, body: {} });
      expectStatus(off, status, `Express sem proxy ${method} ${route}`);
      expectStatus(on, status, `Express com proxy ${method} ${route}`);
      expectStatus(axum, status, `Axum ${method} ${route}`);
      assert.deepEqual(
        normalize(on.json),
        normalize(off.json),
        `${route}: divergente (proxy × Express)`
      );
      assert.deepEqual(
        normalize(axum.json),
        normalize(off.json),
        `${route}: divergente (Axum × Express)`
      );
    }
    const healthOff = await fetchJson(
      expressOffBase,
      '/api/v1/settings/provider-keys/health',
      { method: 'POST', headers: hOff, body: {} }
    );
    assert.equal(healthOff.json.results.length, 2, 'dois provedores configurados no seed');

    // POST /models/hybrid-config/test: o ramo Gemini sem GEMINI_API_KEY é
    // determinístico; o ramo externo sem chave resolve a URL default.
    for (const providerName of ['gemini', 'openai']) {
      const body = { provider_name: providerName };
      const off = await fetchJson(expressOffBase, '/api/v1/models/hybrid-config/test', {
        method: 'POST',
        headers: hOff,
        body,
      });
      const on = await fetchJson(expressOnBase, '/api/v1/models/hybrid-config/test', {
        method: 'POST',
        headers: hOn,
        body,
      });
      const axum = await fetchJson(axumBase, '/api/v1/models/hybrid-config/test', {
        method: 'POST',
        headers: { ...hOn, 'X-Calmon-Hybrid-Config': '{}' },
        body,
      });
      expectStatus(off, 200, `Express sem proxy hybrid-config/test (${providerName})`);
      expectStatus(on, 200, `Express com proxy hybrid-config/test (${providerName})`);
      expectStatus(axum, 200, `Axum hybrid-config/test (${providerName})`);
      assert.deepEqual(
        on.json,
        off.json,
        `hybrid-config/test divergente (proxy × Express): ${providerName}`
      );
      assert.deepEqual(
        axum.json,
        off.json,
        `hybrid-config/test divergente (Axum × Express): ${providerName}`
      );
    }
    log('PASS probes migradas → provider-keys test/health, vault test e hybrid-config/test × 3 backends');

    // --- 401 nas 20 rotas migradas (off/on/Axum) ---
    for (const { method, route } of MIGRATED_ROUTES) {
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
    log(`PASS 401 nas ${MIGRATED_ROUTES.length} rotas migradas (Express off/on e Axum idênticos)`);

    // ===================== rotas adiadas =====================
    for (const { method, route, axumStatus } of DEFERRED) {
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
    log(`PASS ${DEFERRED.length} rotas sem ação externa → 401 off/on idênticos · Axum conforme contrato 400/404/405`);

    // Nenhum fallback silencioso durante o contrato inteiro.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log(
      `PASS domínio models completo (${ALL_ROUTES.length} rotas: ${MIGRATED_ROUTES.length} migradas, ${DEFERRED.length} adiadas documentadas)`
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
    console.error(`[contract:axum:models] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
