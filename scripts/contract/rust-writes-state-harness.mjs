#!/usr/bin/env node
/**
 * Harness da equivalência Node × Rust dos namespaces globais de
 * `app_state_snapshots` (`brand_kits`, `presentation_decks`).
 *
 * Fluxo por domínio:
 *  1. cria um banco TEMPORÁRIO com o schema real do Node e semeia o namespace
 *     pelo próprio store (nenhum banco real é tocado);
 *  2. copia o banco para o lado Rust ANTES das operações: os dois lados partem
 *     exatamente do mesmo estado;
 *  3. sobe o Express real (`server.ts`) numa porta livre com `SQLITE_DATA_DIR`
 *     temporário e autentica via login local (`/auth/local` + cookie/sessão);
 *  4. executa a lista de ops via HTTP nas rotas reais, capturando os resultados
 *     no MESMO envelope das ops do example Rust;
 *  5. encerra o Express e roda o example Rust (`*-equivalence`, feature
 *     `test-writable`) contra a cópia do banco e o MESMO arquivo de ops;
 *  6. normaliza timestamps ISO e ids aleatórios e compara Node × Rust,
 *     falhando no PRIMEIRO diff com o caminho exato do campo;
 *  7. reabre os bancos e roda `quick_check` nos dois lados.
 *
 * Para ops que dependem de inferência de IA (ex.: `applyAiEdit` das
 * apresentações) o harness sobe um Ollama FALSO em loopback, apontado por
 * `OLLAMA_BASE_URL`, que devolve a resposta determinística preparada pelo
 * script do domínio: a rota real roda inteira, só o modelo é substituído.
 *
 * Todos os processos são encerrados no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { SQLITE_SCHEMA_DDL } from '../../server/brain/models.ts';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-H';

const PRAGMAS = [
  'PRAGMA journal_mode=WAL;',
  'PRAGMA foreign_keys=ON;',
  'PRAGMA synchronous=NORMAL;',
  'PRAGMA busy_timeout=5000;',
  'PRAGMA cache_size=-64000;',
  'PRAGMA temp_store=MEMORY;',
  'PRAGMA mmap_size=268435456;',
  'PRAGMA journal_size_limit=67108864;',
  'PRAGMA wal_autocheckpoint=1000;',
].join(' ');

/** Processos filhos da execução atual (encerrados no finally). */
let children = [];
/** Prefixo de log do domínio da execução atual. */
let log = () => {};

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
  children = [];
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

