#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `chat` (Fase 4/5, Lote O).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`);
 *  2. semeia `chat_sessions`/`chat_messages` pelo store Node;
 *  3. copia o banco para o lado Rust;
 *  4. roda a MESMA sequência de operações no Node (`ChatRepository` via store)
 *     e no Rust (example `chat-equivalence`, feature `test-writable`), incluindo
 *     as 4 escritas migradas (patch/delete/fork/branch);
 *  5. compara os resultados por operação e o estado final das tabelas.
 *
 * Normalização declarada: valores gerados pelo relógio (`updated_at`,
 * `last_activity`, timestamps do fork) viram `<now>`; ids do fork viram
 * `<fork-session>`/`<fork-message-N>`. Nenhuma outra diferença é tolerada.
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
const log = (message) => console.log(`[sqlite-chat] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example chat-equivalence --features test-writable');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--features', 'test-writable', '--example', 'chat-equivalence'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'chat-equivalence.exe' : 'chat-equivalence';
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
    brainName: 'Equivalência chat Node × Rust',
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

/** Mesma projeção de `GET /chat/sessions` no Express. */
function listResponse(sessions) {
  return sessions.map((session) => ({
    session_id: session.session_id,
    title: session.title,
    first_prompt: session.last_message_preview || session.title,
    task_count: session.message_count,
    message_count: session.message_count,
    last_activity: session.last_activity,
    first_intent: session.mode,
    pinned: session.pinned,
    folder_id: session.folder_id,
    studio_project_id: session.studio_project_id,
    settings: session.settings,
  }));
}

/** Mesma projeção de `GET /tasks` no Express. */
function mapTasks(tasks) {
  return tasks.map((task, index) => ({
    ...task,
    id: String(task.id || task.task_id || `task_${index}`),
    task_id: String(task.task_id || task.id || `task_${index}`),
    prompt: String(task.prompt || task.user_prompt || ''),
    intent: String(task.intent || task.classified_intent || 'planejamento'),
    is_completed:
      typeof task.is_completed === 'boolean' ? task.is_completed : task.status === 'completed',
  }));
}

/** Mesmo corpo de `GET /chat/sessions/:id/export` no Express. */
function exportMarkdown(store, sessionId, owner) {
  const session = store.getChatSessionForUser(sessionId, owner);
  if (!session) return null;
  return session.messages.length
    ? `# ${session.title}\n\n` +
        session.messages
          .map((message) => `### ${message.role === 'user' ? 'Você' : 'Calmon IA'}\n\n${message.content}`)
          .join('\n\n---\n\n')
    : '# Conversa vazia';
}

/** Mesmo handler de `PATCH /chat/sessions/:id` (patch → upsert → patch). */
function patchSession(store, sessionId, owner, patch) {
  let updated = store.patchChatSessionForUser(sessionId, owner, patch);
  if (!updated) {
    store.upsertChatSessionRecord({
      id: sessionId,
      user_id: owner,
      title: patch.title || 'Nova conversa',
      pinned: patch.pinned ?? false,
      folder_id: patch.folder_id ?? null,
      project_id: patch.studio_project_id ?? null,
      settings: patch.settings || {},
    });
    updated = store.patchChatSessionForUser(sessionId, owner, patch);
  }
  return updated || null;
}

