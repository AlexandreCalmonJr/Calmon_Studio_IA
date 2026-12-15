#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `maestro` (Fase 4/5, Lote I).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`),
 *     instancia o `OfflineBrainEngine` (cria as tabelas da cache/fila) e semeia
 *     cache/fila com o próprio engine + SQL direto;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (`OfflineBrainEngine` +
 *     `buildExcelGenUiDashboard` + `ENRICHED_AGENT_PLAYBOOKS`) e no Rust
 *     (example `maestro-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `offline_semantic_cache` e `offline_sync_queue` (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()` (relógio dos dois lados nunca é o mesmo)
 *    → `<ts>`;
 *  - ids aleatórios da fila `oq_<hex>-<hex>` (randomUUID) → `<oq-id>`.
 * O id determinístico da cache (`sc_<sha256>`) e o `payload_sha256` são
 * comparados exatos. Nada mais é normalizado.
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
import { OfflineBrainEngine } from '../../server/brain/offlineBrainEngine.ts';
import {
  ENRICHED_AGENT_PLAYBOOKS,
  buildExcelGenUiDashboard,
} from '../../server/maestro/maestroEngine.ts';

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

const log = (message) => console.log(`[sqlite-maestro] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example maestro-equivalence --features test-writable');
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
      'maestro-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'maestro-equivalence.exe' : 'maestro-equivalence';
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
    brainName: 'Equivalência Node × Rust maestro',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, seed) {
  const store = openStore(dbFile);
  try {
    const engine = new OfflineBrainEngine(store.getDatabaseHandle());
    for (const op of seed?.ops ?? []) runNodeOp(engine, op);
    for (const statement of seed?.sql ?? []) store.getDatabaseHandle().exec(statement);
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
// Espelho das operações do offlineBrainEngine + funções puras do maestro.
// ---------------------------------------------------------------------------

function runNodeOp(engine, op) {
  switch (op.op) {
    case 'storeCache':
      return engine.storeSemanticCache(
        op.user,
        op.question,
        op.answer,
        op.source ?? 'Cérebro Local'
      );
    case 'queryCache':
      return engine.querySemanticCache(op.user, op.question, op.threshold ?? 0.42);
    case 'enqueue':
      return engine.enqueueOfflineAction(op.user, op.entityType, op.payload);
    case 'listQueue':
      return engine.listPendingSync(op.user, op.limit ?? 100, op.offset ?? 0);
    case 'markSynced':
      return engine.markSynced(op.user, op.ids);
    case 'markSyncedAll': {
      const ids = engine.listPendingSync(op.user, 500).map((item) => item.id);
      return engine.markSynced(op.user, ids);
    }
    case 'excelDashboard':
      return buildExcelGenUiDashboard(op.title, op.rows, op.labelKey, op.valueKey);
    case 'playbooks':
      return ENRICHED_AGENT_PLAYBOOKS;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(fn()) };
  } catch (error) {
    return { op: op.op, ok: false, error: { kind: 'sql' } };
  }
}

function runNodeOps(engine, ops) {
  return ops.map((op) => nodeResult(op, () => runNodeOp(engine, op)));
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
    return {
      cache: all(
        'SELECT id, user_id, question_norm, answer, source_label FROM offline_semantic_cache ORDER BY id'
      ),
      queue: all(
        `SELECT entity_type, payload_json, payload_sha256, status, synced_at
         FROM offline_sync_queue ORDER BY payload_sha256, entity_type`
      ),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const OQ_ID = /^oq_[0-9a-f]{8}-[0-9a-f]{3}$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (OQ_ID.test(value)) return '<oq-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-maestro-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario.seed);
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    let nodeResults;
    try {
      const engine = new OfflineBrainEngine(store.getDatabaseHandle());
      nodeResults = runNodeOps(engine, scenario.ops);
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
    name: 'cache semântica: exata, aproximada, upsert e miss',
    seed: {
      ops: [
        { op: 'storeCache', user: 'ana', question: 'Qual é a taxa Selic hoje?', answer: '15% ao ano', source: 'BCB' },
        { op: 'storeCache', user: 'ana', question: 'Qual a cotação do dólar?', answer: 'R$ 5,40', source: 'BCB' },
        { op: 'storeCache', user: 'bia', question: 'Qual é a taxa Selic hoje?', answer: 'do outro dono', source: 'X' },
      ],
    },
    ops: [
      { op: 'queryCache', user: 'ana', question: 'qual e a taxa selic hoje' },
      { op: 'queryCache', user: 'ana', question: 'taxa selic' },
      { op: 'queryCache', user: 'ana', question: 'Em uma frase, o que é a taxa Selic?' },
      { op: 'queryCache', user: 'ana', question: 'previsão do tempo em salvador' },
      { op: 'queryCache', user: 'bia', question: 'Qual é a taxa Selic hoje?' },
      { op: 'storeCache', user: 'ana', question: 'Qual é a taxa Selic hoje?', answer: '16% ao ano', source: 'BCB' },
      { op: 'queryCache', user: 'ana', question: 'Qual é a taxa Selic hoje?' },
    ],
  },
  {
    name: 'fila offline: enfileirar, listar, sincronizar',
    seed: {
      sql: [
        `INSERT INTO offline_sync_queue
           (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at)
         VALUES ('oq_fixo0001', 'ana', 'nota', '{"x":1}',
                 'seed-sha', 'pending', '2026-01-01T00:00:00.000Z', NULL)`,
      ],
    },
    ops: [
      { op: 'enqueue', user: 'ana', entityType: 'nota', payload: { titulo: 'rascunho', n: 2 } },
      { op: 'enqueue', user: 'ana', entityType: 'tarefa', payload: { prazo: 'amanhã', ok: true } },
      { op: 'listQueue', user: 'ana' },
      { op: 'listQueue', user: 'ana', limit: 1, offset: 1 },
      { op: 'listQueue', user: 'ana', limit: 0 },
      { op: 'listQueue', user: 'ana', limit: 999 },
      { op: 'listQueue', user: 'ana', limit: 5, offset: -3 },
      { op: 'markSynced', user: 'ana', ids: ['oq_fixo0001', 'oq_inexistente'] },
      { op: 'markSyncedAll', user: 'ana' },
      { op: 'listQueue', user: 'ana' },
      { op: 'listQueue', user: 'bia' },
    ],
  },
  {
    name: 'cache: limiar e semelhança',
    seed: {
      ops: [
        { op: 'storeCache', user: 'ana', question: 'como declarar imposto de renda', answer: 'pelo site da receita', source: 'RFB' },
        { op: 'storeCache', user: 'ana', question: 'imposto de renda 2026', answer: 'prazo em maio', source: 'RFB' },
      ],
    },
    ops: [
      { op: 'queryCache', user: 'ana', question: 'imposto de renda', threshold: 0.1 },
      { op: 'queryCache', user: 'ana', question: 'imposto de renda', threshold: 0.99 },
      { op: 'queryCache', user: 'ana', question: 'declarar imposto' },
      { op: 'queryCache', user: 'ana', question: '' },
      { op: 'queryCache', user: 'ana', question: '   ' },
    ],
  },
  {
    name: 'funções puras: playbooks e dashboard',
    ops: [
      { op: 'playbooks' },
      {
        op: 'excelDashboard',
        title: 'Vendas',
        rows: [
          { produto: 'A', total: 10 },
          { produto: 'B', total: '2.5' },
          { produto: 'C', total: 'abc' },
          { total: 7.125 },
        ],
        labelKey: 'produto',
        valueKey: 'total',
      },
      {
        op: 'excelDashboard',
        title: 'Negativos',
        rows: [{ l: 'x', v: -1.005 }, { l: 'y', v: -0.004 }],
        labelKey: 'l',
        valueKey: 'v',
      },
      { op: 'excelDashboard', title: '', rows: [], labelKey: '', valueKey: '' },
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