function ensureRustExample(name) {
  log(`cargo build -p calmon-storage --features test-writable --example ${name}`);
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--features', 'test-writable', '--example', name],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function runRustExample(binary, dbFile, opsFile, outFile) {
  log(`example Rust contra a cópia do banco (${path.basename(binary)})`);
  const run = spawnSync(binary, ['--db', dbFile, '--ops', opsFile, '--out', outFile], {
    encoding: 'utf8',
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(`example Rust falhou (code=${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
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
  assert.equal(response.status, 200, `change-password respondeu ${response.status}`);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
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
    CALMON_USE_AXUM: '0',
    CALMON_RUST_WRITES: '',
    GEMINI_API_KEY: '',
    ADMIN_PASSWORD,
    ...extra,
  };
}

/**
 * Ollama falso em loopback: responde `/api/tags` com um modelo e `/api/chat`
 * com o conteúdo preparado pelo domínio (`setNextChat`). Nenhum modelo real é
 * chamado e nenhum processo externo é necessário.
 */
async function startFakeOllama() {
  const state = { nextChatContent: '{"slides":[]}' };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const send = (payload) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      if (req.method === 'GET' && req.url === '/api/tags') {
        send({
          models: [
            {
              name: 'calmon-ia:latest',
              size: 1,
              modified_at: '2026-01-01T00:00:00.000Z',
              details: { family: 'fake', parameter_size: '1B' },
            },
          ],
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/api/chat') {
        send({ message: { content: state.nextChatContent } });
        return;
      }
      res.statusCode = 404;
      send({});
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    setNextChat: (content) => {
      state.nextChatContent = content;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      }),
  };
}

function createSeededDatabase(dbFile, namespace, payload) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  try {
    db.exec(PRAGMAS);
    db.exec(SQLITE_SCHEMA_DDL);
  } finally {
    db.close();
  }
  const store = createLocalSqliteBrainStore({
    dataDir: path.dirname(dbFile),
    dbFilename: path.basename(dbFile),
    brainName: 'Equivalência Node × Rust',
    assistantName: 'calmon',
  });
  try {
    store.saveStateNamespace(namespace, payload);
  } finally {
    store.close();
  }
}

function copyDatabase(from, to) {
  const db = new DatabaseSync(from);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
const RANDOM_ID = /\b(kit|deck|slide)_[0-9a-f]{8,10}\b/g;

/**
 * Normalização declarada dos campos voláteis:
 *  - timestamps ISO-8601 de `nowIso()`/`strftime` → `<ts>` (inclusive dentro
 *    do `json` exportado, que é uma string);
 *  - ids aleatórios `kit_/deck_/slide_` + hex → `<kit-id>`/`<deck-id>`/`<slide-id>`.
 * O restante (ordem, slices UTF-16, versões, contagens) é comparado exato.
 */
function normalize(value) {
  if (typeof value === 'string') {
    return value
      .replace(ISO_TIMESTAMP, '<ts>')
      .replace(RANDOM_ID, (_match, prefix) => `<${prefix}-id>`);
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/** Primeiro diff entre dois valores já normalizados, com o caminho exato. */
function firstDiff(expected, actual, at = '$') {
  if (Object.is(expected, actual)) return null;
  if (
    expected === null ||
    actual === null ||
    typeof expected !== 'object' ||
    typeof actual !== 'object' ||
    typeof expected !== typeof actual
  ) {
    return `${at}: Node=${JSON.stringify(expected)} Rust=${JSON.stringify(actual)}`;
  }
  if (Array.isArray(expected) !== Array.isArray(actual)) {
    return `${at}: Node=${JSON.stringify(expected)} Rust=${JSON.stringify(actual)}`;
  }
  if (Array.isArray(expected)) {
    if (expected.length !== actual.length) {
      return `${at}.length: Node=${expected.length} Rust=${actual.length}`;
    }
    for (let index = 0; index < expected.length; index += 1) {
      const diff = firstDiff(expected[index], actual[index], `${at}[${index}]`);
      if (diff) return diff;
    }
    return null;
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of keys) {
    if (!(key in expected)) {
      return `${at}.${key}: presente só no Rust (${JSON.stringify(actual[key])})`;
    }
    if (!(key in actual)) {
      return `${at}.${key}: presente só no Node (${JSON.stringify(expected[key])})`;
    }
    const diff = firstDiff(expected[key], actual[key], `${at}.${key}`);
    if (diff) return diff;
  }
  return null;
}

function compareResults(ops, nodeResults, rustResults) {
  assert.equal(
    rustResults.length,
    nodeResults.length,
    `Rust devolveu ${rustResults.length} resultados; Node devolveu ${nodeResults.length}`
  );
  for (let index = 0; index < nodeResults.length; index += 1) {
    const diff = firstDiff(normalize(nodeResults[index]), normalize(rustResults[index]));
    if (diff) {
      throw new Error(
        `divergência Node × Rust na op #${index + 1} (${ops[index]?.op}): ${diff}`
      );
    }
  }
}

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

