#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `agents` (Lote N da Fase 4).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`);
 *  2. semeia referências de agente e histórico de conversa pelo store Node;
 *  3. copia o banco para o lado Rust;
 *  4. roda as MESMAS consultas das rotas migradas
 *     (`listAgentReferences`/`getAgentReference`/`listAgentHistoryMessages`)
 *     no Node e no Rust (example `agents-equivalence`, READ-ONLY);
 *  5. compara resultados (inclusive ordem das chaves) e `quick_check`.
 *
 * Normalização declarada: nenhuma nos resultados. O escopo por dono é o mesmo
 * nas duas pontas (catálogo compartilhado; referências/histórico por dono).
 * As escritas migradas são provadas ponta a ponta em `rust-writes-agents.mjs`.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const T = (day, seconds = 0) => `2026-01-0${day}T00:00:0${seconds}.000Z`;

const results = { passed: 0, failed: [] };
const log = (message) => console.log(`[sqlite-agents] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example agents-equivalence');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'agents-equivalence'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'agents-equivalence.exe' : 'agents-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function createSchemaDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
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
    brainName: 'Equivalência agents Node × Rust',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, scenario) {
  const store = openStore(dbFile);
  try {
    for (const reference of scenario.references ?? []) store.upsertAgentReference(reference.owner, reference.role, reference);
    for (const message of scenario.messages ?? []) {
      store.appendAgentHistoryMessage(message.role, message.session, message.kind, message.content, message.owner);
    }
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

function quickCheck(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
  } finally {
    db.close();
  }
}

const summary = (reference) => ({
  path: reference.path,
  title: reference.title,
  when_to_load: reference.when_to_load,
  size_bytes: reference.size_bytes,
  content_hash: reference.content_hash,
  updated_at: reference.updated_at,
});

const full = (reference) => ({
  ...summary(reference),
  content_markdown: reference.content_markdown,
});

function runNodeOps(dbFile, ops) {
  const store = openStore(dbFile);
  try {
    return ops.map((op) => {
      switch (op.op) {
        case 'listReferences':
          return store.listAgentReferences(op.owner, op.role).map(summary);
        case 'getReference': {
          const reference = store.getAgentReference(op.owner, op.role, op.path);
          return reference ? full(reference) : null;
        }
        case 'history':
          return store.listAgentHistoryMessages(op.role, op.session, op.owner);
        default:
          throw new Error(`operação Node não suportada: ${op.op}`);
      }
    });
  } finally {
    store.close();
  }
}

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
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results.map((entry) => {
    if (!entry.ok) throw new Error(`Rust falhou em ${entry.op}: ${entry.error?.message}`);
    return entry.result;
  });
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agents-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario);
    copyDatabase(nodeFile, rustFile);

    const nodeResults = runNodeOps(nodeFile, scenario.ops);
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(rustResults, nodeResults, `${scenario.name}: resultados divergentes`);
    assert.equal(
      JSON.stringify(rustResults),
      JSON.stringify(nodeResults),
      `${scenario.name}: ordem de chaves divergente`
    );
    assert.equal(quickCheck(rustFile), 'ok', `${scenario.name}: quick_check do lado Rust`);
    assert.equal(quickCheck(nodeFile), 'ok', `${scenario.name}: quick_check do lado Node`);

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-agents] FAIL ${scenario.name}: ${error?.message || error}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const references = [
  {
    owner: 'admin',
    role: 'tutor',
    path: 'references/guia.md',
    title: 'Guia',
    when_to_load: 'quando precisar',
    content_markdown: '# Guia\nConteúdo',
    origin: 'user',
  },
  {
    owner: 'admin',
    role: 'tutor',
    path: 'references/avancado.md',
    title: 'Avançado',
    when_to_load: 'sempre',
    content_markdown: 'Texto',
    origin: 'blueprint',
  },
  {
    owner: 'beto',
    role: 'tutor',
    path: 'references/guia.md',
    title: 'Do Beto',
    when_to_load: 'nunca',
    content_markdown: 'Outro dono',
    origin: 'user',
  },
  {
    owner: 'admin',
    role: 'outro',
    path: 'references/guia.md',
    title: 'Outro papel',
    when_to_load: 'x',
    content_markdown: 'Outro papel',
    origin: 'user',
  },
];

const messages = [
  { owner: 'admin', role: 'tutor', session: 's1', kind: 'user', content: 'primeira' },
  { owner: 'admin', role: 'tutor', session: 's1', kind: 'assistant', content: 'resposta' },
  { owner: 'admin', role: 'tutor', session: 's2', kind: 'user', content: 'outra sessão' },
  { owner: 'admin', role: 'tutor', session: 'default', kind: 'user', content: 'sessão padrão' },
  { owner: 'beto', role: 'tutor', session: 's1', kind: 'user', content: 'de outro dono' },
];

const scenarios = [
  {
    name: 'vazio',
    ops: [
      { op: 'listReferences', owner: 'admin', role: 'tutor' },
      { op: 'getReference', owner: 'admin', role: 'tutor', path: 'references/guia.md' },
      { op: 'history', owner: 'admin', role: 'tutor', session: 's1' },
    ],
  },
  {
    name: 'referências escopadas por dono e papel',
    references,
    ops: [
      { op: 'listReferences', owner: 'admin', role: 'tutor' },
      { op: 'listReferences', owner: 'beto', role: 'tutor' },
      { op: 'listReferences', owner: 'admin', role: 'outro' },
      { op: 'listReferences', owner: 'ninguem', role: 'tutor' },
      { op: 'listReferences', owner: 'admin', role: 'Tutor' },
    ],
  },
  {
    name: 'referência individual, path guard e normalização',
    references,
    ops: [
      { op: 'getReference', owner: 'admin', role: 'tutor', path: 'references/guia.md' },
      { op: 'getReference', owner: 'admin', role: 'tutor', path: 'References\\GUIA.MD' },
      { op: 'getReference', owner: 'admin', role: 'tutor', path: '../segredo.md' },
      { op: 'getReference', owner: 'admin', role: 'tutor', path: 'references/nao.md' },
      { op: 'getReference', owner: 'beto', role: 'tutor', path: 'references/guia.md' },
    ],
  },
  {
    name: 'histórico por dono, papel normalizado e sessão',
    messages,
    ops: [
      { op: 'history', owner: 'admin', role: 'tutor', session: 's1' },
      { op: 'history', owner: 'admin', role: 'Tutor', session: 's1' },
      { op: 'history', owner: 'admin', role: 'tutor', session: 's2' },
      { op: 'history', owner: 'admin', role: 'tutor', session: 'default' },
      { op: 'history', owner: 'beto', role: 'tutor', session: 's1' },
      { op: 'history', owner: 'admin', role: 'tutor', session: 'inexistente' },
    ],
  },
];

function main() {
  const binary = ensureRustBinary();
  for (const scenario of scenarios) runScenario(scenario, binary);
  if (results.failed.length) {
    throw new Error(`${results.failed.length} cenário(s) falharam: ${results.failed.join(', ')}`);
  }
  log(`PASS ${results.passed} cenários de equivalência Node × Rust`);
}

try {
  main();
} catch (error) {
  console.error(`[sqlite-agents] FAIL: ${error?.message || error}`);
  process.exit(1);
}
