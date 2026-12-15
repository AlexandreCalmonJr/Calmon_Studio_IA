#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `notebooks` (Fase 5).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o schema real do Node
 *     (`ensureNotebookSchema` do notebookEngine) e semeia o estado inicial;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (`NotebookEngine`) e no Rust
 *     (example `notebooks-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `assistant_folders`, `assistant_folder_sources` e
 *     `assistant_folder_deliverables` (+ `quick_check`/`foreign_key_check`).
 *
 * Normalização declarada: só timestamps ISO gerados pelo relógio
 * (`<ts>`). Ids são comparados exatos: o lado Node recebe UUIDs
 * determinísticos e o lado Rust recebe o mesmo id explícito em cada create.
 *
 * O runtime do calmon-storage continua READ-ONLY: o binário Rust só abre
 * CÓPIAS temporárias, via feature `test-writable`.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { NotebookEngine, ensureNotebookSchema } from '../../server/notebooks/notebookEngine.ts';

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
].join(' ');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';
const T5 = '2026-01-05T00:00:00.000Z';
const T6 = '2026-01-06T00:00:00.000Z';
const T7 = '2026-01-07T00:00:00.000Z';

const results = { passed: 0, failed: [] };
const log = (message) => console.log(`[sqlite-notebooks] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example notebooks-equivalence --features test-writable');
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
      'notebooks-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'notebooks-equivalence.exe' : 'notebooks-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(PRAGMAS);
  return db;
}

function createSchemaDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  try {
    ensureNotebookSchema(db);
  } finally {
    db.close();
  }
}

