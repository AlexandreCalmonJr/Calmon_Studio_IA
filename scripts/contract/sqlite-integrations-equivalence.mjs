#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `integrations` (Fase 4, Lote U).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `app_state_snapshots` (`integration_connectors`/`context_sets`)
 *     com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das 4 rotas migradas de
 *     `integrationsRouter.ts` + `integrationsCatalog.maskSecret`) e no Rust
 *     (example `integrations-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots` (+ `quick_check`).
 *
 * Normalização declarada:
 *  - a coluna `updated_at` de `app_state_snapshots` (o Node grava `nowIso()`
 *    do relógio real; o Rust usa o `now` fixo da operação) → `<ts>`;
 *  - nada mais: ids são fixos nas operações e os payloads são comparados
 *    exatamente (ordem de chaves incluída).
 *
 * O runtime do calmon-storage continua READ-ONLY: o binário Rust só abre
 * CÓPIAS temporárias, via feature `test-writable`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { SQLITE_SCHEMA_DDL } from '../../server/brain/models.ts';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';
import { maskSecret } from '../../frontend-antigo/services/store/integrationsCatalog.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

const log = (message) => console.log(`[sqlite-integrations] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example integrations-equivalence --features test-writable');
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
      'integrations-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'integrations-equivalence.exe' : 'integrations-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function openDatabase(file, readOnly = false) {
  return readOnly ? new DatabaseSync(file, { readOnly: true }) : new DatabaseSync(file);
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
    brainName: 'Equivalência Node × Rust integrations',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, state) {
  const store = openStore(dbFile);
  try {
    store.saveStateNamespace('integration_connectors', state.connectors);
    store.saveStateNamespace('context_sets', state.contextSets);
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
// Espelho das 4 rotas migradas de server/routes/integrationsRouter.ts.
// ---------------------------------------------------------------------------

function saveIntegrations(session) {
  session.store.saveStateNamespace('integration_connectors', session.connectors);
  session.store.saveStateNamespace('context_sets', session.contextSets);
}

function updateConnector(session, op) {
  const conn = session.connectors.find((c) => c.id === op.id);
  if (!conn) return null;
  const body = op.body ?? {};
  if (typeof body.connected === 'boolean') conn.connected = body.connected;
  if (typeof body.token === 'string' && body.token.trim()) {
    conn.masked_token = maskSecret(body.token.trim());
  }
  if (typeof body.target_ref === 'string') conn.target_ref = body.target_ref.trim();
  if (Array.isArray(body.allowed_agents)) conn.allowed_agents = body.allowed_agents.map(String);
  conn.last_synced_at = op.now;
  saveIntegrations(session);
  return conn;
}

function createContextSet(session, op) {
  const body = op.body ?? {};
  const name = String(body.name || '').trim();
  const content = String(body.content || '').trim();
  if (!name || !content) throw new Error('Nome e conteúdo são obrigatórios para o Context Set.');
  const created = {
    id: op.id,
    name,
    description: String(body.description || 'Pacote de contexto acoplável aos especialistas.'),
    source_type: body.source_type || 'markdown',
    source_ref: String(body.source_ref || 'manual.md'),
    content,
    token_estimate: Math.max(40, Math.round(content.length / 4)),
    allowed_agents:
      Array.isArray(body.allowed_agents) && body.allowed_agents.length
        ? body.allowed_agents.map(String)
        : ['calmon_master'],
    tags: Array.isArray(body.tags) ? body.tags.map(String) : ['contexto'],
    created_at: op.now,
    updated_at: op.now,
  };
  session.contextSets.unshift(created);
  saveIntegrations(session);
  return created;
}

function updateContextSetAgents(session, op) {
  const ctx = session.contextSets.find((c) => c.id === op.id);
  if (!ctx) return null;
  ctx.allowed_agents = Array.isArray(op.body?.allowed_agents)
    ? op.body.allowed_agents.map(String)
    : [];
  ctx.updated_at = op.now;
  saveIntegrations(session);
  return ctx;
}

function deleteContextSet(session, op) {
  session.contextSets = session.contextSets.filter((c) => c.id !== op.id);
  saveIntegrations(session);
  return null;
}

function runNodeOp(session, op) {
  switch (op.op) {
    case 'updateConnector':
      return updateConnector(session, op);
    case 'createContextSet':
      return createContextSet(session, op);
    case 'updateContextSetAgents':
      return updateContextSetAgents(session, op);
    case 'deleteContextSet':
      return deleteContextSet(session, op);
    case 'quickCheck':
      return Object.values(session.db.prepare('PRAGMA quick_check(1)').get())[0];
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(fn()) };
  } catch (error) {
    const message = String(error?.message || error);
    const kind = /Nome e conteúdo/.test(message) ? 'validation' : 'sql';
    return { op: op.op, ok: false, error: { kind } };
  }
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

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalize(value) {
  if (typeof value === 'string') return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function dumpTables(file) {
  const db = openDatabase(file, true);
  try {
    return {
      snapshots: db
        .prepare('SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace')
        .all()
        .map((row) => ({
          namespace: row.namespace,
          payload_json: JSON.parse(row.payload_json),
          updated_at: row.updated_at,
        })),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-integrations-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario.state ?? {});
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    const db = openDatabase(nodeFile);
    let nodeResults;
    try {
      const session = {
        store,
        db,
        connectors: store.loadStateNamespace('integration_connectors'),
        contextSets: store.loadStateNamespace('context_sets'),
      };
      nodeResults = scenario.ops.map((op) => nodeResult(op, () => runNodeOp(session, op)));
      store.saveStateNamespace('integration_connectors', session.connectors);
      store.saveStateNamespace('context_sets', session.contextSets);
    } finally {
      db.close();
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

const CONNECTORS = [
  {
    id: 'github',
    name: 'GitHub',
    tagline: 'Repositórios e pacotes',
    connected: false,
    masked_token: '',
    target_ref: '',
    allowed_agents: [],
    last_synced_at: null,
    last_sync_summary: null,
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    tagline: 'Modelos abertos',
    connected: false,
    masked_token: '',
    target_ref: '',
    allowed_agents: [],
  },
];

const CONTEXT_SETS = [
  {
    id: 'ctx_semeado',
    name: 'Contexto Semeado',
    description: 'd',
    source_type: 'markdown',
    source_ref: 'manual.md',
    content: 'conteúdo',
    token_estimate: 40,
    allowed_agents: ['calmon_master'],
    tags: ['contexto'],
    created_at: T1,
    updated_at: T1,
  },
];

const SCENARIOS = [
  {
    name: 'conector e context sets',
    state: { connectors: CONNECTORS, contextSets: CONTEXT_SETS },
    ops: [
      {
        op: 'updateConnector',
        id: 'github',
        body: {
          connected: true,
          token: '  ghp_abcdefghijkl  ',
          target_ref: '  acme/repo  ',
          allowed_agents: ['dev', 2],
        },
        now: T1,
      },
      {
        op: 'updateConnector',
        id: 'huggingface',
        body: { connected: true, token: 'curto', allowed_agents: [] },
        now: T2,
      },
      { op: 'updateConnector', id: 'nao_existe', body: { connected: true }, now: T2 },
      {
        op: 'createContextSet',
        id: 'ctx_contrato_1',
        body: {
          name: '  Contexto Contrato  ',
          content: '  texto de contexto  ',
          description: 'descrição',
          source_type: 'github',
          source_ref: 'repo.md',
          allowed_agents: ['a', 'b'],
          tags: ['x', 1],
        },
        now: T2,
      },
      {
        op: 'createContextSet',
        id: 'ctx_contrato_2',
        body: { name: 'Mínimo', content: 'x'.repeat(202) },
        now: T2,
      },
      {
        op: 'updateContextSetAgents',
        id: 'ctx_contrato_1',
        body: { allowed_agents: ['c', 3, null] },
        now: T3,
      },
      {
        op: 'updateContextSetAgents',
        id: 'ctx_contrato_1',
        body: {},
        now: T3,
      },
      { op: 'updateContextSetAgents', id: 'ctx_outro', body: {}, now: T3 },
      { op: 'deleteContextSet', id: 'ctx_contrato_1', now: T3 },
      { op: 'deleteContextSet', id: 'ctx_contrato_1', now: T3 },
      { op: 'deleteContextSet', id: 'ctx_semeado', now: T3 },
      { op: 'quickCheck' },
    ],
  },
  {
    name: 'validação de context set',
    state: { connectors: CONNECTORS, contextSets: [] },
    ops: [
      { op: 'createContextSet', id: 'ctx_vazio', body: { name: 'só nome' }, now: T1 },
      { op: 'createContextSet', id: 'ctx_vazio', body: { content: 'só conteúdo' }, now: T1 },
      { op: 'quickCheck' },
    ],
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