function runNodeOps(dbFile, ops) {
  const store = openStore(dbFile);
  try {
    return ops.map((op) => {
      switch (op.op) {
        case 'listSessions':
          return listResponse(
            store.listChatSessionsForUser(op.owner, {
              folder_id: op.folder_id,
              project_id: op.project_id,
              pinned_only: op.pinned,
            })
          );
        case 'sessionDetail':
          return store.getChatSessionForUser(op.sessionId, op.owner);
        case 'search':
          return store.searchChatForUser(op.owner, op.query, op.limit ?? 30);
        case 'export':
          return exportMarkdown(store, op.sessionId, op.owner);
        case 'patch':
          return patchSession(store, op.sessionId, op.owner, op.patch ?? {});
        case 'delete':
          return store.deleteChatSessionForUser(op.sessionId, op.owner);
        case 'fork':
          return store.forkChatSessionForUser(
            op.sessionId,
            op.owner,
            op.upToMessageId ?? null,
            op.title
          );
        case 'branch':
          return store.switchMessageBranchForUser(op.sessionId, op.owner, op.messageId);
        case 'mapTasks':
          return mapTasks(op.tasks);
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

const SEED_LIMIT = '2026-01-04';
const FORK_SESSION = /^sess_[a-z0-9]+_[a-z0-9]{4}$/;
const FORK_MESSAGE = /^sess_[a-z0-9]+_[a-z0-9]{4}_m_(\d+)_[a-z0-9]{3}$/;

/** Normaliza relógio e ids do fork (únicas fontes de diferença declaradas). */
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) out[key] = normalize(inner);
    return out;
  }
  if (typeof value === 'string') {
    if (/^2026-\d\d-\d\dT/.test(value) && value >= SEED_LIMIT) return '<now>';
    if (FORK_MESSAGE.test(value)) return `<fork-message-${value.match(FORK_MESSAGE)[1]}>`;
    if (FORK_SESSION.test(value)) return '<fork-session>';
  }
  return value;
}

/** Estado final das tabelas (sem created_at/updated_at de sessão, voláteis). */
function snapshot(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const sessions = db
      .prepare(
        'SELECT id, user_id, title, mode, pinned, folder_id, project_id, settings_json FROM chat_sessions ORDER BY id'
      )
      .all()
      .map((row) => normalize({ ...row }));
    const messages = db
      .prepare(
        `SELECT id, session_id, role, content, agent_role, parent_message_id, branch_index,
                is_active_branch, attachments_json, telemetry_json, citations_json, created_at
         FROM chat_messages ORDER BY id`
      )
      .all()
      .map((row) => normalize({ ...row }));
    return { sessions, messages };
  } finally {
    db.close();
  }
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-chat-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario);
    copyDatabase(nodeFile, rustFile);

    const nodeResults = runNodeOps(nodeFile, scenario.ops);
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(
      normalize(rustResults),
      normalize(nodeResults),
      `${scenario.name}: resultados divergentes`
    );
    // Ordem das chaves também faz parte do contrato observável.
    assert.equal(
      JSON.stringify(normalize(rustResults)),
      JSON.stringify(normalize(nodeResults)),
      `${scenario.name}: ordem de chaves divergente`
    );
    assert.deepEqual(
      snapshot(rustFile),
      snapshot(nodeFile),
      `${scenario.name}: estado final do banco divergente`
    );
    assert.equal(quickCheck(rustFile), 'ok', `${scenario.name}: quick_check do lado Rust`);
    assert.equal(quickCheck(nodeFile), 'ok', `${scenario.name}: quick_check do lado Node`);

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-chat] FAIL ${scenario.name}: ${error?.message || error}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const seedSessions = [
  { id: 's1', user_id: 'ana', title: 'Primeira', pinned: false, created_at: T(1), updated_at: T(1) },
  { id: 's2', user_id: 'ana', title: 'Fixada', pinned: true, created_at: T(2), updated_at: T(2) },
  { id: 's3', user_id: 'beto', title: 'De outro', pinned: true, created_at: T(3), updated_at: T(3) },
];

const seedMessages = [
  ['m1', 's1', 'user', 'pergunta antiga', null, 1, '2026-01-01T00:00:01.000Z'],
  ['m2', 's1', 'assistant', 'resposta antiga', 'm1', 1, '2026-01-01T00:00:02.000Z'],
  ['m3', 's1', 'assistant', 'ramo alternativo', 'm1', 0, '2026-01-01T00:00:03.000Z'],
  ['m4', 's3', 'user', 'pergunta do beto', null, 1, '2026-01-03T00:00:01.000Z'],
].map(([id, session_id, role, content, parent_message_id, is_active_branch, created_at]) => ({
  id,
  session_id,
  user_id: session_id === 's3' ? 'beto' : 'ana',
  role,
  content,
  parent_message_id,
  is_active_branch,
  created_at,
}));

