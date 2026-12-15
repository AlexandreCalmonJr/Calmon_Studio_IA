#!/usr/bin/env node
/**
 * Contrato de fronteira Express × Axum do domínio `intelligence`.
 *
 * Nenhuma das 3 rotas foi migrada nesta fase (todas exigem sessão e leem
 * estado mutável do Node). O script prova que a fronteira está explícita:
 * 1. o Express responde exatamente o mesmo 401 com o proxy Axum desligado e
 *    ligado (o domínio não é interceptado);
 * 2. o Axum NÃO expõe nenhuma das 3 rotas (fallback 404 no envelope);
 * 3. nenhum aviso [axum-proxy] aparece no log do Express com proxy ligado.
 *
 * Não há campo volátil a normalizar: o 401 do Express é estático e o 404 do
 * Axum também. Sobe 2 Express (um por modo, cada um com seu diretório SQLite)
 * + 1 Axum em portas livres e encerra todos os processos no finally.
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
const ROUTES = [
  '/api/v1/intelligence/productivity-roi',
  '/api/v1/intelligence/tech-debt/projeto-contrato',
  '/api/v1/intelligence/executive-report',
];
// requireAuth responde 401 e o wrapper da API acrescenta o code canônico.
const UNAUTHORIZED = {
  detail: 'Sessão não autenticada. Faça login para continuar.',
  code: 'unauthorized',
};
const children = [];

const log = (message) => console.log(`[contract:axum:intelligence] ${message}`);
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

async function fetchJson(baseUrl, route) {
  const response = await fetch(`${baseUrl}${route}`, { signal: AbortSignal.timeout(5000) });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json, text };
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
    ...extra,
  };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-intel-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-intel-on-'));

  try {
    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort] = await freePorts(3);
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const expressOnBase = `http://127.0.0.1:${expressOnPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    // Axum primeiro: o Express com proxy só o utiliza para as rotas migradas.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: { ...process.env, CALMON_AXUM_PORT: String(axumPort) },
    });
    await waitForHttp(`${axumBase}${ROUTES[0]}`, 30_000, axumEntry);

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
    await Promise.all([
      waitForHttp(`${expressOffBase}${ROUTES[0]}`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}${ROUTES[0]}`, 90_000, expressOnEntry),
    ]);

    for (const route of ROUTES) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);

      assert.equal(off.status, 401, `Express sem proxy respondeu ${off.status}: ${off.text}`);
      assert.deepEqual(off.json, UNAUTHORIZED, `401 fora do contrato em ${route}`);

      // Com CALMON_USE_AXUM=1 o domínio continua idêntico: nada foi interceptado.
      assert.equal(on.status, off.status, `proxy alterou o status de ${route}`);
      assert.deepEqual(on.json, off.json, `proxy alterou o JSON de ${route}`);

      // Axum não deve expor a rota enquanto a migração estiver adiada.
      assert.equal(axum.status, 404, `Axum não deveria expor ${route}: ${axum.text}`);
      assert.equal(axum.json.code, 'not_found', `envelope inesperado do Axum em ${route}`);
      assert.equal(axum.json.detail, axum.json.error, `envelope inesperado do Axum em ${route}`);

      log(`PASS ${route} → Express ${off.status} (proxy on/off idênticos) · Axum ${axum.status} (adiada)`);
    }

    // Prova de que nenhuma dessas chamadas passou pelo proxy.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o domínio intelligence não deveria passar pelo proxy');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:intelligence] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
