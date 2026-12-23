#!/usr/bin/env node
/**
 * Contrato Express × Axum da rota GET /api/v1/system/update-check.
 *
 * Sobe os dois backends em portas livres (Express via `tsx server.ts`, Axum via
 * binário do workspace src-rust), chama cada origem e compara status + JSON sem
 * normalização (a resposta é determinística). Encerra ambos no finally.
 *
 * Dono no mapa de módulos: 9c Automação & Manutenção (atualização/versão). A
 * rota é pública e o Axum responde a mesma constante do Express, sem estado.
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
const ROUTE = '/api/v1/system/update-check';
const APP_VERSION = process.env.CONTRACT_APP_VERSION || '4.1.7-contract';
const children = [];

const log = (message) => console.log(`[contract:axum] ${message}`);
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
  const tail = [];
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      tail.push(line);
      if (tail.length > 40) tail.shift();
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);
  const entry = { name, child, tail };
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

async function fetchJson(baseUrl) {
  const response = await fetch(`${baseUrl}${ROUTE}`, { signal: AbortSignal.timeout(5000) });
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
  for (const { name, tail } of children) {
    if (!tail.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of tail) console.error(line);
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-contract-'));
  let expressEntry = null;
  let axumEntry = null;

  try {
    const binary = ensureAxumBinary();
    const [expressPort, axumPort] = await freePorts(2);

    expressEntry = spawnTracked(
      'express',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          HOST: '127.0.0.1',
          PORT: String(expressPort),
          SQLITE_DATA_DIR: dataDir,
          STATIC_DIST_DIR: path.join(dataDir, 'static'),
          CALMON_ENABLE_PYTHON_WORKER: '0',
          CALMON_APP_VERSION: APP_VERSION,
          CALMON_USE_AXUM: '0',
        },
      }
    );
    await waitForHttp(`http://127.0.0.1:${expressPort}${ROUTE}`, 90_000, expressEntry);

    axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        CALMON_APP_VERSION: APP_VERSION,
      },
    });
    await waitForHttp(`http://127.0.0.1:${axumPort}${ROUTE}`, 30_000, axumEntry);

    const express = await fetchJson(`http://127.0.0.1:${expressPort}`);
    const axum = await fetchJson(`http://127.0.0.1:${axumPort}`);

    assert.equal(axum.status, express.status, `status HTTP divergente (axum=${axum.status}, express=${express.status})`);
    assert.deepEqual(axum.json, express.json, 'JSON divergente entre Axum e Express');
    assert.equal(express.json.current_version, APP_VERSION, 'Express não leu CALMON_APP_VERSION');

    log(`PASS GET ${ROUTE} → ${express.status} ${JSON.stringify(express.json)}`);
  } finally {
    await stopAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