const scenarios = [
  {
    name: 'vazio',
    sessions: [],
    messages: [],
    ops: [
      { op: 'listSessions', owner: 'admin' },
      { op: 'sessionDetail', sessionId: 'nada', owner: 'admin' },
      { op: 'search', owner: 'admin', query: 'x' },
      { op: 'export', sessionId: 'nada', owner: 'admin' },
    ],
  },
  {
    name: 'leituras escopadas por owner',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'listSessions', owner: 'ana' },
      { op: 'listSessions', owner: 'ana', pinned: true },
      { op: 'listSessions', owner: 'ana', folder_id: 'f1' },
      { op: 'listSessions', owner: 'ana', project_id: 'p1' },
      { op: 'listSessions', owner: 'beto' },
      { op: 'listSessions', owner: 'ninguem' },
      { op: 'sessionDetail', sessionId: 's1', owner: 'ana' },
      { op: 'sessionDetail', sessionId: 's3', owner: 'ana' },
      { op: 'export', sessionId: 's1', owner: 'ana' },
      { op: 'export', sessionId: 's3', owner: 'ana' },
      { op: 'search', owner: 'ana', query: 'resposta' },
      { op: 'search', owner: 'ana', query: '  Fixada  ' },
      { op: 'search', owner: 'ana', query: 'inexistente' },
      { op: 'search', owner: 'beto', query: 'resposta' },
      { op: 'search', owner: 'ana', query: '' },
    ],
  },
  {
    name: 'patch cria e atualiza (nunca troca o dono)',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      {
        op: 'patch',
        sessionId: 's1',
        owner: 'ana',
        patch: { title: ' Renomeada ', pinned: true, settings: { tema: 'escuro' } },
      },
      {
        op: 'patch',
        sessionId: 's1',
        owner: 'ana',
        patch: { settings: { fonte: 'serif' } },
      },
      { op: 'patch', sessionId: 'nova', owner: 'ana', patch: {} },
      { op: 'patch', sessionId: 's3', owner: 'ana', patch: { title: 'Não pode' } },
    ],
  },
  {
    name: 'delete escopado ao dono',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'delete', sessionId: 's2', owner: 'ana' },
      { op: 'delete', sessionId: 's2', owner: 'ana' },
      { op: 'delete', sessionId: 's3', owner: 'ana' },
      { op: 'delete', sessionId: 's3', owner: 'beto' },
    ],
  },
  {
    name: 'branch alterna o ramo ativo',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'branch', sessionId: 's1', owner: 'ana', messageId: 'm3' },
      { op: 'branch', sessionId: 's1', owner: 'ana', messageId: 'm3' },
      { op: 'branch', sessionId: 's1', owner: 'ana', messageId: 'm1' },
      { op: 'branch', sessionId: 's1', owner: 'beto', messageId: 'm3' },
      { op: 'branch', sessionId: 's1', owner: 'ana', messageId: 'm4' },
      { op: 'sessionDetail', sessionId: 's1', owner: 'ana' },
    ],
  },
  {
    name: 'fork copia sessão e branch ativo',
    sessions: seedSessions,
    messages: seedMessages,
    ops: [
      { op: 'fork', sessionId: 's1', owner: 'ana' },
      { op: 'fork', sessionId: 's1', owner: 'ana', upToMessageId: 'm1', title: 'Corte' },
      { op: 'fork', sessionId: 's1', owner: 'beto' },
    ],
  },
  {
    name: 'projeção de tasks',
    sessions: [],
    messages: [],
    ops: [
      {
        op: 'mapTasks',
        tasks: [
          { task_id: 't1', user_prompt: 'fazer', status: 'completed', extra: 1 },
          { id: 't2', prompt: 'outra', intent: 'codigo', is_completed: false },
          {},
        ],
      },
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
  console.error(`[sqlite-chat] FAIL: ${error?.message || error}`);
  process.exit(1);
}
