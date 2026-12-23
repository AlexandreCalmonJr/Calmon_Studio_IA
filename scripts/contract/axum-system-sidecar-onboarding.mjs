#!/usr/bin/env node
/**
 * Contrato Express × Axum das rotas com sessão:
 *   GET /api/v1/system/sidecar
 *   GET /api/v1/system/onboarding
 *   GET /api/v1/system/webhooks
 *   POST /api/v1/system/webhooks/test
 *
 * Cenários por rota:
 * 1. 200 autenticado: Express sem proxy (CALMON_USE_AXUM=0), Express com proxy
 *    (CALMON_USE_AXUM=1 → Axum) e Axum direto, usando uma sessão real criada via
 *    POST /api/v1/auth/local (loopback). Só campos voláteis do sidecar (url/pid)
 *    são normalizados; o JSON do onboarding é comparado integralmente.
 * 2. 401 sem credencial: os três backends precisam devolver o mesmo corpo.
 * 3. Axum direto com header de estado inválido: o sidecar tem supervisor Rust
 *    no binário, então o header do Node é ignorado (200); a validação do
 *    header é coberta pelos testes de unidade de system.rs.
 *
 * O onboarding continua em memória do Node: o proxy injeta o estado em
 * X-Calmon-Onboarding e o Axum apenas o reflete. O sidecar já tem supervisor
 * Rust: com ele injetado (sempre no binário), o X-Calmon-Sidecar-Status do Node
 * é ignorado; os dois processos partem do mesmo ambiente (autostart desligado
 * neste contrato) e respondem o mesmo estado `disabled`.
 *
 * Dono no mapa de módulos: 1 Núcleo (settings/auth básicos do kernel). O restante
 * de /system/* é coberto pelos scripts do 9a/9b/9c (health, update-check).
 *
 * Sobe 2 Express (diretórios SQLite separados, o Axum lê o do proxy) + 1 Axum
 * em portas livres e encerra todos os processos no finally.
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
const SIDECAR_ROUTE = '/api/v1/system/sidecar';
const ONBOARDING_ROUTE = '/api/v1/system/onboarding';
const children = [];

const log = (message) => console.log(`[contract:axum:session] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reserva N portas livres simultaneamente (garante que sejam distintas). */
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

/** Compila (incremental) e devolve o caminho do binário do Axum. */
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

