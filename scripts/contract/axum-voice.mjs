#!/usr/bin/env node
/**
 * Contrato único do domínio `voice` (22 rotas, Lote R da Fase 4).
 *
 * Migradas (10 leituras + 7 escritas sob flag):
 *   GET  /api/v1/voice/briefing
 *   GET  /api/v1/voice/engines
 *   GET  /api/v1/voice/local-models
 *   POST /api/v1/voice/tts/sentences
 *   POST /api/v1/voice/tts
 *   POST /api/v1/voice/transcribe
 *   GET  /api/v1/push/config
 *   GET  /api/v1/companion/state
 *   GET  /api/v1/companion/script
 *   GET  /api/v1/devices
 *   PUT  /api/v1/push/config              (escrita sob flag; provada em rust-writes-voice)
 *   DELETE /api/v1/devices/:id            (escrita sob flag; provada em rust-writes-voice)
 *   POST /api/v1/push/test                (estado em memória; exercitada no Axum direto)
 *   POST /api/v1/companion/pair           (estado em memória; exercitada no Axum direto)
 *   POST /api/v1/companion/heartbeat      (auth própria; exercitada no Axum direto)
 *   POST /api/v1/devices/pair/init        (estado em memória; exercitada no Axum direto)
 *   POST /api/v1/devices/pair/confirm     (grava paired_devices; exercitada no Axum direto)
 * Adiadas (5): IA de conversa, comandos remotos e ZIP binário (listadas em DEFERRED).
 *
 * Para cada leitura migrada: sucesso autenticado em Express sem proxy × Express
 * com proxy × Axum direto (com o estado do proxy em header), 401 sem credencial,
 * 403 CSRF cookie-only e 400 de JSON/header inválido quando aplicável. Para as
 * adiadas e as 2 escritas sob flag: 401 idêntico off/on, Axum 401/404/405 e
 * nenhum aviso [axum-proxy].
 *
 * Sobe 2 Express (diretórios SQLite separados; o Axum lê o do proxy) + 1 Axum
 * em portas livres e encerra todos no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const BRIEFING = '/api/v1/voice/briefing';
const LOCAL_MODELS = '/api/v1/voice/local-models';
const SENTENCES = '/api/v1/voice/tts/sentences';
const PUSH_CONFIG = '/api/v1/push/config';
const COMPANION_STATE = '/api/v1/companion/state';
const COMPANION_SCRIPT = '/api/v1/companion/script';
const DEVICES = '/api/v1/devices';

/** As 5 rotas adiadas (método, caminho, status esperado no Axum). */
const DEFERRED = [
  ['POST', '/api/v1/voice/converse', 404],
  ['POST', '/api/v1/companion/commands', 404],
  ['POST', '/api/v1/companion/commands/rcmd_1/decide', 404],
  ['POST', '/api/v1/android-app/preview', 404],
  ['POST', '/api/v1/android-app/package.zip', 404],
];

/** As 7 escritas sob flag: sem credencial o Axum responde 401. */
const FLAG_WRITES = [
  ['PUT', PUSH_CONFIG],
  ['DELETE', '/api/v1/devices/dev_inexistente'],
  ['POST', '/api/v1/push/test'],
  ['POST', '/api/v1/companion/pair'],
  ['POST', '/api/v1/companion/heartbeat'],
  ['POST', '/api/v1/devices/pair/init'],
  ['POST', '/api/v1/devices/pair/confirm'],
];

