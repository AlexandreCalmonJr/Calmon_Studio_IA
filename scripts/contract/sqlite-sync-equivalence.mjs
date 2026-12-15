#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `sync` (Fase 4, Lote J).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`);
 *  2. semeia `chat_sessions`/`chat_messages` pelo store Node;
 *  3. copia o banco para o lado Rust;
 *  4. roda as MESMAS consultas do `GET /sync/delta`
 *     (`listChatSessionsForUser`/`getChatSessionMessagesRelational`) no Node e
 *     no Rust (example `sync-equivalence`, conexão READ-ONLY);
 *  5. compara os resultados (inclusive a ordem das chaves) e o `quick_check`.
 *
 * Normalização declarada: nenhuma nos resultados; só o corte de 140 unidades
 * UTF-16 do preview é a aproximação documentada do Rust (par substituto
 * partido é descartado inteiro). Os cenários evitam esse caso.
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

const T = (day) => `2026-01-0${day}T00:00:00.000Z`;
const results = { passed: 0, failed: [] };
const log = (message) => console.log(`[sqlite-sync] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example sync-equivalence');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'sync-equivalence'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'sync-equivalence.exe' : 'sync-equivalence';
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
    brainName: 'Equivalência sync Node × Rust',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, scenario) {
  const store = openStore(dbFile);
  try {
    for (const session of scenario.sessions ?? []) store.upsertChatSessionRecord(session);
    for (const message of scenario.messages ?? []) store.appendChatMessageRecord(message);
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

/** Remove protótipos estranhos (linhas do node:sqlite) antes de comparar. */
function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function runNodeOps(dbFile, ops) {
  const store = openStore(dbFile);
  try {
    return ops.map((op) => {
      switch (op.op) {
        case 'listSessions':
          return store.listChatSessionsForUser(op.owner, { limit: op.limit }).map((session) => ({
            session_id: session.session_id,
            title: session.title,
            message_count: session.message_count,
            last_message_preview: session.last_message_preview,
            last_activity: session.last_activity,
          }));
        case 'messages':
          return plain(store.getChatSessionMessagesRelational(op.sessionId, op.limit));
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
  const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
  return parsed.map((entry) => {
    if (!entry.ok) throw new Error(`Rust falhou em ${entry.op}: ${entry.error?.message}`);
    return entry.result;
  });
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-sync-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario);
    copyDatabase(nodeFile, rustFile);

    const nodeResults = runNodeOps(nodeFile, scenario.ops);
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(rustResults, nodeResults, `${scenario.name}: resultados divergentes`);
    // Ordem das chaves também faz parte do contrato observável.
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
    console.error(`[sqlite-sync] FAIL ${scenario.name}: ${error?.message || error}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const seedSessions = [
  { id: 's1', user_id: 'ana', title: 'Primeira', pinned: false, created_at: T(1), updated_at: T(1) },
  { id: 's2', user_id: 'ana', title: 'Fixada', pinned: true, created_at: T(2), updated_at: T(2) },
  { id: 's3', user_id: 'ana', title: 'Recente', pinned: false, created_at: T(3), updated_at: T(3) },
  { id: 's4', user_id: 'beto', title: 'De outro', pinned: true, created_at: T(4), updated_at: T(4) },
];

const seedMessages = [
  ['m1', 's1', 'user', 'pergunta antiga', null, 1, '2026-01-01T00:00:01.000Z'],
  ['m2', 's1', 'assistant', 'resposta antiga', 'calmon_master', 1, '2026-01-01T00:00:02.000Z'],
  ['m3', 's1', 'assistant', 'ramo inativo', null, 0, '2026-01-01T00:00:03.000Z'],
  ['m4', 's2', 'user', 'pergunta fixada', null, 1, '2026-01-02T00:00:01.000Z'],
].map(([id, session_id, role, content, agent_role, is_active_branch, created_at]) => ({
  id,
  session_id,
  user_id: 'ana',
  role,
  content,
  agent_role,
  is_active_branch,
  created_at,
}));

const scenarios = [
  {
    name: 'vazio',
    sessions: [],
    messages: [],
    ops: [
      { op: 'listSessions', owner: 'admin', limit: 60 },
      { op: 'messages', sessionId: 'nada', limit: 40 },
    ],
  },
  {
    name: 'owner, ordenação pinned/updated e limite',
    sessions: seedSessions,
    ops: [
      { op: 'listSessions', owner: 'ana', limit: 60 },
      { op: 'listSessions', owner: 'ana', limit: 2 },
      { op: 'listSessions', owner: 'beto', limit: 60 },
      { op: 'listSessions', owner: 'ninguem', limit: 60 },
    ],
  },
  {
    name: 'mensagens do branch ativo com limites',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'messages', sessionId: 's1', limit: 40 },
      { op: 'messages', sessionId: 's1', limit: 2 },
      { op: 'messages', sessionId: 's1', limit: 0 },
      { op: 'messages', sessionId: 's1', limit: -3 },
      { op: 'messages', sessionId: 's2', limit: 1000 },
    ],
  },
  {
    name: 'preview de 140 unidades UTF-16',
    sessions: [{ id: 's5', user_id: 'ana', title: 'Longa', created_at: T(5), updated_at: T(5) }],
    messages: [
      {
        id: 'm5',
        session_id: 's5',
        user_id: 'ana',
        role: 'user',
        content: 'ç'.repeat(138) + '🚀x',
        created_at: '2026-01-05T00:00:01.000Z',
      },
      {
        id: 'm6',
        session_id: 's5',
        user_id: 'ana',
        role: 'assistant',
        content: 'a'.repeat(200),
        created_at: '2026-01-05T00:00:02.000Z',
      },
    ],
    ops: [{ op: 'listSessions', owner: 'ana', limit: 60 }],
  },
  {
    name: 'defaults e clamp dos limites',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'listSessions', owner: 'ana', limit: 0 },
      { op: 'listSessions', owner: 'ana', limit: -5 },
      { op: 'listSessions', owner: 'ana', limit: 9999 },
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
  console.error(`[sqlite-sync] FAIL: ${error?.message || error}`);
  process.exit(1);
}
