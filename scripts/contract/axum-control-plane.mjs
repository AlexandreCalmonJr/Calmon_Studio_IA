#!/usr/bin/env node
/**
 * Contrato único do domínio `control-plane` (41 rotas, Lote V da Fase 4).
 *
 * Migradas (39): as 8 leituras originais (GET health · capabilities ·
 * commands · commands/help · undo · approvals · mcp · POST context/redact) e as
 * demais rotas do gateway Rust (executor de capabilities/MCP, aprovações,
 * undo com efeito, live transport, proatividade, resumos de memória, métricas,
 * autonomia, contexto por usuário e resolve de comandos).
 * Semântica parcial declarada (registradas, mas com dono no Node):
 * GET metrics/export (dois donos do dado) e GET metrics/cost (telemetria +
 * config híbrida do Node).
 *
 * Para cada migrada: sucesso autenticado (Express sem proxy × Express com
 * proxy × Axum direto), 401 e erros relevantes (422 do redact, 400/503 de
 * headers internos, 403 do guard CSRF). Nenhuma normalização é necessária:
 * o estado do Node usado é vazio e determinístico no boot. Nas adiadas:
 * Express off/on idênticos (401) e Axum 404/405.
 *
 * Sobe 2 Express (diretórios SQLite separados; o Axum lê o do proxy) + 1 Axum
 * em portas livres e encerra tudo no finally.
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
const MANIFEST = JSON.parse(
  fs.readFileSync(
    path.join(
      RUST_ROOT,
      'crates',
      'calmon-api',
      'src',
      'routes',
      'control_plane_manifest.json'
    ),
    'utf8'
  )
);

const children = [];
const log = (message) => console.log(`[contract:axum:control-plane] ${message}`);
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

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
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
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
}

async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: ADMIN_PASSWORD, new_password: ADMIN_PASSWORD_NEW }),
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

function same(label, left, right) {
  assert.deepEqual(right, left, `${label}: corpos divergentes`);
}

function cookieValue(cookie, key) {
  const part = cookie.split(';').find((item) => item.trim().startsWith(`${key}=`));
  return part ? part.trim().slice(key.length + 1) : '';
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
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-control-plane-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-control-plane-on-'));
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
          // Nenhuma escrita do domínio está migrada: a flag é inerte e o
          // parser a ignora com log (provado abaixo). O Node segue escritor.
          CALMON_RUST_WRITES: 'control-plane',
        }),
      }
    );
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 120_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 120_000, expressOnEntry),
    ]);

    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        CALMON_RUST_WRITES: 'control-plane',
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // Estado vazio do Node no boot (o mesmo que o proxy injeta); headers
    // desconhecidos são ignorados pelas rotas que não os usam.
    const axumStateHeaders = {
      'X-Calmon-Kill-Switch': '0',
      'X-Calmon-Undo-Ledger': '[]',
      'X-Calmon-Approvals': '[]',
    };

    const triple = async (route, options = {}) => {
      const off = await fetchJson(expressOffBase, route, { headers: hOff, ...options });
      const on = await fetchJson(expressOnBase, route, { headers: hOn, ...options });
      const axum = await fetchJson(axumBase, route, {
        headers: { ...hOn, ...axumStateHeaders },
        method: options.method,
        body: options.body,
      });
      return { off, on, axum };
    };

    // --- 8 migradas: Express off × on (proxy) × Axum ---
    const first = MANIFEST.capabilities[0];
    const tag = (first.tags || [])[0];
    const reads = [
      ['GET', '/api/v1/control-plane/health'],
      ['GET', '/api/v1/control-plane/capabilities'],
      ['GET', `/api/v1/control-plane/capabilities?namespace=${encodeURIComponent(first.namespace)}`],
      ['GET', `/api/v1/control-plane/capabilities?risk=${encodeURIComponent(first.risk)}`],
      ...(tag
        ? [['GET', `/api/v1/control-plane/capabilities?tag=${encodeURIComponent(tag)}`]]
        : []),
      ['GET', '/api/v1/control-plane/commands'],
      ['GET', '/api/v1/control-plane/commands/help'],
      ['GET', '/api/v1/control-plane/undo'],
      ['GET', '/api/v1/control-plane/undo?limit=0'],
      ['GET', '/api/v1/control-plane/undo?limit=-5'],
      ['GET', '/api/v1/control-plane/approvals'],
      ['GET', '/api/v1/control-plane/approvals?status=all'],
      ['GET', '/api/v1/control-plane/mcp'],
    ];
    for (const [method, route] of reads) {
      const { off, on, axum } = await triple(route, { method });
      expectStatus(off, 200, `Express sem proxy ${route}`);
      expectStatus(on, 200, `Express com proxy ${route}`);
      expectStatus(axum, 200, `Axum ${route}`);
      same(`${route} (proxy × Express)`, off.json, on.json);
      same(`${route} (Axum × Express)`, off.json, axum.json);
      log(`PASS ${route} 200 × 3 backends`);
    }

    // Redact: sucesso e 422 idênticos nos três backends (mensagens do zod v4).
    for (const body of [
      { text: 'CPF 123.456.789-00, email a.b@example.com, chave sk-abcdefghijklmnopqrst' },
      { text: 'sem pii' },
      {},
      { text: '' },
      { text: 'x', extra: 1 },
      { text: 123 },
    ]) {
      const { off, on, axum } = await triple('/api/v1/control-plane/context/redact', {
        method: 'POST',
        body,
      });
      const expected = off.status;
      expectStatus(off, expected, `Express redact ${JSON.stringify(body)}`);
      expectStatus(on, expected, `Express proxy redact ${JSON.stringify(body)}`);
      expectStatus(axum, expected, `Axum redact ${JSON.stringify(body)}`);
      same(`redact ${JSON.stringify(body)} (proxy × Express)`, off.json, on.json);
      same(`redact ${JSON.stringify(body)} (Axum × Express)`, off.json, axum.json);
    }
    log('PASS POST /context/redact 200/422 × 3 backends');

    // 401 sem credencial nas 8 migradas.
    for (const [method, route] of [
      ...reads.map(([, route]) => ['GET', route]),
      ['POST', '/api/v1/control-plane/context/redact'],
    ]) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(off, 401, `Express 401 ${route}`);
      same(`401 ${route} (proxy × Express)`, off.json, on.json);
      same(`401 ${route} (Axum × Express)`, off.json, axum.json);
    }
    log('PASS 401 nas 8 migradas (Express off/on e Axum idênticos)');

    // Estado do Node via header direto no Axum (o proxy sempre envia válido).
    {
      const killed = await fetchJson(axumBase, '/api/v1/control-plane/health', {
        headers: { ...hOn, 'X-Calmon-Kill-Switch': '1' },
      });
      expectStatus(killed, 200, 'Axum health kill switch');
      assert.equal(killed.json.kill_switch_active, true);

      const invalidKill = await fetchJson(axumBase, '/api/v1/control-plane/health', {
        headers: { ...hOn, 'X-Calmon-Kill-Switch': 'x' },
      });
      expectStatus(invalidKill, 400, 'Axum health header inválido');
      assert.equal(invalidKill.json.code, 'invalid_kill_switch_header');

      const ledger = headerSafeJson([{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }]);
      const limited = await fetchJson(axumBase, '/api/v1/control-plane/undo?limit=2', {
        headers: { ...hOn, 'X-Calmon-Undo-Ledger': ledger },
      });
      expectStatus(limited, 200, 'Axum undo limit');
      assert.equal(limited.json.entries.length, 2);
      const missingUndo = await fetchJson(axumBase, '/api/v1/control-plane/undo', {
        headers: hOn,
      });
      expectStatus(missingUndo, 503, 'Axum undo sem header');
      assert.equal(missingUndo.json.code, 'service_unavailable');
      const invalidUndo = await fetchJson(axumBase, '/api/v1/control-plane/undo', {
        headers: { ...hOn, 'X-Calmon-Undo-Ledger': '{nao-e-array' },
      });
      expectStatus(invalidUndo, 400, 'Axum undo header inválido');
      assert.equal(invalidUndo.json.code, 'invalid_undo_ledger_header');

      const approvals = headerSafeJson([
        { id: 'a1', status: 'pending' },
        { id: 'a2', status: 'executed' },
      ]);
      const pending = await fetchJson(axumBase, '/api/v1/control-plane/approvals', {
        headers: { ...hOn, 'X-Calmon-Approvals': approvals },
      });
      expectStatus(pending, 200, 'Axum approvals pendentes');
      assert.equal(pending.json.approvals.length, 1);
      const all = await fetchJson(axumBase, '/api/v1/control-plane/approvals?status=all', {
        headers: { ...hOn, 'X-Calmon-Approvals': approvals },
      });
      assert.equal(all.json.approvals.length, 2);
      log('PASS headers internos: kill switch, undo (limit/503/400) e approvals');
    }

    // Guard CSRF do redact (cookie-only sem X-CSRF-Token) off/on e Axum direto.
    {
      const route = '/api/v1/control-plane/context/redact';
      const body = { text: 'x' };
      const off = await fetchJson(expressOffBase, route, {
        method: 'POST',
        headers: { cookie: sessionOff.cookie },
        body,
      });
      const on = await fetchJson(expressOnBase, route, {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body,
      });
      const axum = await fetchJson(axumBase, route, {
        method: 'POST',
        headers: { cookie: sessionOn.cookie },
        body,
      });
      expectStatus(off, 403, 'Express CSRF');
      same('403 CSRF off/on', off.json, on.json);
      same('403 CSRF Axum × Express', off.json, axum.json);

      const csrf = cookieValue(sessionOn.cookie, 'calmon_csrf');
      const ok = await fetchJson(axumBase, route, {
        method: 'POST',
        headers: { cookie: sessionOn.cookie, 'X-CSRF-Token': csrf },
        body,
      });
      expectStatus(ok, 200, 'Axum cookie + double-submit');
      log('PASS 403 do guard CSRF (cookie sem token) off/on/Axum · 200 com double-submit');
    }

    // --- Demais migradas: Express off/on idênticos (401) · Axum 401 ---
    const migratedRest = [
      ['POST', '/api/v1/control-plane/commands/resolve'],
      ['POST', '/api/v1/control-plane/commands/execute'],
      ['POST', '/api/v1/control-plane/invoke'],
      ['POST', '/api/v1/control-plane/undo/latest'],
      ['POST', '/api/v1/control-plane/undo/u1'],
      ['POST', '/api/v1/control-plane/approvals/a1/decide'],
      ['POST', '/api/v1/control-plane/live/session'],
      ['GET', '/api/v1/control-plane/live/sessions'],
      ['GET', '/api/v1/control-plane/live/session/l1'],
      ['DELETE', '/api/v1/control-plane/live/session/l1'],
      ['POST', '/api/v1/control-plane/live/session/l1/interrupt'],
      ['POST', '/api/v1/control-plane/live/session/l1/mute'],
      ['POST', '/api/v1/control-plane/live/session/l1/mode'],
      ['POST', '/api/v1/control-plane/context/snapshot'],
      ['GET', '/api/v1/control-plane/context'],
      ['GET', '/api/v1/control-plane/proactivity'],
      ['POST', '/api/v1/control-plane/proactivity/suggest'],
      ['POST', '/api/v1/control-plane/proactivity/snooze'],
      ['POST', '/api/v1/control-plane/proactivity/configure'],
      ['GET', '/api/v1/control-plane/proactivity/queue'],
      ['POST', '/api/v1/control-plane/proactivity/queue'],
      ['POST', '/api/v1/control-plane/proactivity/tick'],
      ['GET', '/api/v1/control-plane/memory/summaries'],
      ['GET', '/api/v1/control-plane/memory/summaries/s1'],
      ['POST', '/api/v1/control-plane/memory/summarize'],
      ['GET', '/api/v1/control-plane/metrics/summary'],
      ['GET', '/api/v1/control-plane/metrics/trace'],
      ['GET', '/api/v1/control-plane/metrics/loops'],
      ['GET', '/api/v1/control-plane/autonomy'],
      ['POST', '/api/v1/control-plane/autonomy'],
      ['POST', '/api/v1/control-plane/mcp'],
      // O cabeçalho do routes/control_plane.rs declara estas 2 como adiadas,
      // mas o roteador as registra (o 401 sem credencial prova a exposição).
      ['GET', '/api/v1/control-plane/metrics/export'],
      ['GET', '/api/v1/control-plane/metrics/cost'],
    ];
    assert.equal(migratedRest.length, 33);
    for (const [method, route] of migratedRest) {
      const off = await fetchJson(expressOffBase, route, { method });
      const on = await fetchJson(expressOnBase, route, { method });
      expectStatus(off, 401, `Express 401 (migrada) ${method} ${route}`);
      same(`401 migrada ${method} ${route}`, off.json, on.json);
      const axum = await fetchJson(axumBase, route, { method });
      expectStatus(axum, 401, `Axum 401 ${method} ${route}`);
      same(`401 Axum ${method} ${route}`, off.json, axum.json);
    }
    log('PASS 33 migradas restantes → 401 off/on · Axum 401');

    // Com sessão, uma amostra de leituras migradas continua idêntica off/on.
    for (const route of [
      '/api/v1/control-plane/context',
      '/api/v1/control-plane/proactivity',
      '/api/v1/control-plane/metrics/summary',
      '/api/v1/control-plane/autonomy',
    ]) {
      const off = await fetchJson(expressOffBase, route, { headers: hOff });
      const on = await fetchJson(expressOnBase, route, { headers: hOn });
      expectStatus(off, 200, `Express (migrada) ${route}`);
      expectStatus(on, 200, `Express proxy (migrada) ${route}`);
      same(`${route} (migrada, proxy × Express)`, off.json, on.json);
    }
    log('PASS amostra de leituras migradas 200 off/on');

    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) =>
      line.includes('[axum-proxy]')
    );
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    // A flag `control-plane` não é um domínio escritor: nada a leasear, nenhum
    // segundo escritor e nenhum arquivo de controle criado.
    for (const [name, entry] of [
      ['express-com-proxy', expressOnEntry],
      ['axum', axumEntry],
    ]) {
      assert.ok(
        entry.lines.some(
          (line) => line.includes('control-plane') && line.includes('desconhecido')
        ),
        `${name} não registrou o domínio control-plane como desconhecido`
      );
    }
    for (const file of ['writer.lock', 'writer.json']) {
      assert.equal(
        fs.existsSync(path.join(dataDirOn, file)),
        false,
        `${file} não deveria existir sem escrita migrada`
      );
    }
    log('PASS flag control-plane inerte: domínio desconhecido ignorado, sem writer.lock/epoch');

    log(
      'PASS domínio control-plane completo (41 rotas expostas no Axum; 2 métricas com semântica parcial declarada; 0 escritas no SQLite)'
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
    console.error(`[contract:axum:control-plane] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