/**
 * Executa o contrato de um domínio.
 *
 * @param {object} config
 * @param {string} config.domain       nome curto (`brand-kits`/`presentations`).
 * @param {string} config.namespace    namespace de `app_state_snapshots`.
 * @param {string} config.rustExample  nome do example (`brand-kits-equivalence`).
 * @param {unknown} config.seed       payload inicial do namespace.
 * @param {Array<object>} config.ops  ops no formato dos examples Rust.
 * @param {(ctx: object, op: object) => Promise<object>} config.captureOp
 *        executa a op via HTTP e devolve o envelope `{op, ok, result|error}`.
 * @param {boolean} [config.needsFakeOllama]
 */
export async function runStateEquivalenceContract(config) {
  const {
    domain,
    namespace,
    rustExample,
    seed,
    ops,
    captureOp,
    needsFakeOllama = false,
  } = config;
  children = [];
  log = (message) => console.log(`[rust-writes:${domain}] ${message}`);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `calmon-rust-writes-${domain}-`));
  const dbFile = path.join(dataDir, 'brain.db');
  const rustDbFile = path.join(dataDir, 'rust', 'brain.db');
  const opsFile = path.join(dataDir, 'ops.json');
  const outFile = path.join(dataDir, 'out.json');
  let fakeOllama = null;
  let express = null;

  try {
    // 1. banco temporário com o schema real + namespace semeado.
    log(`banco temporário: ${dataDir}`);
    createSeededDatabase(dbFile, namespace, seed);

    // 2. cópia ANTES das ops: Node e Rust partem do mesmo estado.
    copyDatabase(dbFile, rustDbFile);

    // 3. example Rust pronto antes de subir o Express (falha cedo).
    const binary = ensureRustExample(rustExample);

    if (needsFakeOllama) {
      fakeOllama = await startFakeOllama();
      log(`Ollama falso em ${fakeOllama.url} (só para a op de IA)`);
    }

    const [expressPort] = await freePorts(1);
    const baseUrl = `http://127.0.0.1:${expressPort}`;
    express = spawnTracked(
      'express',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressPort, dataDir, fakeOllama ? { OLLAMA_BASE_URL: fakeOllama.url } : {}),
      }
    );
    await waitForHttp(`${baseUrl}/livez`, 120_000, express);

    // 4. autenticação local (cookie + token de sessão).
    const session = await localSession(baseUrl);
    await changePassword(baseUrl, session.token);
    const auth = { 'X-calmon-Session': session.token };
    log('autenticado via /auth/local (sessão + troca de senha inicial)');

    // 5. MESMA lista de ops via HTTP nas rotas reais.
    const nodeResults = [];
    for (const op of ops) {
      nodeResults.push(
        await captureOp(
          { baseUrl, auth, request: (route, options) => fetchJson(baseUrl, route, options), expectStatus, fakeOllama },
          op
        )
      );
    }
    log(`${nodeResults.length} ops executadas no Express`);

    // 6. encerra o Express e roda o Rust contra a cópia idêntica do banco.
    await stopTracked(express);
    express = null;
    fs.writeFileSync(opsFile, JSON.stringify({ ops }, null, 2));
    const rustResults = runRustExample(binary, rustDbFile, opsFile, outFile);

    // 7. comparação normalizada com o primeiro diff explícito.
    compareResults(ops, nodeResults, rustResults);

    // 8. quick_check final nos dois bancos.
    assert.equal(quickCheck(dbFile), 'ok', 'quick_check final do banco do Node');
    assert.equal(quickCheck(rustDbFile), 'ok', 'quick_check final do banco do Rust');
    log(
      `PASS ${ops.length} ops equivalentes Node × Rust ` +
        `(${okCount(nodeResults)} ok, ${ops.length - okCount(nodeResults)} erro(s) esperado(s)); quick_check ok`
    );
  } catch (error) {
    console.error(`[rust-writes:${domain}] FAIL: ${error?.message || error}`);
    printDiagnostics();
    process.exitCode = 1;
  } finally {
    await stopAll();
    if (fakeOllama) await fakeOllama.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function okCount(results) {
  return results.filter((entry) => entry.ok).length;
}

export { printDiagnostics };
