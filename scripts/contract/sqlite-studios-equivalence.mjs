#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `studios` (Fase 4/5, Lote L).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`),
 *     abre o store e semeia `mcp_servers`, `approvals` e mensagens de código;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (métodos reais do store para
 *     coding messages/MCP/snapshots; o corpo dos handlers de mock/approvals é
 *     replicado no harness porque não é exportado pelo router) e no Rust
 *     (example `studios-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `coding_session_messages` + snapshots `mock_endpoints`/`approvals`
 *     (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()` → `<ts>`;
 *  - ids aleatórios `mock_<hex8>` → `<mock-id>`.
 * O restante (slices UTF-16, ordem das mensagens, ids autoincrement) é
 * comparado exato.
 *
 * O runtime do calmon-storage continua READ-ONLY: o binário Rust só abre
 * CÓPIAS temporárias, via feature `test-writable`.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { SQLITE_SCHEMA_DDL } from '../../server/brain/models.ts';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';
import { nowIso } from '../../server/state/serverState.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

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

const log = (message) => console.log(`[sqlite-studios] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example studios-equivalence --features test-writable');
  const build = spawnSync(
    cargoCommand(),
    [
      'build',
      '--quiet',
      '-p',
      'calmon-storage',
      '--features',
      'test-writable',
      '--example',
      'studios-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'studios-equivalence.exe' : 'studios-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function openDatabase(file, readOnly = false) {
  const db = readOnly ? new DatabaseSync(file, { readOnly: true }) : new DatabaseSync(file);
  if (!readOnly) db.exec(PRAGMAS);
  return db;
}

function createSchemaDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  try {
    db.exec(SQLITE_SCHEMA_DDL);
  } finally {
    db.close();
  }
}

function openStore(dbFile) {
  return createLocalSqliteBrainStore({
    dataDir: path.dirname(dbFile),
    dbFilename: path.basename(dbFile),
    brainName: 'Equivalência Node × Rust studios',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, seed) {
  const store = openStore(dbFile);
  try {
    for (const statement of seed?.sql ?? []) store.getDatabaseHandle().exec(statement);
    for (const [namespace, payload] of seed?.snapshots ?? []) {
      store.saveStateNamespace(namespace, payload);
    }
  } finally {
    store.close();
  }
}

function copyDatabase(from, to) {
  const db = openDatabase(from);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Espelho das operações do studiosRouter (os handlers não são exportados; o
// harness replica exatamente o corpo do Express, documentado acima).
// ---------------------------------------------------------------------------

function createMockEndpoint(store, body) {
  const rawPath = String(body?.path || '/api/mock').trim();
  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const record = {
    id: `mock_${crypto.randomBytes(4).toString('hex')}`,
    name: String(body?.name || 'Endpoint Simulado').trim(),
    method: String(body?.method || 'GET').toUpperCase(),
    path: normalizedPath,
    status_code: Math.min(599, Math.max(100, Number(body?.status_code) || 200)),
    latency_ms: Math.min(5000, Math.max(0, Number(body?.latency_ms) || 0)),
    response_body: body?.response_body ?? { status: 'ok' },
    enabled: body?.enabled !== false,
    created_at: nowIso(),
  };
  const current = store.loadStateNamespace('mock_endpoints') ?? [];
  store.saveStateNamespace('mock_endpoints', [
    record,
    ...current.filter((ep) => !(ep.method === record.method && ep.path === record.path)),
  ]);
  return record;
}

function deleteMockEndpoint(store, id) {
  const current = store.loadStateNamespace('mock_endpoints') ?? [];
  store.saveStateNamespace(
    'mock_endpoints',
    current.filter((ep) => ep.id !== id)
  );
  return { deleted: true };
}

function decideApproval(store, id, action) {
  const approvals = store.loadStateNamespace('approvals') ?? [];
  const item = approvals.find((a) => a.id === id);
  if (item) {
    item.status = action;
    store.saveStateNamespace('approvals', approvals);
  }
  return { status: action, id };
}

function runNodeOp(store, op) {
  switch (op.op) {
    case 'appendCodingMessage':
      return store.appendCodingMessage({
        session_id: op.session_id,
        project_id: op.project_id ?? null,
        role: op.role,
        content: op.content,
        tool_calls: op.tool_calls,
        tool_call_id: op.tool_call_id ?? null,
        tool_name: op.tool_name ?? null,
      });
    case 'listCodingMessages':
      return store.listCodingMessages(op.session_id);
    case 'clearCodingMessages':
      return store.clearCodingMessages(op.session_id);
    case 'createMockEndpoint':
      return createMockEndpoint(store, op.body);
    case 'deleteMockEndpoint':
      return deleteMockEndpoint(store, op.id);
    case 'loadMockEndpoints':
      return store.loadStateNamespace('mock_endpoints');
    case 'decideApproval':
      return decideApproval(store, op.id, op.action);
    case 'loadApprovals':
      return store.loadStateNamespace('approvals');
    case 'listMcpServers':
      return store.listMcpServers();
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(fn()) };
  } catch {
    return { op: op.op, ok: false, error: { kind: 'sql' } };
  }
}

function runNodeOps(store, ops) {
  return ops.map((op) => nodeResult(op, () => runNodeOp(store, op)));
}

// ---------------------------------------------------------------- Rust

function runRust(binary, dbFile, ops, workDir) {
  const opsFile = path.join(workDir, 'ops.json');
  const outFile = path.join(workDir, 'out.json');
  fs.writeFileSync(opsFile, JSON.stringify({ ops }, null, 2));
  const run = spawnSync(binary, ['--db', dbFile, '--ops', opsFile, '--out', outFile], {
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`Rust falhou (code=${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
}

// ---------------------------------------------------------------- comparação

function dumpTables(file) {
  const db = openDatabase(file, true);
  try {
    const all = (sql) => db.prepare(sql).all().map(plain);
    const snapshots = {};
    for (const row of all(
      "SELECT namespace, payload_json FROM app_state_snapshots WHERE namespace IN ('mock_endpoints','approvals') ORDER BY namespace"
    )) {
      snapshots[row.namespace] = JSON.parse(row.payload_json);
    }
    return {
      messages: all(
        `SELECT id, session_id, project_id, role, content, tool_calls_json, tool_call_id, tool_name
         FROM coding_session_messages ORDER BY id`
      ),
      snapshots,
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MOCK_ID = /^mock_[0-9a-f]{8}$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (MOCK_ID.test(value)) return '<mock-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

const NOW = '2026-01-01T00:00:00.000Z';

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-studios-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario.seed);
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    let nodeResults;
    try {
      nodeResults = runNodeOps(store, scenario.ops);
    } finally {
      store.close();
    }
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(
      normalize(rustResults),
      normalize(nodeResults),
      'resultados das operações divergem'
    );
    assert.deepEqual(
      normalize(dumpTables(rustFile)),
      normalize(dumpTables(nodeFile)),
      'estado final do banco diverge'
    );
    return scenario.ops.length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SCENARIOS = [
  {
    name: 'mensagens de código: append/list/slices/ordem/clear',
    seed: {
      sql: [
        `INSERT INTO coding_session_messages (session_id, project_id, role, content, created_at)
         VALUES ('sess-a', NULL, 'user', 'antiga', '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO coding_session_messages (session_id, project_id, role, content, created_at)
         VALUES ('sess-b', 'outro', 'assistant', 'de outra sessão', '2026-01-01T00:00:00.000Z')`,
      ],
    },
    ops: [
      {
        op: 'appendCodingMessage',
        session_id: 'sess-a',
        project_id: null,
        role: 'user',
        content: 'nova mensagem',
        now: NOW,
      },
      {
        op: 'appendCodingMessage',
        session_id: 'sess-a',
        project_id: 'proj-1',
        role: 'assistant',
        content: 'resposta com acento ção 🚀',
        tool_calls: [{ id: 't1', name: 'read_file' }],
        tool_call_id: 'call-1',
        tool_name: 'read_file',
        now: NOW,
      },
      {
        op: 'appendCodingMessage',
        session_id: 'sess-a',
        role: 'tool',
        // Só BMP: o corte de 32000 unidades não parte par substituto (o Rust
        // descarta o par partido, divergência já documentada no plano).
        content: 'á'.repeat(40_000),
        now: NOW,
      },
      { op: 'listCodingMessages', session_id: 'sess-a' },
      { op: 'listCodingMessages', session_id: 'sess-b' },
      { op: 'listCodingMessages', session_id: 'inexistente' },
      { op: 'clearCodingMessages', session_id: 'sess-a' },
      { op: 'clearCodingMessages', session_id: 'sess-a' },
      { op: 'listCodingMessages', session_id: 'sess-a' },
    ],
  },
  {
    name: 'mock endpoints: criar, substituir por método+caminho, defaults, apagar',
    seed: {
      snapshots: [
        [
          'mock_endpoints',
          [
            {
              id: 'mock_seed0001',
              name: 'Semeado',
              method: 'GET',
              path: '/api/users',
              status_code: 200,
              latency_ms: 45,
              response_body: { status: 'ok' },
              enabled: true,
              created_at: NOW,
            },
          ],
        ],
      ],
    },
    ops: [
      { op: 'createMockEndpoint', body: { path: 'api/x', method: 'get' }, now: NOW },
      {
        op: 'createMockEndpoint',
        body: {
          path: '/api/x',
          method: 'GET',
          name: '  Renomeado  ',
          status_code: '700',
          latency_ms: -5,
          response_body: null,
          enabled: false,
        },
        now: NOW,
      },
      {
        op: 'createMockEndpoint',
        body: { path: '/api/y', method: 'post', status_code: 99.5, latency_ms: 9999, response_body: { ok: 1 } },
        now: NOW,
      },
      { op: 'loadMockEndpoints' },
      { op: 'deleteMockEndpoint', id: 'mock_seed0001', now: NOW },
      { op: 'deleteMockEndpoint', id: 'mock_inexistente', now: NOW },
      { op: 'loadMockEndpoints' },
    ],
  },
  {
    name: 'approvals: decide encontrado, inexistente e id numérico',
    seed: {
      snapshots: [
        [
          'approvals',
          [
            { id: 'ap1', status: 'pending', action: 'x' },
            { id: 7, status: 'pending' },
          ],
        ],
      ],
    },
    ops: [
      { op: 'decideApproval', id: 'ap1', action: 'approved', now: NOW },
      { op: 'decideApproval', id: 'ap1', action: 'rejected', now: NOW },
      { op: 'decideApproval', id: 'nao-existe', action: 'approved', now: NOW },
      { op: 'decideApproval', id: '7', action: 'approved', now: NOW },
      { op: 'loadApprovals' },
    ],
  },
  {
    name: 'mcp servers: projeção do rowToMcpServer',
    seed: {
      sql: [
        `INSERT INTO mcp_servers (id, name, transport, endpoint, description, is_approved, is_builtin, status, tools_json, last_checked_at, created_at, updated_at)
         VALUES ('m1', 'Servidor HTTP', 'http', 'http://127.0.0.1:9', 'desc', 1, 0, 'online', '[{"name":"eco","description":"x"}]', '2026-01-02', '2026-01-01', '2026-01-02')`,
        `INSERT INTO mcp_servers (id, name, transport, endpoint, is_approved, is_builtin, status, tools_json, created_at, updated_at)
         VALUES ('m2', 'Builtin', 'stdio', 'cmd', 0, 1, 'offline', 'inválido', '2026-01-03', '2026-01-04')`,
      ],
    },
    ops: [{ op: 'listMcpServers' }],
  },
];

function main() {
  const binary = ensureRustBinary();
  let total = 0;
  for (const scenario of SCENARIOS) {
    const count = runScenario(scenario, binary);
    total += count;
    log(`PASS ${scenario.name} (${count} operações)`);
  }
  log(`PASS ${SCENARIOS.length} cenários, ${total} operações equivalentes`);
}

main();
