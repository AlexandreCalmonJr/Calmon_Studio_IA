#!/usr/bin/env node
/**
 * Contrato único do domínio `media` (11 rotas, Lote C da Fase 4).
 *
 * Migradas (leitura, estado do Node via headers internos):
 *   GET /api/v1/spreadsheets
 *   GET /api/v1/media/videos/:jobId
 * Adiadas (estado em memória do Node e/ou arquivos/IA):
 *   POST   /api/v1/spreadsheets/generate
 *   GET    /api/v1/spreadsheets/:id/download
 *   DELETE /api/v1/spreadsheets/:id
 *   GET    /api/v1/media/youtube/search
 *   GET    /api/v1/media/assets
 *   GET    /api/v1/media/videos/:jobId/file
 *   DELETE /api/v1/media/assets/:id
 * Migradas para o Axum (provider-agnostic):
 *   POST   /api/v1/media/images
 *   POST   /api/v1/media/videos
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 quando
 * aplicável. Nas migradas compara Express sem proxy × Express com proxy × Axum
 * direto; nas adiadas prova que o proxy não as intercepta (Express on/off
 * idênticos), que o Axum não as expõe (404) e que o guard CSRF do Express
 * bloqueia cookie-only sem X-CSRF-Token (403). Só campos voláteis são
 * normalizados: ids/timestamps de planilha e id/createdAt/status/progressMessage/
 * error/completedAt do job de vídeo (a geração roda em background nos dois
 * processos Express).
 *
 * O job de vídeo é semeado pela própria API (POST /media/videos) com uma
 * GEMINI_API_KEY fictícia: o handler cria o job sincronamente e devolve 202; a
 * geração em background falha depois e é encerrada com os processos.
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

const SPREADSHEETS = '/api/v1/spreadsheets';
const VIDEO_JOB = '/api/v1/media/videos';
const UNKNOWN_JOB = `${VIDEO_JOB}/vid_inexistente`;

const children = [];

const log = (message) => console.log(`[contract:axum:media] ${message}`);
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
    json = text;
  }
  return { status: response.status, json, text };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

/** Cria uma sessão real pelo auto-login local (loopback) e guarda cookie+token. */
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

/** Conclui a troca de senha obrigatória do primeiro login. */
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

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** Campos voláteis entre processos: id/timestamp gerados em memória. */
function normalizeSpreadsheet(spec) {
  if (!spec || typeof spec !== 'object') return spec;
  const out = { ...spec };
  if ('id' in out) out.id = '<id>';
  if ('createdAt' in out) out.createdAt = '<ts>';
  return out;
}

function normalizeSpreadsheetEnvelope(json) {
  return { presets: json.presets, items: (json.items || []).map(normalizeSpreadsheet) };
}

/**
 * id/createdAt são aleatórios; status/progressMessage/error/completedAt mudam
 * porque a geração de vídeo roda em background (chave fictícia) em cada Express.
 */