async function fetchJson(baseUrl, route, headers = {}, method = 'GET') {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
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

/**
 * Cria uma sessão real pelo auto-login local (apenas loopback) e conclui a
 * troca de senha obrigatória do primeiro login para liberar as rotas.
 */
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

  const change = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': json.session_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      current_password: ADMIN_PASSWORD,
      new_password: ADMIN_PASSWORD_NEW,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const changeText = await change.text();
  assert.equal(change.status, 200, `change-password respondeu ${change.status}: ${changeText}`);
  return json.session_token;
}

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** Só os campos voláteis do sidecar variam entre processos. */
function normalizeSidecar(json) {
  if (!json || typeof json !== 'object') return json;
  return { ...json, url: '<url>', pid: '<pid>' };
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

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-session-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-session-on-'));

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
        }),
      }
    );
    // /livez não passa pelo proxy: nenhum aviso [axum-proxy] enquanto o Axum sobe.
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    // Axum depois do Express com proxy: ele lê o mesmo SQLite (já criado) e
    // valida as mesmas sessões gravadas pelo Node. O mesmo ambiente do Express
    // é passado ao Axum: com o autostart do worker desligado, o supervisor fica
    // `disabled` como o `getRegisteredSidecarStatus()` do Node, e a rota
    // `GET /system/sidecar` responde do supervisor (não do header injetado).
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        CALMON_ENABLE_PYTHON_WORKER: '0',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);

    // --- GET /system/sidecar ---
    const offSidecar = await fetchJson(expressOffBase, SIDECAR_ROUTE, {
      'X-calmon-Session': sessionOff,
    });
    const onSidecar = await fetchJson(expressOnBase, SIDECAR_ROUTE, {
      'X-calmon-Session': sessionOn,
    });
    const axumSidecar = await fetchJson(axumBase, SIDECAR_ROUTE, {
      'X-calmon-Session': sessionOn,
      'X-Calmon-Sidecar-Status': headerSafeJson(onSidecar.json),
      'X-Calmon-Onboarding': '0',
    });

    assert.equal(offSidecar.status, 200, `Express sem proxy respondeu ${offSidecar.status}: ${offSidecar.text}`);
    assert.equal(onSidecar.status, offSidecar.status, `proxy alterou o status do sidecar: ${onSidecar.text}`);
    assert.deepEqual(
      normalizeSidecar(onSidecar.json),
      normalizeSidecar(offSidecar.json),
      'JSON do sidecar divergente entre Express com proxy (Axum) e Express sem proxy'
    );
    assert.equal(axumSidecar.status, offSidecar.status, `Axum respondeu ${axumSidecar.status}: ${axumSidecar.text}`);
    assert.deepEqual(
      normalizeSidecar(axumSidecar.json),
      normalizeSidecar(offSidecar.json),
      'JSON do sidecar divergente entre Axum direto e Express'
    );

    // --- GET /system/onboarding ---
    const offOnboarding = await fetchJson(expressOffBase, ONBOARDING_ROUTE, {
      'X-calmon-Session': sessionOff,
    });
    const onOnboarding = await fetchJson(expressOnBase, ONBOARDING_ROUTE, {
      'X-calmon-Session': sessionOn,
    });
    const axumOnboarding = await fetchJson(axumBase, ONBOARDING_ROUTE, {
      'X-calmon-Session': sessionOn,
      'X-Calmon-Onboarding': onOnboarding.json?.completed ? '1' : '0',
    });

    assert.equal(offOnboarding.status, 200, `Express sem proxy respondeu ${offOnboarding.status}: ${offOnboarding.text}`);
    assert.equal(onOnboarding.status, offOnboarding.status, `proxy alterou o status do onboarding: ${onOnboarding.text}`);
    assert.deepEqual(onOnboarding.json, offOnboarding.json, 'JSON do onboarding divergente (proxy × Express)');
    assert.equal(axumOnboarding.status, offOnboarding.status, `Axum respondeu ${axumOnboarding.status}: ${axumOnboarding.text}`);
    assert.deepEqual(axumOnboarding.json, offOnboarding.json, 'JSON do onboarding divergente (Axum × Express)');

    // --- GET /system/webhooks (settings do Núcleo, defaults sem snapshot) ---
    const offWebhooks = await fetchJson(expressOffBase, '/api/v1/system/webhooks', {
      'X-calmon-Session': sessionOff,
    });
    const onWebhooks = await fetchJson(expressOnBase, '/api/v1/system/webhooks', {
      'X-calmon-Session': sessionOn,
    });
    const axumWebhooks = await fetchJson(axumBase, '/api/v1/system/webhooks', {
      'X-calmon-Session': sessionOn,
    });
    assert.equal(offWebhooks.status, 200, `Express sem proxy respondeu ${offWebhooks.status}: ${offWebhooks.text}`);
    assert.deepEqual(onWebhooks.json, offWebhooks.json, 'JSON de webhooks divergente (proxy × Express)');
    assert.deepEqual(axumWebhooks.json, offWebhooks.json, 'JSON de webhooks divergente (Axum × Express)');
    assert.equal(offWebhooks.json.enabled, false);
    log(`PASS /api/v1/system/webhooks 200 → ${JSON.stringify(offWebhooks.json)} (proxy e Axum idênticos)`);

    // --- POST /system/webhooks/test (constante) ---
    const offWebhookTest = await fetchJson(
      expressOffBase,
      '/api/v1/system/webhooks/test',
      { 'X-calmon-Session': sessionOff },
      'POST'
    );
    const onWebhookTest = await fetchJson(
      expressOnBase,
      '/api/v1/system/webhooks/test',
      { 'X-calmon-Session': sessionOn },
      'POST'
    );
    const axumWebhookTest = await fetchJson(
      axumBase,
      '/api/v1/system/webhooks/test',
      { 'X-calmon-Session': sessionOn },
      'POST'
    );
    assert.equal(offWebhookTest.status, 200, `Express sem proxy respondeu ${offWebhookTest.status}: ${offWebhookTest.text}`);
    assert.deepEqual(onWebhookTest.json, offWebhookTest.json, 'teste de webhooks divergente (proxy × Express)');
    assert.deepEqual(axumWebhookTest.json, offWebhookTest.json, 'teste de webhooks divergente (Axum × Express)');
    log(`PASS POST /api/v1/system/webhooks/test 200 → ${JSON.stringify(offWebhookTest.json)} (proxy e Axum idênticos)`);

    // --- 401 sem credencial: mesmo status e mesmo corpo nos três backends ---
    for (const route of [SIDECAR_ROUTE, ONBOARDING_ROUTE, '/api/v1/system/webhooks']) {
      const off401 = await fetchJson(expressOffBase, route);
      const on401 = await fetchJson(expressOnBase, route);
      const axum401 = await fetchJson(axumBase, route);

      assert.equal(off401.status, 401, `Express sem proxy respondeu ${off401.status} em ${route}`);
      assert.equal(on401.status, off401.status, `proxy alterou o 401 de ${route}`);
      assert.equal(axum401.status, off401.status, `Axum respondeu ${axum401.status} em ${route}`);
      assert.deepEqual(on401.json, off401.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum401.json, off401.json, `401 divergente (Axum × Express) em ${route}`);

      log(`PASS ${route} 401 → ${JSON.stringify(off401.json)}`);
    }

    // --- Axum: com supervisor injetado, o header de estado do Node é ignorado ---
    // O header inválido não é lido quando há supervisor (o caminho do header é
    // coberto por `sidecar_com_header_json_invalido_responde_400` no Rust).
    const axumInvalidHeader = await fetchJson(axumBase, SIDECAR_ROUTE, {
      'X-calmon-Session': sessionOn,
      'X-Calmon-Sidecar-Status': '{nao-e-json',
    });
    assert.equal(axumInvalidHeader.status, 200, `Axum respondeu ${axumInvalidHeader.status}: ${axumInvalidHeader.text}`);
    assert.equal(axumInvalidHeader.json.state, 'disabled', 'o supervisor deveria estar desligado neste contrato');

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log(
      `PASS ${SIDECAR_ROUTE} 200 → ${JSON.stringify(normalizeSidecar(offSidecar.json))} (proxy e Axum idênticos)`
    );
    log(`PASS ${ONBOARDING_ROUTE} 200 → ${JSON.stringify(offOnboarding.json)} (proxy e Axum idênticos)`);
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:session] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