function seedDatabase(file, state) {
  const db = openDatabase(file);
  try {
    const insertFolder = db.prepare(
      `INSERT INTO assistant_folders
         (id, user_id, name, color_hex, icon, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const folder of state.folders ?? []) {
      insertFolder.run(
        folder.id,
        folder.user_id,
        folder.name,
        folder.color_hex ?? '#38bdf8',
        folder.icon ?? 'folder',
        folder.description ?? '',
        folder.created_at ?? T1,
        folder.updated_at ?? T1
      );
    }
    const insertSource = db.prepare(
      `INSERT INTO assistant_folder_sources
         (id, folder_id, user_id, title, source_type, content, selected, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const source of state.sources ?? []) {
      insertSource.run(
        source.id,
        source.folder_id,
        source.user_id,
        source.title,
        source.source_type ?? 'texto',
        source.content,
        source.selected === false ? 0 : 1,
        source.created_at ?? T1
      );
    }
    const insertDeliverable = db.prepare(
      `INSERT INTO assistant_folder_deliverables
         (id, folder_id, user_id, kind, title, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const deliverable of state.deliverables ?? []) {
      insertDeliverable.run(
        deliverable.id,
        deliverable.folder_id,
        deliverable.user_id,
        deliverable.kind,
        deliverable.title,
        deliverable.content,
        deliverable.created_at ?? T1
      );
    }
  } finally {
    db.close();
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

function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function nodeResult(op, fn) {
  try {
    return { op, ok: true, result: plain(fn()) };
  } catch (error) {
    const message = String(error?.message || error);
    const kind = /FOREIGN KEY/i.test(message) ? 'fk' : /UNIQUE/i.test(message) ? 'unique' : 'sql';
    return { op, ok: false, error: { kind, message } };
  }
}

/**
 * UUID determinístico para o lado Node: o id que o cenário declara
 * (`fld_<sufixo>`) é exatamente o que o engine gera (`prefixo +
 * uuid.slice(0, 12)`).
 */
function uuidForId(id) {
  const suffix = id.slice(id.indexOf('_') + 1);
  assert.equal(suffix.length, 12, `id de cenário precisa de 12 caracteres após o prefixo: ${id}`);
  return `${suffix}1-4111-8111-111111111111`;
}

async function withDeterministicUuids(ops, fn) {
  const queue = [];
  for (const op of ops) {
    if (op.input?.id) queue.push(uuidForId(op.input.id));
  }
  const original = crypto.randomUUID;
  crypto.randomUUID = () => {
    const next = queue.shift();
    if (!next) throw new Error('uuid determinístico esgotado: create sem id no cenário');
    return next;
  };
  try {
    return await fn();
  } finally {
    crypto.randomUUID = original;
    assert.equal(queue.length, 0, 'sobraram UUIDs determinísticos não consumidos');
  }
}

/**
 * O relógio do Node avança entre operações (2 ms), então `ORDER BY
 * created_at DESC` é determinístico e o lado Rust recebe `now` crescentes.
 */
async function runNodeOps(session, ops) {
  const out = [];
  for (const op of ops) {
    out.push(nodeResult(op.op, () => runNodeOp(session, op)));
    await delay(2);
  }
  return out;
}

function runNodeOp(session, op) {
  const { engine, db, userId } = session;
  switch (op.op) {
    case 'createFolder':
      return engine.createFolder(userId, op.input);
    case 'deleteFolder':
      return engine.deleteFolder(userId, op.folder_id);
    case 'addSource': {
      try {
        return engine.addSource(userId, op.folder_id, op.input);
      } catch (error) {
        // A rota converte a exceção em 404; na equivalência o resultado é null.
        if (/Pasta não encontrada/.test(String(error?.message))) return null;
        throw error;
      }
    }
    case 'toggleSourceSelected':
      return engine.toggleSourceSelected(userId, op.folder_id, op.source_id, op.selected);
    case 'deleteSource':
      return engine.deleteSource(userId, op.folder_id, op.source_id);
    case 'createDeliverable':
      return engine.generateDeliverable(userId, op.folder_id, op.input.kind, op.input.title);
    case 'listFolders':
      return engine.listFolders(userId);
    case 'listSources':
      return engine.listSources(userId, op.folder_id);
    case 'listDeliverables':
      return engine.listDeliverables(userId, op.folder_id);
    case 'quickCheck':
      return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
    case 'foreignKeyCheck':
      return db.prepare('PRAGMA foreign_key_check').all().length;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function runRust(binary, dbFile, userId, ops, workDir, label) {
  const opsFile = path.join(workDir, `${label}-ops.json`);
  const outFile = path.join(workDir, `${label}-out.json`);
  fs.writeFileSync(opsFile, JSON.stringify({ user_id: userId, ops }, null, 2));
  const run = spawnSync(binary, ['--db', dbFile, '--ops', opsFile, '--out', outFile], {
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`Rust falhou (code=${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
}

function dumpTables(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = (sql) => db.prepare(sql).all().map(plain);
    return {
      folders: all(
        `SELECT id, user_id, name, color_hex, icon, description, created_at, updated_at
           FROM assistant_folders ORDER BY id`
      ),
      sources: all(
        `SELECT id, folder_id, user_id, title, source_type, content, selected, created_at
           FROM assistant_folder_sources ORDER BY id`
      ),
      deliverables: all(
        `SELECT id, folder_id, user_id, kind, title, content, created_at
           FROM assistant_folder_deliverables ORDER BY id`
      ),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

function normalize(value) {
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? '<ts>' : value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function comparableResults(resultsList) {
  return resultsList.map((entry) => {
    if (entry.ok) return { op: entry.op, ok: true, result: entry.result };
    return { op: entry.op, ok: false, error: { kind: entry.error?.kind || 'sql' } };
  });
}

async function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-notebooks-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario.state ?? {});
    copyDatabase(nodeFile, rustFile);

    const db = openDatabase(nodeFile);
    const session = {
      engine: new NotebookEngine(db),
      db,
      userId: scenario.userId ?? 'ana',
    };
    let nodeResults;
    try {
      nodeResults = await withDeterministicUuids(scenario.ops, () =>
        runNodeOps(session, scenario.ops)
      );
    } finally {
      db.close();
    }

    const rustResults = runRust(
      binary,
      rustFile,
      scenario.userId ?? 'ana',
      scenario.ops,
      dir,
      'main'
    );

    assert.deepEqual(
      normalize(comparableResults(rustResults)),
      normalize(comparableResults(nodeResults)),
      `${scenario.name}: resultados divergentes`
    );
    assert.deepEqual(
      normalize(dumpTables(rustFile)),
      normalize(dumpTables(nodeFile)),
      `${scenario.name}: dump divergente`
    );
    scenario.check?.({ nodeResults, rustResults, nodeDump: dumpTables(nodeFile), rustDump: dumpTables(rustFile) });

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-notebooks] FAIL ${scenario.name}: ${error?.message || error}`);
    if (process.env.CALMON_NOTEBOOKS_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- cenários

const baseState = {
  folders: [
    { id: 'fld_seed_1', user_id: 'ana', name: 'Aula', updated_at: T2 },
    { id: 'fld_seed_2', user_id: 'carla', name: 'Da Carla', updated_at: T3 },
  ],
  sources: [
    {
      id: 'src_seed_1',
      folder_id: 'fld_seed_1',
      user_id: 'ana',
      title: 'Capítulo 1',
      content: 'O descobrimento do Brasil aconteceu em 1500.',
      selected: true,
      created_at: T1,
    },
    {
      id: 'src_seed_2',
      folder_id: 'fld_seed_1',
      user_id: 'ana',
      title: 'Rascunho',
      content: 'Fonte não marcada.',
      selected: false,
      created_at: T2,
    },
  ],
  deliverables: [
    {
      id: 'del_seed_1',
      folder_id: 'fld_seed_1',
      user_id: 'ana',
      kind: 'quiz',
      title: 'Quiz',
      content: 'Conteúdo',
      created_at: T1,
    },
  ],
};

const scenarios = [
  {
    name: 'vazio: leituras e integridade',
    state: {},
    ops: [
      { op: 'listFolders' },
      { op: 'listSources', folder_id: 'fld_x' },
      { op: 'listDeliverables', folder_id: 'fld_x' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'createFolder: defaults, cor inválida e truncamentos',
    state: {},
    ops: [
      {
        op: 'createFolder',
        input: { id: 'fld_aaaaaaaa-aa1', name: '   ', color_hex: 'vermelho', now: T1 },
      },
      {
        op: 'createFolder',
        input: {
          id: 'fld_aaaaaaaa-aa2',
          name: 'á'.repeat(100),
          color_hex: '#AbCdEf',
          icon: 'i'.repeat(40),
          description: 'd'.repeat(400),
          now: T2,
        },
      },
      { op: 'listFolders' },
    ],
    check({ nodeDump, rustDump }) {
      assert.equal(nodeDump.folders[0].name, 'Nova Pasta');
      assert.equal(nodeDump.folders[0].color_hex, '#38bdf8');
      assert.equal([...nodeDump.folders[1].name].length, 80);
      assert.equal(nodeDump.folders[1].icon.length, 32);
      assert.equal(nodeDump.folders[1].description.length, 300);
      assert.equal(nodeDump.folders[1].color_hex, '#AbCdEf');
    },
  },
  {
    name: 'deleteFolder: cascata de fontes e entregas',
    state: baseState,
    ops: [
      { op: 'deleteFolder', folder_id: 'fld_seed_1' },
      { op: 'deleteFolder', folder_id: 'fld_seed_1' },
      { op: 'listFolders' },
      { op: 'listSources', folder_id: 'fld_seed_1' },
      { op: 'listDeliverables', folder_id: 'fld_seed_1' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'addSource: seleção default, truncamento e pasta ausente',
    state: baseState,
    ops: [
      {
        op: 'addSource',
        folder_id: 'fld_seed_1',
        input: {
          id: 'src_bbbbbbbb-bb1',
          title: '  Título longo  ',
          source_type: 'texto',
          content: 'x'.repeat(130_000),
          now: T3,
        },
      },
      {
        op: 'addSource',
        folder_id: 'fld_seed_1',
        input: {
          id: 'src_bbbbbbbb-bb2',
          title: '',
          selected: false,
          content: 'sem seleção',
          now: T4,
        },
      },
      { op: 'addSource', folder_id: 'fld_inexistente', input: { title: 'x', content: 'y', now: T3 } },
      { op: 'listSources', folder_id: 'fld_seed_1' },
    ],
    check({ nodeResults, nodeDump }) {
      assert.equal(nodeResults[0].result.title, 'Título longo');
      assert.equal(nodeResults[0].result.content.length, 120_000);
      assert.equal(nodeResults[0].result.selected, true);
      assert.equal(nodeResults[1].result.title, 'Fonte sem título');
      assert.equal(nodeResults[1].result.selected, false);
      assert.equal(nodeResults[2].result, null);
      assert.equal(nodeDump.sources.length, 4);
    },
  },
  {
    name: 'toggle e delete de fonte: existente, repetido e de outro usuário',
    state: baseState,
    ops: [
      { op: 'toggleSourceSelected', folder_id: 'fld_seed_1', source_id: 'src_seed_1', selected: false },
      { op: 'toggleSourceSelected', folder_id: 'fld_seed_1', source_id: 'src_seed_1', selected: false },
      { op: 'toggleSourceSelected', folder_id: 'fld_seed_2', source_id: 'src_seed_1', selected: true },
      { op: 'deleteSource', folder_id: 'fld_seed_1', source_id: 'src_seed_2' },
      { op: 'deleteSource', folder_id: 'fld_seed_1', source_id: 'src_seed_2' },
      { op: 'listSources', folder_id: 'fld_seed_1' },
    ],
  },
  {
    name: 'createDeliverable: título por kind, custom e fontes selecionadas',
    state: baseState,
    ops: [
      {
        op: 'createDeliverable',
        folder_id: 'fld_seed_1',
        input: { id: 'del_cccccccc-cc1', kind: 'quiz', now: T4 },
      },
      {
        op: 'createDeliverable',
        folder_id: 'fld_seed_1',
        input: { id: 'del_cccccccc-cc2', kind: 'audio_overview', now: T5 },
      },
      {
        op: 'createDeliverable',
        folder_id: 'fld_seed_1',
        input: { id: 'del_cccccccc-cc3', kind: 'desconhecido', title: 'Meu Título', now: T6 },
      },
      {
        op: 'createDeliverable',
        folder_id: 'fld_seed_1',
        input: { id: 'del_cccccccc-cc4', kind: 'plano_aula', title: '   ', now: T7 },
      },
      { op: 'listDeliverables', folder_id: 'fld_seed_1' },
    ],
    check({ nodeResults, nodeDump }) {
      assert.equal(nodeResults[0].result.title, 'Quiz Interativo');
      assert.match(nodeResults[0].result.content, /Capítulo 1/);
      assert.doesNotMatch(nodeResults[0].result.content, /Rascunho/);
      assert.match(nodeResults[1].result.content, /Roteiro conversacional/);
      assert.equal(nodeResults[2].result.title, 'Meu Título');
      assert.equal(nodeResults[3].result.title, '');
      assert.equal(nodeDump.deliverables.length, 5);
    },
  },
  {
    name: 'createDeliverable em pasta ausente: FK falha e nada é gravado',
    state: {},
    ops: [
      {
        op: 'createDeliverable',
        folder_id: 'fld_inexistente',
        input: { id: 'del_dddddddd-dd1', kind: 'quiz', now: T3 },
      },
      { op: 'listDeliverables', folder_id: 'fld_inexistente' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'acentos, emoji e conteúdo longo em fonte e entrega',
    state: {
      folders: [{ id: 'fld_uni', user_id: 'ana', name: 'Ação 🚀', updated_at: T1 }],
    },
    ops: [
      {
        op: 'addSource',
        folder_id: 'fld_uni',
        input: {
          id: 'src_eeeeeeee-ee1',
          title: 'Habilidade Acentuação ção 🚀',
          source_type: 'codigo',
          content: 'instrução longa ção 🚀 '.repeat(500),
          now: T2,
        },
      },
      {
        op: 'createDeliverable',
        folder_id: 'fld_uni',
        input: { id: 'del_ffffffff-ff1', kind: 'flashcards', now: T3 },
      },
      { op: 'listFolders' },
      { op: 'listSources', folder_id: 'fld_uni' },
      { op: 'listDeliverables', folder_id: 'fld_uni' },
    ],
  },
];

async function main() {
  const binary = ensureRustBinary();
  for (const scenario of scenarios) await runScenario(scenario, binary);
  if (results.failed.length) {
    throw new Error(`${results.failed.length} cenário(s) falharam: ${results.failed.join(', ')}`);
  }
  log(`PASS ${results.passed} cenários de equivalência Node × Rust`);
}

main().catch((error) => {
  console.error(`[sqlite-notebooks] FAIL: ${error?.message || error}`);
  process.exit(1);
});