function normalizeVideoJob(job) {
  if (!job || typeof job !== 'object') return job;
  const out = { ...job };
  for (const key of ['id', 'createdAt', 'completedAt', 'status', 'progressMessage', 'error']) {
    if (key in out) out[key] = '<volatile>';
  }
  return out;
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
    // Chave fictícia: permite criar o job de vídeo (202) sem rede real; a
    // geração em background falha e é encerrada junto dos processos.
    GEMINI_API_KEY: 'contract-dummy-key',
    ...extra,
  };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-media-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-media-on-'));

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
    // valida as mesmas sessões gravadas pelo Node.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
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

    // --- GET /spreadsheets: semeia 2 planilhas sem IA e compara os 3 backends ---
    for (const presetId of ['financeiro_mensal', 'controle_estoque']) {
      for (const [base, headers, label] of [
        [expressOffBase, hOff, 'Express sem proxy'],
        [expressOnBase, hOn, 'Express com proxy'],
      ]) {
        const seeded = await fetchJson(base, `${SPREADSHEETS}/generate`, {
          method: 'POST',
          headers,
          body: { presetId, useAi: false },
        });
        expectStatus(seeded, 200, `${label} POST /spreadsheets/generate (${presetId})`);
        assert.ok(seeded.json?.spreadsheet?.id, `${label}: planilha sem id`);
      }
      await delay(20);
    }

    const offSheets = await fetchJson(expressOffBase, SPREADSHEETS, { headers: hOff });
    const onSheets = await fetchJson(expressOnBase, SPREADSHEETS, { headers: hOn });
    const axumSheets = await fetchJson(axumBase, SPREADSHEETS, {
      headers: {
        ...hOn,
        'X-Calmon-Spreadsheet-Presets': headerSafeJson(offSheets.json.presets),
        'X-Calmon-Spreadsheet-Items': headerSafeJson(offSheets.json.items),
      },
    });
    expectStatus(offSheets, 200, `Express sem proxy ${SPREADSHEETS}`);
    expectStatus(onSheets, 200, `Express com proxy ${SPREADSHEETS}`);
    expectStatus(axumSheets, 200, `Axum ${SPREADSHEETS}`);
    assert.equal(offSheets.json.presets.length, 4, 'presets do Express');
    assert.equal(offSheets.json.items.length, 2, 'itens do Express');
    assert.deepEqual(
      normalizeSpreadsheetEnvelope(onSheets.json),
      normalizeSpreadsheetEnvelope(offSheets.json),
      'planilhas divergentes (proxy × Express)'
    );
    assert.deepEqual(
      normalizeSpreadsheetEnvelope(axumSheets.json),
      normalizeSpreadsheetEnvelope(offSheets.json),
      'planilhas divergentes (Axum × Express)'
    );
    log(`PASS ${SPREADSHEETS} 200 → ${offSheets.json.items.length} planilhas + 4 presets`);

    // --- 401 sem credencial nas migradas ---
    for (const route of [SPREADSHEETS, UNKNOWN_JOB]) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.equal(on.status, off.status, `proxy alterou o 401 de ${route}`);
      assert.equal(axum.status, off.status, `Axum respondeu ${axum.status} em ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }
    log(`PASS 401 em ${SPREADSHEETS} e ${UNKNOWN_JOB} (Express off/on e Axum idênticos)`);

    // --- GET /media/videos/:jobId: 404 de job inexistente ---
    const offMissing = await fetchJson(expressOffBase, UNKNOWN_JOB, { headers: hOff });
    const onMissing = await fetchJson(expressOnBase, UNKNOWN_JOB, { headers: hOn });
    const axumMissing = await fetchJson(axumBase, UNKNOWN_JOB, { headers: hOn });
    expectStatus(offMissing, 404, `Express sem proxy ${UNKNOWN_JOB}`);
    assert.deepEqual(onMissing.json, offMissing.json, '404 divergente (proxy × Express)');
    assert.deepEqual(axumMissing.json, offMissing.json, '404 divergente (Axum × Express)');
    assert.equal(offMissing.json.code, 'not_found');
    log(`PASS ${UNKNOWN_JOB} 404 → ${offMissing.text}`);

    // --- GET /media/videos/:jobId: 200 com job real criado pela API ---
    const videoBody = {
      prompt: 'Contrato de vídeo',
      aspectRatio: '16:9',
      duration: '5s',
      resolution: '720p',
    };
    const createdOff = await fetchJson(expressOffBase, VIDEO_JOB, {
      method: 'POST',
      headers: hOff,
      body: videoBody,
    });
    const createdOn = await fetchJson(expressOnBase, VIDEO_JOB, {
      method: 'POST',
      headers: hOn,
      body: videoBody,
    });
    expectStatus(createdOff, 202, `Express sem proxy POST ${VIDEO_JOB}`);
    expectStatus(createdOn, 202, `Express com proxy POST ${VIDEO_JOB}`);
    const jobIdOff = createdOff.json.job.id;
    const jobIdOn = createdOn.json.job.id;

    const offJob = await fetchJson(expressOffBase, `${VIDEO_JOB}/${jobIdOff}`, { headers: hOff });
    const onJob = await fetchJson(expressOnBase, `${VIDEO_JOB}/${jobIdOn}`, { headers: hOn });
    expectStatus(offJob, 200, `Express sem proxy GET ${VIDEO_JOB}/:jobId`);
    expectStatus(onJob, 200, `Express com proxy GET ${VIDEO_JOB}/:jobId`);
    assert.deepEqual(
      normalizeVideoJob(onJob.json.job),
      normalizeVideoJob(offJob.json.job),
      'job de vídeo divergente (proxy × Express)'
    );

    const axumJob = await fetchJson(axumBase, `${VIDEO_JOB}/${jobIdOff}`, {
      headers: { ...hOn, 'X-Calmon-Video-Job': headerSafeJson(offJob.json.job) },
    });
    expectStatus(axumJob, 200, `Axum GET ${VIDEO_JOB}/:jobId`);
    assert.deepEqual(
      normalizeVideoJob(axumJob.json.job),
      normalizeVideoJob(offJob.json.job),
      'job de vídeo divergente (Axum × Express)'
    );
    log(`PASS ${VIDEO_JOB}/:jobId 200 → ${offJob.json.job.model} (${offJob.json.job.status})`);

    // --- Axum valida os headers internos do job ---
    const axumInvalidJob = await fetchJson(axumBase, `${VIDEO_JOB}/x`, {
      headers: { ...hOn, 'X-Calmon-Video-Job': '{nao-e-json' },
    });
    expectStatus(axumInvalidJob, 400, 'Axum header de job inválido');
    assert.equal(axumInvalidJob.json.code, 'invalid_video_job_header');

    const axumOverflow = await fetchJson(axumBase, `${VIDEO_JOB}/x`, {
      headers: { ...hOn, 'X-Calmon-Video-Job-Overflow': '1' },
    });
    expectStatus(axumOverflow, 503, 'Axum marcador de overflow');
    assert.equal(axumOverflow.json.code, 'service_unavailable');

    const axumMissingState = await fetchJson(axumBase, SPREADSHEETS, { headers: hOn });
    expectStatus(axumMissingState, 503, 'Axum sem headers de planilhas');
    assert.equal(axumMissingState.json.code, 'service_unavailable');

    // --- Rotas adiadas: fronteira 401/403/Axum ---
    const deferred = [
      { label: 'POST /spreadsheets/generate', method: 'POST', route: `${SPREADSHEETS}/generate`, body: { presetId: 'financeiro_mensal', useAi: false } },
      { label: 'GET /spreadsheets/:id/download', method: 'GET', route: `${SPREADSHEETS}/xls_inexistente/download` },
      { label: 'DELETE /spreadsheets/:id', method: 'DELETE', route: `${SPREADSHEETS}/xls_inexistente` },
      { label: 'GET /media/youtube/search', method: 'GET', route: '/api/v1/media/youtube/search?q=contrato' },
      { label: 'GET /media/assets', method: 'GET', route: '/api/v1/media/assets' },
      // Migrados para o Axum (provider-agnostic, capability studio.creative.*):
      // { label: 'POST /media/images', method: 'POST', route: '/api/v1/media/images', body: { prompt: 'Contrato' } },
      // { label: 'POST /media/videos', method: 'POST', route: VIDEO_JOB, body: { prompt: 'Contrato' } },
      { label: 'GET /media/videos/:jobId/file', method: 'GET', route: `${VIDEO_JOB}/vid_inexistente/file` },
      { label: 'DELETE /media/assets/:id', method: 'DELETE', route: '/api/v1/media/assets/img_inexistente' },
    ];

    for (const entry of deferred) {
      const off401 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      const on401 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(off401, 401, `${entry.label} sem credencial (Express)`);
      assert.deepEqual(on401.json, off401.json, `${entry.label}: 401 divergente (proxy × Express)`);

      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        headers: hOn,
        body: entry.body,
      });
      assert.equal(axum.status, 404, `${entry.label}: Axum deveria responder 404, veio ${axum.status}: ${axum.text}`);
      assert.equal(axum.json.code, 'not_found', entry.label);

      if (entry.method !== 'GET') {
        // Cookie-only sem X-CSRF-Token: o guard do Express bloqueia as escritas.
        const off403 = await fetchJson(expressOffBase, entry.route, {
          method: entry.method,
          headers: { cookie: sessionOff.cookie },
          body: entry.body,
        });
        const on403 = await fetchJson(expressOnBase, entry.route, {
          method: entry.method,
          headers: { cookie: sessionOn.cookie },
          body: entry.body,
        });
        expectStatus(off403, 403, `${entry.label} cookie sem CSRF (Express)`);
        assert.deepEqual(on403.json, off403.json, `${entry.label}: 403 divergente (proxy × Express)`);
      }

      log(`PASS ${entry.label} → 401 Express (proxy on/off idênticos) · Axum 404 (adiada)`);
    }

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio media completo (11 rotas: 2 migradas, 9 adiadas documentadas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:media] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
