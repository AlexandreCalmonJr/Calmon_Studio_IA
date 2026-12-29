#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `packs` (Fase 4/5, Lote H).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `custom_packs`/`installed_packs` com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das rotas migradas de
 *     `packsRouter.ts` + `packsRepo.ts` + funções puras de `modulePackEngine.ts`)
 *     e no Rust (example `packs-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `installed_packs`, `custom_packs`, `audit_logs` e `app_state_snapshots`
 *     (+ `quick_check` e `foreign_key_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()`/`Date.now()` (o relógio dos dois lados
 *    nunca é o mesmo) → `<ts>`;
 *  - ids de auditoria `aud_<ms base36>_<hex>` → `<audit-id>`;
 *  - ordem de listas que dependem de `updated_at`/`installed_at` (empates no
 *    mesmo milissegundo) → ordenadas por id em `custom_packs`, `packs` e
 *    `installed_pack_ids`.
 * Todo o resto (catálogo, payload, tabs, resumo, erros) é comparado exato.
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
import {
  MODULE_PACK_CATALOG,
  getUnlockedTabsForPacks,
  mergeCatalogWithCustomPacks,
  summarizeInstalledPacks,
} from '../../frontend-antigo/services/store/modulePackEngine.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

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

const log = (message) => console.log(`[sqlite-packs] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example packs-equivalence --features test-writable');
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
      'packs-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'packs-equivalence.exe' : 'packs-equivalence';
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
    brainName: 'Equivalência Node × Rust packs',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, state) {
  const store = openStore(dbFile);
  try {
    for (const custom of state.customPacks ?? []) {
      store.upsertCustomPack('admin', custom);
    }
    for (const record of state.installed ?? []) {
      store.installPackRecord(record.owner, record.pack_id, record.version);
    }
    if (state.agents) store.saveStateNamespace('agents_list', state.agents);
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
// Espelho das rotas migradas de server/routes/packsRouter.ts (+ packsRepo).
// ---------------------------------------------------------------------------

function listAdminPacks(session) {
  return {
    custom_packs: session.store.listCustomPacks(),
    official_pack_ids: MODULE_PACK_CATALOG.map((pack) => pack.id),
  };
}

/** `buildPacksResponsePayload` sem o provisionamento (mesma fronteira do Rust). */
function buildPayload(session, owner) {
  const installedRecords = session.store.listInstalledPacks(owner);
  const customPacks = session.store.listCustomPacks();
  const mergedCatalog = mergeCatalogWithCustomPacks(customPacks);
  const installedMap = new Map(installedRecords.map((record) => [record.pack_id, record]));
  const installedIds = installedRecords.map((record) => record.pack_id);
  const packs = mergedCatalog.map((pack) => {
    const record = installedMap.get(pack.id);
    return {
      ...pack,
      installed: Boolean(record),
      installed_version: record?.version || null,
      installed_at: record?.installed_at || null,
    };
  });
  return {
    packs,
    custom_packs: customPacks,
    installed_pack_ids: installedIds,
    unlocked_tabs: getUnlockedTabsForPacks(installedIds, customPacks),
    summary: summarizeInstalledPacks(installedIds, customPacks),
  };
}

function runNodeOp(session, op) {
  switch (op.op) {
    case 'listAdminPacks':
      return listAdminPacks(session);
    case 'upsertCustomPack':
      return session.store.upsertCustomPack(op.created_by, op.input);
    case 'deleteCustomPack':
      return session.store.deleteCustomPack(op.actor, op.pack_id);
    case 'buildPayload':
      return buildPayload(session, op.owner);
    case 'quickCheck':
      return Object.values(session.db.prepare('PRAGMA quick_check(1)').get())[0];
    case 'foreignKeyCheck':
      return session.db.prepare('PRAGMA foreign_key_check').all().length;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(fn()) };
  } catch (error) {
    const message = String(error?.message || error);
    const kind = /pertence a um pacote oficial|Informe um nome de pacote/.test(message)
      ? 'validation'
      : /FOREIGN KEY/i.test(message)
        ? 'fk'
        : /UNIQUE/i.test(message)
          ? 'unique'
          : 'sql';
    return { op: op.op, ok: false, error: { kind } };
  }
}

function runNodeOps(session, ops) {
  return ops.map((op) => nodeResult(op, () => runNodeOp(session, op)));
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
      installed: all(
        'SELECT owner_user_id, pack_id, version, is_installed FROM installed_packs ORDER BY owner_user_id, pack_id'
      ),
      custom: all(
        'SELECT id, name, tagline, description, category, version, accent_color, definition_json, created_by FROM custom_packs ORDER BY id'
      ),
      audits: all(
        'SELECT id, action, actor, resource, detail, created_at FROM audit_logs ORDER BY action, resource, detail'
      ),
      snapshots: all(
        'SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace'
      ).map((row) => ({ ...row, payload_json: JSON.parse(row.payload_json) })),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const AUDIT_ID = /^aud_[a-z0-9]+_[0-9a-f]+$/;

function sortById(items) {
  return Array.isArray(items)
    ? [...items].sort((left, right) => String(left?.id).localeCompare(String(right?.id)))
    : items;
}

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    if (AUDIT_ID.test(value)) return '<audit-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = normalize(item);
    if ('custom_packs' in out) out.custom_packs = sortById(out.custom_packs);
    if ('packs' in out) out.packs = sortById(out.packs);
    if ('installed_pack_ids' in out) {
      out.installed_pack_ids = [...out.installed_pack_ids].sort();
    }
    return out;
  }
  return value;
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-packs-eq-'));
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
      const session = { store, db };
      nodeResults = runNodeOps(session, scenario.ops);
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

const SCENARIOS = [
  {
    name: 'payload semeia defaults',
    state: {},
    ops: [
      { op: 'buildPayload', owner: 'ana', now: T1 },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'CRUD de pacote personalizado',
    state: {
      customPacks: [{ id: 'pacote_semeado', name: 'Pacote Semeado', tabs: ['coding'] }],
      installed: [{ owner: 'ana', pack_id: 'pacote_semeado', version: '2.0.0' }],
    },
    ops: [
      { op: 'listAdminPacks' },
      {
        op: 'upsertCustomPack',
        input: {
          id: 'pacote_alpha',
          name: 'Pacote Alpha',
          category: 'development',
          tabs: ['coding', 'skills', 'coding', 'nao_existe'],
          agents: [
            { name: 'Agente Um', installed_skills: ['S1', 'S1'], allowed_tools: ['read_file'] },
            { proper_name: 'Agente Dois', handle: 'dois', autonomy_level: 'autonomous' },
          ],
          skills: ['A', 'A', 'B'],
          mcp_presets: ['mcp_git_inspector', 'mcp_git_inspector'],
          workflows: ['Fluxo 1'],
          study_tracks: [
            {
              title: 'Trilha Alpha',
              document_name: 'trilha alpha!.md',
              markdown_content: '# Trilha',
            },
            { title: 'x' },
          ],
        },
        created_by: 'admin',
        now: T1,
        generated_id: 'pack_x',
      },
      { op: 'buildPayload', owner: 'ana', now: T1 },
      {
        op: 'upsertCustomPack',
        input: { id: 'pacote_alpha', name: 'Pacote Alpha Editado', tabs: ['workspace'] },
        created_by: 'dev',
        now: T2,
        generated_id: 'pack_x',
      },
      { op: 'listAdminPacks' },
      { op: 'deleteCustomPack', pack_id: 'pacote_semeado', actor: 'admin', now: T3 },
      { op: 'deleteCustomPack', pack_id: 'pacote_semeado', actor: 'admin', now: T3 },
      { op: 'buildPayload', owner: 'ana', now: T3 },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'validações',
    state: {},
    ops: [
      {
        op: 'upsertCustomPack',
        input: { id: 'engineering_architecture', name: 'Oficial' },
        created_by: 'admin',
        now: T1,
        generated_id: 'pack_x',
      },
      {
        op: 'upsertCustomPack',
        input: { name: 'ab' },
        created_by: 'admin',
        now: T1,
        generated_id: 'pack_x',
      },
      { op: 'listAdminPacks' },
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