const children = [];
const log = (message) => console.log(`[contract:axum:voice] ${message}`);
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
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-V';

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

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Normalização declarada: timestamps ISO viram `<ts>` (os processos têm relógios distintos). */
function normalize(value) {
  if (typeof value === 'string') return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/** Normalização declarada da sessão de pareamento (código aleatório + porta do processo). */
function normalizePairing(pairing) {
  if (!pairing || typeof pairing !== 'object') return pairing;
  return {
    ...pairing,
    pairing_code: '<code>',
    expires_at: '<ts>',
    server_url: '<url>',
    qr_payload: '<qr>',
  };
}

/** Normalização declarada de um dispositivo pareado (id/token/timestamps aleatórios). */
function normalizeDevice(device) {
  if (!device || typeof device !== 'object') return device;
  return {
    ...device,
    id: '<id>',
    token_hint: '<hint>',
    paired_at: '<ts>',
    last_seen: '<ts>',
  };
}

function salutationHour(greeting) {
  if (String(greeting).startsWith('Bom dia')) return 9;
  if (String(greeting).startsWith('Boa tarde')) return 14;
  return 20;
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-voice-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-voice-on-'));

  try {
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
    const expressOnEntry = spawnTracked(
      'express-com-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOnPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressOnPort, dataDirOn, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
          // Sem CALMON_RUST_WRITES: as 2 escritas continuam no Express.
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
        // Expõe as escritas do domínio (o proxy segue sem a flag).
        CALMON_RUST_WRITES: 'voice',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // ===================== leituras migradas =====================

    // --- GET /voice/briefing (estado via header + função pura) ---
    const briefingOff = await fetchJson(expressOffBase, BRIEFING, { headers: hOff });
    const briefingOn = await fetchJson(expressOnBase, BRIEFING, { headers: hOn });
    expectStatus(briefingOff, 200, `Express sem proxy ${BRIEFING}`);
    expectStatus(briefingOn, 200, `Express com proxy ${BRIEFING}`);
    const briefingState = {
      'X-Calmon-Assistant-Name': briefingOn.json.assistant_name,
      'X-Calmon-User-Name': briefingOn.json.user_name,
      'X-Calmon-Local-Hour': String(salutationHour(briefingOn.json.greeting)),
      'X-Calmon-Pending-Approvals': String(briefingOn.json.pending_approvals),
      'X-Calmon-Open-Incidents': String(briefingOn.json.open_incidents),
      'X-Calmon-Active-Workflows': String(briefingOn.json.active_workflows),
    };
    const briefingAxum = await fetchJson(axumBase, BRIEFING, {
      headers: { ...hOn, ...briefingState },
    });
    expectStatus(briefingAxum, 200, `Axum ${BRIEFING}`);
    const stripGeneratedAt = ({ generated_at, ...rest }) => rest;
    assert.deepEqual(stripGeneratedAt(briefingOn.json), stripGeneratedAt(briefingOff.json), 'briefing divergente (proxy × Express)');
    assert.deepEqual(stripGeneratedAt(briefingAxum.json), stripGeneratedAt(briefingOn.json), 'briefing divergente (Axum × Express)');
    assert.equal(briefingAxum.json.quick_prompts.length, 4);
    log(`PASS GET ${BRIEFING} → 200 × 3 backends`);

    // --- GET /voice/local-models (constante + env) ---
    const modelsOff = await fetchJson(expressOffBase, LOCAL_MODELS, { headers: hOff });
    const modelsOn = await fetchJson(expressOnBase, LOCAL_MODELS, { headers: hOn });
    const modelsAxum = await fetchJson(axumBase, LOCAL_MODELS, { headers: hOn });
    for (const [label, response] of [
      ['Express sem proxy', modelsOff],
      ['Express com proxy', modelsOn],
      ['Axum', modelsAxum],
    ]) {
      expectStatus(response, 200, `${label} ${LOCAL_MODELS}`);
    }
    assert.deepEqual(modelsOn.json, modelsOff.json, 'local-models divergente (proxy × Express)');
    assert.deepEqual(modelsAxum.json, modelsOff.json, 'local-models divergente (Axum × Express)');
    assert.equal(modelsOff.json.manifest.length, 2);
    log(`PASS GET ${LOCAL_MODELS} → 200 × 3 backends`);

    // --- POST /voice/tts/sentences (função pura) ---
    const TTS_TEXTS = [
      '```js\nconst x = 1;\n``` Depois **fale** isso: [doc](https://a.com/x) e veja https://b.com/y agora.',
      '# Título\n- item um\n- item dois\nTexto   com   espaços.',
      'Olá!  Tudo bem? Sim... vamos lá.',
      'Use `npm run x` e `y` no terminal [1].',
      'a``b `c` d',
    ];
    for (const text of TTS_TEXTS) {
      const body = { text };
      const off = await fetchJson(expressOffBase, SENTENCES, { method: 'POST', headers: hOff, body });
      const on = await fetchJson(expressOnBase, SENTENCES, { method: 'POST', headers: hOn, body });
      const axum = await fetchJson(axumBase, SENTENCES, { method: 'POST', headers: hOn, body });
      for (const [label, response] of [
        ['Express sem proxy', off],
        ['Express com proxy', on],
        ['Axum', axum],
      ]) {
        expectStatus(response, 200, `${label} ${SENTENCES} (${text.slice(0, 20)})`);
      }
      assert.deepEqual(on.json, off.json, `sentences divergente (proxy × Express): ${text}`);
      assert.deepEqual(axum.json, off.json, `sentences divergente (Axum × Express): ${text}`);
    }
    log(`PASS POST ${SENTENCES} → ${TTS_TEXTS.length} textos 200 × 3 backends`);

    const sentencesInvalidOff = await fetchJson(expressOffBase, SENTENCES, {
      method: 'POST',
      headers: hOff,
      rawBody: '{nao-e-json',
    });
    const sentencesInvalidOn = await fetchJson(expressOnBase, SENTENCES, {
      method: 'POST',
      headers: hOn,
      rawBody: '{nao-e-json',
    });
    const sentencesInvalidAxum = await fetchJson(axumBase, SENTENCES, {
      method: 'POST',
      headers: hOn,
      rawBody: '{nao-e-json',
    });
    expectStatus(sentencesInvalidOff, 400, `POST ${SENTENCES} JSON inválido (Express)`);
    assert.deepEqual(sentencesInvalidOn.json, sentencesInvalidOff.json, '400 JSON divergente (proxy × Express)');
    assert.deepEqual(sentencesInvalidAxum.json, sentencesInvalidOff.json, '400 JSON divergente (Axum × Express)');
    assert.equal(sentencesInvalidOff.json.code, 'invalid_json');
    log(`PASS POST ${SENTENCES} → 400 invalid_json × 3 backends`);

    // --- GET /push/config (estado via header) ---
    const pushOff = await fetchJson(expressOffBase, PUSH_CONFIG, { headers: hOff });
    const pushOn = await fetchJson(expressOnBase, PUSH_CONFIG, { headers: hOn });
    expectStatus(pushOff, 200, `Express sem proxy ${PUSH_CONFIG}`);
    expectStatus(pushOn, 200, `Express com proxy ${PUSH_CONFIG}`);
    assert.deepEqual(normalize(pushOn.json), normalize(pushOff.json), 'push/config divergente (proxy × Express)');
    const pushAxum = await fetchJson(axumBase, PUSH_CONFIG, {
      headers: { ...hOn, 'X-Calmon-Push-Config': headerSafeJson(pushOn.json) },
    });
    expectStatus(pushAxum, 200, `Axum ${PUSH_CONFIG}`);
    assert.deepEqual(pushAxum.json, pushOn.json, 'push/config divergente (Axum × Express)');
    log(`PASS GET ${PUSH_CONFIG} → 200 × 3 backends`);

    // --- GET /companion/state (estado via header) ---
    const companionOff = await fetchJson(expressOffBase, COMPANION_STATE, { headers: hOff });
    const companionOn = await fetchJson(expressOnBase, COMPANION_STATE, { headers: hOn });
    expectStatus(companionOff, 200, `Express sem proxy ${COMPANION_STATE}`);
    expectStatus(companionOn, 200, `Express com proxy ${COMPANION_STATE}`);
    const normalizedCompanion = (payload) => ({
      ...normalize(payload),
      pairing_code: '<code>',
      pairing_url: '<url>',
      qr_payload: '<qr>',
      expires_at: '<ts>',
    });
    assert.deepEqual(normalizedCompanion(companionOn.json), normalizedCompanion(companionOff.json), 'companion/state divergente (proxy × Express)');
    const companionAxum = await fetchJson(axumBase, COMPANION_STATE, {
      headers: { ...hOn, 'X-Calmon-Companion-State': headerSafeJson(companionOn.json) },
    });
    expectStatus(companionAxum, 200, `Axum ${COMPANION_STATE}`);
    assert.deepEqual(companionAxum.json, companionOn.json, 'companion/state divergente (Axum × Express)');
    log(`PASS GET ${COMPANION_STATE} → 200 × 3 backends`);

    // --- GET /companion/script (script gerado no Node, repassado em header) ---
    const scriptOff = await fetchJson(expressOffBase, COMPANION_SCRIPT, { headers: hOff });
    const scriptOn = await fetchJson(expressOnBase, COMPANION_SCRIPT, { headers: hOn });
    expectStatus(scriptOff, 200, `Express sem proxy ${COMPANION_SCRIPT}`);
    expectStatus(scriptOn, 200, `Express com proxy ${COMPANION_SCRIPT}`);
    const normalizeScript = (payload) =>
      String(payload.script)
        .split(payload.pairing_code)
        .join('<code>')
        .replace(/http:\/\/127\.0\.0\.1:\d+/g, '<hub>');
    assert.equal(normalizeScript(scriptOn.json), normalizeScript(scriptOff.json), 'script divergente (proxy × Express)');
    assert.equal(scriptOn.json.filename, 'calmon-companion.mjs');
    const scriptAxum = await fetchJson(axumBase, COMPANION_SCRIPT, {
      headers: { ...hOn, 'X-Calmon-Companion-Script': headerSafeJson(scriptOn.json) },
    });
    expectStatus(scriptAxum, 200, `Axum ${COMPANION_SCRIPT}`);
    assert.deepEqual(scriptAxum.json, scriptOn.json, 'script divergente (Axum × Express)');
    log(`PASS GET ${COMPANION_SCRIPT} → 200 × 3 backends`);

    // --- GET /devices (lista + sessão de pareamento) ---
    const devicesOff = await fetchJson(expressOffBase, DEVICES, { headers: hOff });
    const devicesOn = await fetchJson(expressOnBase, DEVICES, { headers: hOn });
    expectStatus(devicesOff, 200, `Express sem proxy ${DEVICES}`);
    expectStatus(devicesOn, 200, `Express com proxy ${DEVICES}`);
    assert.deepEqual(normalizePairing(devicesOn.json.pairing), normalizePairing(devicesOff.json.pairing), 'pairing divergente off/on');
    const devicesAxum = await fetchJson(axumBase, DEVICES, {
      headers: { ...hOn, 'X-Calmon-Devices-State': headerSafeJson(devicesOn.json) },
    });
    expectStatus(devicesAxum, 200, `Axum ${DEVICES}`);
    assert.deepEqual(devicesAxum.json, devicesOn.json, 'devices divergente (Axum × Express)');

    // Pareia um dispositivo real em cada Express (rota adiada, ainda no Node)
    // para que a lista de dispositivos não esteja vazia na comparação.
    for (const [base, headers] of [
      [expressOffBase, hOff],
      [expressOnBase, hOn],
    ]) {
      const state = await fetchJson(base, DEVICES, { headers });
      const confirm = await fetchJson(base, '/api/v1/devices/pair/confirm', {
        method: 'POST',
        headers,
        body: {
          pairingCode: state.json.pairing.pairing_code,
          deviceName: 'Celular do Contrato',
          model: 'Android',
          osVersion: 'Android 15',
        },
      });
      expectStatus(confirm, 201, `POST /devices/pair/confirm (${base})`);
    }
    const pairedOff = await fetchJson(expressOffBase, DEVICES, { headers: hOff });
    const pairedOn = await fetchJson(expressOnBase, DEVICES, { headers: hOn });
    assert.equal(pairedOff.json.devices.length, 1);
    assert.deepEqual(pairedOn.json.devices.map(normalizeDevice), pairedOff.json.devices.map(normalizeDevice), 'devices pareados divergentes off/on');
    const pairedAxum = await fetchJson(axumBase, DEVICES, {
      headers: { ...hOn, 'X-Calmon-Devices-State': headerSafeJson(pairedOn.json) },
    });
    assert.deepEqual(pairedAxum.json, pairedOn.json, 'devices pareados divergentes (Axum × Express)');
    log(`PASS GET ${DEVICES} → lista + pareamento × 3 backends`);

    // --- companion/push/devices migrados no Axum (estado em memória) ---
    {
      const pushTest = await fetchJson(axumBase, '/api/v1/push/test', {
        method: 'POST',
        headers: { ...hOn, 'X-Calmon-Push-Config': headerSafeJson(pushOn.json) },
        body: { channel: 'sentinel_alert', title: '  Alerta  ', body: '  Corpo  ' },
      });
      expectStatus(pushTest, 200, 'Axum POST /push/test');
      assert.equal(pushTest.json.notification.channel, 'sentinel_alert');
      assert.equal(pushTest.json.notification.title, 'Alerta');
      assert.equal(pushTest.json.notification.body, 'Corpo');
      assert.equal(
        pushTest.json.config.recent_notifications[0].id,
        pushTest.json.notification.id,
        'notificação nova entra no topo da config'
      );

      const pairAxum = await fetchJson(axumBase, '/api/v1/companion/pair', {
        method: 'POST',
        headers: { ...hOn, 'X-Calmon-Companion-State': headerSafeJson(companionOn.json) },
      });
      expectStatus(pairAxum, 200, 'Axum POST /companion/pair');
      assert.match(pairAxum.json.pairing_code, /^JRVS-[0-9A-F]{4}$/);
      assert.deepEqual(pairAxum.json.devices, companionOn.json.devices);
      const qr = JSON.parse(pairAxum.json.qr_payload);
      assert.equal(qr.code, pairAxum.json.pairing_code);
      assert.equal(qr.protocol, 'calmon-companion-v1');

      const beat = await fetchJson(axumBase, '/api/v1/companion/heartbeat', {
        method: 'POST',
        headers: hOn,
        body: { device_name: 'Contrato', cpu_percent: 42 },
      });
      expectStatus(beat, 200, 'Axum POST /companion/heartbeat');
      assert.deepEqual(beat.json, { ok: true, vault_locked: false, pending_commands: 0 });
      const beatUnauth = await fetchJson(axumBase, '/api/v1/companion/heartbeat', {
        method: 'POST',
        body: {},
      });
      expectStatus(beatUnauth, 401, 'Axum heartbeat sem credencial');
      assert.equal(beatUnauth.json.code, 'unauthorized');

      const initAxum = await fetchJson(axumBase, '/api/v1/devices/pair/init', {
        method: 'POST',
        headers: hOn,
        body: { serverUrl: 'http://192.168.0.10:3000' },
      });
      expectStatus(initAxum, 200, 'Axum POST /devices/pair/init');
      const confirmAxum = await fetchJson(axumBase, '/api/v1/devices/pair/confirm', {
        method: 'POST',
        headers: hOn,
        body: { pairingCode: initAxum.json.pairing_code, deviceName: 'Contrato Android' },
      });
      expectStatus(confirmAxum, 201, 'Axum POST /devices/pair/confirm');
      assert.equal(confirmAxum.json.device.name, 'Contrato Android');
      assert.match(confirmAxum.json.pairing.pairing_code, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
      const invalidCode = await fetchJson(axumBase, '/api/v1/devices/pair/confirm', {
        method: 'POST',
        headers: hOn,
        body: { pairingCode: 'ZZZZ-0000' },
      });
      expectStatus(invalidCode, 400, 'Axum POST /devices/pair/confirm inválido');
      assert.equal(invalidCode.json.code, 'api_error');
      assert.equal(
        invalidCode.json.error,
        'Código de pareamento inválido ou já utilizado. Gere um novo QR Code.'
      );
    }
    log('PASS companion migrado no Axum: push/test, pair, heartbeat e devices/pair/*');

    // --- 401 das 10 leituras migradas (off/on/Axum) ---
    for (const [method, route] of [
      ['GET', BRIEFING],
      ['GET', '/api/v1/voice/engines'],
      ['GET', LOCAL_MODELS],
      ['POST', SENTENCES],
      ['POST', '/api/v1/voice/tts'],
      ['POST', '/api/v1/voice/transcribe'],
      ['GET', PUSH_CONFIG],
      ['GET', COMPANION_STATE],
      ['GET', COMPANION_SCRIPT],
      ['GET', DEVICES],
    ]) {
      const hasBody = method === 'POST';
      const off = await fetchJson(expressOffBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      const on = await fetchJson(expressOnBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      const axum = await fetchJson(axumBase, route, { method, ...(hasBody ? { body: {} } : {}) });
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }
    log('PASS 401 nas 10 leituras migradas (Express off/on e Axum idênticos)');

    // --- 403 CSRF cookie-only no POST migrado ---
    const csrfOff = await fetchJson(expressOffBase, SENTENCES, {
      method: 'POST',
      headers: { cookie: sessionOff.cookie },
      body: { text: 'oi' },
    });
    const csrfOn = await fetchJson(expressOnBase, SENTENCES, {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: { text: 'oi' },
    });
    const csrfAxum = await fetchJson(axumBase, SENTENCES, {
      method: 'POST',
      headers: { cookie: sessionOn.cookie },
      body: { text: 'oi' },
    });
    expectStatus(csrfOff, 403, `POST ${SENTENCES} cookie sem CSRF (Express)`);
    assert.deepEqual(csrfOn.json, csrfOff.json, '403 CSRF divergente (proxy × Express)');
    assert.deepEqual(csrfAxum.json, csrfOff.json, '403 CSRF divergente (Axum × Express)');
    log(`PASS POST ${SENTENCES} → 403 CSRF × 3 backends`);

    // ===================== escritas sob flag + adiadas =====================
    for (const [method, route] of FLAG_WRITES) {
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

      // Sem credencial o Axum autentica antes do handler: prova que a rota
      // existe sob a flag sem disparar a escrita.
      const axum = await fetchJson(axumBase, route, {
        method,
        ...(hasBody ? { body: {} } : {}),
      });
      expectStatus(axum, 401, `Axum ${method} ${route} sem credencial`);
    }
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
        headers: hOn,
        ...(hasBody ? { body: {} } : {}),
      });
      assert.equal(
        axum.status,
        axumStatus,
        `Axum ${method} ${route}: esperado ${axumStatus}, veio ${axum.status}: ${axum.text}`
      );
    }
    log(`PASS ${FLAG_WRITES.length} escritas sob flag (Axum 401) + ${DEFERRED.length} adiadas → 401 off/on · Axum 404`);

    // Nenhum fallback silencioso durante o contrato inteiro.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio voice completo (22 rotas: 10 leituras + 7 escritas sob flag, 5 adiadas documentadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:voice] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
