#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `knowledge` (Fase 5, Lote G).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `app_state_snapshots`/`knowledge_documents` com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das rotas migradas de
 *     `knowledgeRouter.ts` + `persistKnowledge`/`persistMemories` com o store
 *     real e as funções puras de `secondBrain.ts`) e no Rust (example
 *     `knowledge-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots` e `knowledge_documents` (+ `quick_check` e
 *     `foreign_key_check`).
 *
 * Normalização declarada: só o `updated_at` real de `app_state_snapshots`
 * (relógio do processo Node). Relógio (`now`), ids e dono das operações são
 * injetados nos cenários e comparados exatos.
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
  computeTextEmbedding,
  distillConversationToMemory,
  searchBrainMemories,
} from '../../frontend-antigo/services/brain/secondBrain.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';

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

const results = { passed: 0, failed: [] };
const log = (message) => console.log(`[sqlite-knowledge] ${message}`);

class RouteError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
  }
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example knowledge-equivalence --features test-writable');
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
      'knowledge-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'knowledge-equivalence.exe' : 'knowledge-equivalence';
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
    db.exec(SQLITE_SCHEMA_DDL);
  } finally {
    db.close();
  }
}

function openStore(dbFile) {
  return createLocalSqliteBrainStore({
    dataDir: path.dirname(dbFile),
    dbFilename: path.basename(dbFile),
    brainName: 'Equivalência Node × Rust',
    assistantName: 'calmon',
  });
}

function seedDatabase(dbFile, state) {
  const store = openStore(dbFile);
  try {
    const docs = state.docs ?? [];
    const memories = state.memories ?? [];
    store.saveStateNamespace('knowledge_docs', docs);
    store.saveStateNamespace('brain_memories', memories.slice(0, 300));
    if (state.flags) store.saveStateNamespace('security_flags', state.flags);
    if (docs.length) {
      store.syncWorkspaceSnapshot({ agents: [], skills: [], workflows: [], knowledge: docs });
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

function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

/** `String(value)` do JS para os tipos que chegam em JSON. */
function jsString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    return Array.isArray(value) ? value.map(jsString).join(',') : '[object Object]';
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// Espelho das rotas migradas de server/routes/knowledgeRouter.ts.
// ---------------------------------------------------------------------------

function persistKnowledge(session) {
  session.store.saveStateNamespace('knowledge_docs', session.docs);
  session.store.syncWorkspaceSnapshot({
    agents: [],
    skills: [],
    workflows: [],
    knowledge: session.docs,
  });
}

function persistMemories(session) {
  session.store.saveStateNamespace('brain_memories', session.memories.slice(0, 300));
}

function indexText(session, op) {
  const body = op.body ?? {};
  const content = jsString(body.content || '');
  const doc = {
    name: jsString(body.doc_name || `nota-${Date.now()}.md`).trim().slice(0, 140),
    category: jsString(body.category || 'anotacoes').trim().slice(0, 60),
    chunks: Math.max(1, Math.ceil(content.length / 650)),
    size_bytes: Buffer.byteLength(content, 'utf8'),
    file_type: 'md',
    indexed_at: op.now,
    content,
  };
  session.docs = [doc, ...session.docs.filter((d) => d.name !== doc.name)];
  persistKnowledge(session);
  return doc;
}

function deleteDocument(session, op) {
  session.docs = session.docs.filter((d) => d.name !== op.name);
  persistKnowledge(session);
  return { deleted: true };
}

function createMemory(session, op) {
  const body = op.body ?? {};
  const title = jsString(body.title || '').trim();
  const content = jsString(body.content || '').trim();
  if (!title || !content) {
    throw new RouteError(400, 'Título e conteúdo são obrigatórios para salvar no Cérebro.');
  }
  const layerRaw = jsString(body.layer || 'private');
  const layer = layerRaw === 'household' || layerRaw === 'agent' ? layerRaw : 'private';
  const tags = Array.isArray(body.tags)
    ? body.tags.map((tag) => jsString(tag).trim()).filter(Boolean)
    : [];
  const created = {
    id: op.id,
    title,
    content,
    layer,
    owner_user_id: op.owner.username,
    owner_name: op.owner.display_name,
    agent_role: body.agent_role ? jsString(body.agent_role) : null,
    agent_name: body.agent_name ? jsString(body.agent_name) : null,
    source_kind: body.source_kind || 'manual',
    source_label: jsString(body.source_label || `Adicionado por ${op.owner.display_name}`),
    source_url: body.source_url ? jsString(body.source_url) : null,
    tags,
    pinned: Boolean(body.pinned),
    confidence: 0.96,
    embedding: computeTextEmbedding(`${title} ${content} ${tags.join(' ')}`),
    created_at: op.now,
    updated_at: op.now,
  };
  session.memories.unshift(created);
  persistMemories(session);
  return created;
}

function distillMemory(session, op) {
  const body = op.body ?? {};
  const prompt = jsString(body.prompt || '').trim();
  const answer = jsString(body.answer || '').trim();
  if (!prompt && !answer) {
    throw new RouteError(400, 'Conteúdo insuficiente para destilar.');
  }
  const distilled = distillConversationToMemory({
    prompt: prompt || answer.slice(0, 60),
    answer: answer || prompt,
    ownerUserId: op.owner.username,
    ownerName: op.owner.display_name,
    agentRole: body.agent_role ? jsString(body.agent_role) : undefined,
    agentName: body.agent_name ? jsString(body.agent_name) : undefined,
    sources: Array.isArray(body.sources) ? body.sources : undefined,
    layer: body.layer,
  });
  const created = { ...distilled, id: op.id, created_at: op.now, updated_at: op.now };
  session.memories.unshift(created);
  persistMemories(session);
  return created;
}

function updateMemory(session, op) {
  const memory = session.memories.find(
    (entry) => entry.id === op.id && entry.owner_user_id === op.actor
  );
  if (!memory) throw new RouteError(404, 'Memória não encontrada.');
  const body = op.body ?? {};
  if (typeof body.title === 'string' && body.title.trim()) memory.title = body.title.trim();
  if (typeof body.content === 'string' && body.content.trim()) memory.content = body.content.trim();
  if (body.layer === 'private' || body.layer === 'agent' || body.layer === 'household') {
    memory.layer = body.layer;
  }
  if (typeof body.pinned === 'boolean') memory.pinned = body.pinned;
  if (Array.isArray(body.tags)) {
    memory.tags = body.tags.map((tag) => jsString(tag).trim()).filter(Boolean);
  }
  memory.embedding = computeTextEmbedding(
    `${memory.title} ${memory.content} ${memory.tags.join(' ')}`
  );
  memory.updated_at = op.now;
  persistMemories(session);
  return memory;
}

function deleteMemory(session, op) {
  const memory = session.memories.find(
    (entry) => entry.id === op.id && entry.owner_user_id === op.actor
  );
  if (!memory) throw new RouteError(404, 'Memória não encontrada.');
  session.memories = session.memories.filter((entry) => entry.id !== op.id);
  persistMemories(session);
  return { deleted: true };
}

function saveSettings(session, op) {
  session.store.saveStateNamespace('security_flags', op.flags);
  session.flags = op.flags;
  return null;
}

function searchKnowledge(session, op) {
  const query = op.query.toLowerCase();
  return session.docs
    .filter(
      (doc) =>
        !query ||
        String(doc.name).toLowerCase().includes(query) ||
        String(doc.content).toLowerCase().includes(query)
    )
    .slice(0, op.limit)
    .map((doc) => ({
      doc_name: doc.name,
      category: doc.category,
      score: 0.94,
      snippet: doc.content.slice(0, 600),
    }));
}

function searchMemories(session, op) {
  return searchBrainMemories(session.memories, op.query, op.options ?? {});
}

function runNodeOp(session, op) {
  switch (op.op) {
    case 'indexDocument':
      return indexText(session, op);
    case 'deleteDocument':
      return deleteDocument(session, op);
    case 'createMemory':
      return createMemory(session, op);
    case 'distillMemory':
      return distillMemory(session, op);
    case 'updateMemory':
      return updateMemory(session, op);
    case 'deleteMemory':
      return deleteMemory(session, op);
    case 'saveSettings':
      return saveSettings(session, op);
    case 'listDocuments':
      return session.docs;
    case 'listMemories':
      return session.store.loadStateNamespace('brain_memories') ?? [];
    case 'listFlags':
      return session.store.loadStateNamespace('security_flags') ?? {};
    case 'searchMemories':
      return searchMemories(session, op);
    case 'searchKnowledge':
      return searchKnowledge(session, op);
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
    const kind =
      error instanceof RouteError
        ? error.status === 404
          ? 'not_found'
          : 'validation'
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
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = (sql) => db.prepare(sql).all().map(plain);
    const snapshots = all(
      'SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace'
    ).map((row) => ({ ...row, payload_json: JSON.parse(row.payload_json) }));
    return {
      snapshots,
      knowledgeDocuments: all(
        `SELECT name, category, file_type, content, chunks, size_bytes, indexed_at
           FROM knowledge_documents ORDER BY name`
      ),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_NOTE_NAME = /\bnota-\d+\.md\b/g;

function normalizeString(value) {
  return value.replace(GENERATED_NOTE_NAME, '<nota-id>');
}

function normalize(value) {
  if (typeof value === 'string') return normalizeString(value);
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function normalizeDump(dump) {
  return normalize({
    ...dump,
    snapshots: dump.snapshots.map((row) => ({
      ...row,
      updated_at: ISO_TIMESTAMP.test(row.updated_at) ? '<ts>' : row.updated_at,
    })),
  });
}

function comparableResults(resultsList) {
  return resultsList.map((entry) => {
    if (entry.ok) return { op: entry.op, ok: true, result: normalize(entry.result) };
    return { op: entry.op, ok: false, error: { kind: entry.error?.kind || 'sql' } };
  });
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-knowledge-eq-'));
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
        docs: store.loadStateNamespace('knowledge_docs') ?? [],
        memories: store.loadStateNamespace('brain_memories') ?? [],
        flags: store.loadStateNamespace('security_flags') ?? {},
      };
      nodeResults = runNodeOps(session, scenario.ops);
    } finally {
      db.close();
      store.close();
    }

    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(
      comparableResults(rustResults),
      comparableResults(nodeResults),
      `${scenario.name}: resultados divergentes`
    );
    assert.deepEqual(
      normalizeDump(dumpTables(rustFile)),
      normalizeDump(dumpTables(nodeFile)),
      `${scenario.name}: dump divergente`
    );
    scenario.check?.({ nodeResults, rustResults });

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-knowledge] FAIL ${scenario.name}: ${error?.message || error}`);
    if (process.env.CALMON_KNOWLEDGE_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- cenários

const owner = { username: 'ana', display_name: 'Ana' };

const seedDocs = [
  {
    name: 'arquitetura.md',
    category: 'projeto',
    chunks: 2,
    size_bytes: 20,
    file_type: 'md',
    indexed_at: T1,
    content: 'Guia de orquestração multiagente do Calmon.',
  },
  {
    name: 'política.md',
    category: 'qa_guideline',
    chunks: 1,
    size_bytes: 10,
    file_type: 'md',
    indexed_at: T2,
    content: 'Aprovação humana obrigatória.',
  },
];

const seedMemories = [
  {
    id: 'mem_seed_1',
    title: 'Receita de pão',
    content: 'farinha, água e sal',
    layer: 'private',
    owner_user_id: 'ana',
    owner_name: 'Ana',
    agent_role: null,
    agent_name: null,
    source_kind: 'manual',
    source_label: 'Adicionado por Ana',
    source_url: null,
    tags: ['casa', 'cozinha'],
    pinned: true,
    confidence: 0.96,
    embedding: computeTextEmbedding('Receita de pão farinha, água e sal casa cozinha'),
    created_at: T1,
    updated_at: T1,
  },
  {
    id: 'mem_seed_2',
    title: 'Pão de queijo',
    content: 'polvilho e queijo',
    layer: 'household',
    owner_user_id: 'maria',
    owner_name: 'Maria',
    agent_role: null,
    agent_name: null,
    source_kind: 'manual',
    source_label: 'Adicionado por Maria',
    source_url: null,
    tags: [],
    pinned: false,
    confidence: 0.96,
    embedding: computeTextEmbedding('Pão de queijo polvilho e queijo'),
    created_at: T2,
    updated_at: T2,
  },
  {
    id: 'mem_seed_3',
    title: 'Segredo de outro usuário',
    content: 'pão invisível',
    layer: 'private',
    owner_user_id: 'beto',
    owner_name: 'Beto',
    agent_role: 'researcher',
    agent_name: 'Atlas',
    source_kind: 'manual',
    source_label: 'Adicionado por Beto',
    source_url: null,
    tags: [],
    pinned: false,
    confidence: 0.96,
    embedding: computeTextEmbedding('Segredo de outro usuário pão invisível'),
    created_at: T3,
    updated_at: T3,
  },
];

const scenarios = [
  {
    name: 'vazio: leituras e integridade',
    state: {},
    ops: [
      { op: 'listDocuments' },
      { op: 'listMemories' },
      { op: 'listFlags' },
      { op: 'searchKnowledge', query: '', limit: 10 },
      { op: 'searchMemories', query: '', options: { username: 'ana' } },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'indexação: default, acentos, substituição e remoção',
    state: { docs: seedDocs },
    ops: [
      { op: 'indexDocument', body: {}, now: T1 },
      {
        op: 'indexDocument',
        body: { doc_name: '  notas/área.md  ', category: '  estudo longo  ', content: 'Ação rápida ção 🚀' },
        now: T2,
      },
      {
        op: 'indexDocument',
        body: { doc_name: 'notas/área.md', content: 'Substituído', category: 'x' },
        now: T3,
      },
      { op: 'listDocuments' },
      { op: 'searchKnowledge', query: 'aprovação', limit: 10 },
      { op: 'searchKnowledge', query: 'substituído', limit: 1 },
      { op: 'searchKnowledge', query: '', limit: 2 },
      { op: 'deleteDocument', name: 'arquitetura.md', now: T4 },
      { op: 'deleteDocument', name: 'inexistente.md', now: T4 },
      { op: 'listDocuments' },
    ],
  },
  {
    name: 'memórias: criar, buscar, editar e apagar com dono',
    state: { memories: seedMemories },
    ops: [
      {
        op: 'createMemory',
        id: 'mem_test_1',
        owner,
        now: T3,
        body: {
          title: '  Minha nota  ',
          content: '  corpo da nota  ',
          tags: [' a ', 1, ''],
          layer: 'household',
          agent_role: 'researcher',
          agent_name: 'Atlas',
          pinned: true,
        },
      },
      {
        op: 'createMemory',
        id: 'mem_test_2',
        owner,
        now: T4,
        body: { title: '', content: 'x' },
      },
      {
        op: 'distillMemory',
        id: 'mem_test_3',
        owner,
        now: T4,
        body: {
          prompt: 'Como fazer pão?',
          answer: '```ts\nsegredo\n```\nUse farinha e água.',
          sources: [{ title: 'site', url: 'https://x.example' }],
        },
      },
      {
        op: 'distillMemory',
        id: 'mem_test_4',
        owner,
        now: T4,
        body: { prompt: '', answer: 'resposta longa com acentuação ção' },
      },
      {
        op: 'updateMemory',
        id: 'mem_test_1',
        actor: 'beto',
        body: { title: 'não pode' },
        now: T4,
      },
      {
        op: 'updateMemory',
        id: 'mem_test_1',
        actor: 'ana',
        body: {
          title: '  Editada  ',
          content: 'novo corpo',
          layer: 'agent',
          pinned: false,
          tags: [' x ', '', 2],
        },
        now: T4,
      },
      { op: 'deleteMemory', id: 'mem_test_1', actor: 'beto', now: T4 },
      { op: 'deleteMemory', id: 'mem_test_1', actor: 'ana', now: T4 },
      { op: 'listMemories' },
      { op: 'searchMemories', query: 'pão', options: { username: 'ana', limit: 60 } },
      {
        op: 'searchMemories',
        query: '',
        options: { username: 'ana', layer: 'household', limit: 10 },
      },
      {
        op: 'searchMemories',
        query: 'pao',
        options: { username: 'ana', agentRole: 'researcher', pinnedOnly: true, limit: 10 },
      },
    ],
  },
  {
    name: 'settings: flags persistidas',
    state: { flags: { brainAutoDistill: false } },
    ops: [
      { op: 'listFlags' },
      {
        op: 'saveSettings',
        flags: {
          networkIsolated: false,
          killSwitchActive: true,
          vaultLocked: false,
          piiShieldEnabled: true,
          quarantinedAgents: ['a1'],
          onboardingCompleted: true,
          brainAutoDistill: true,
        },
        now: T2,
      },
      { op: 'listFlags' },
    ],
  },
  {
    name: 'corte de 300 memórias no snapshot',
    state: {
      memories: Array.from({ length: 305 }, (_, index) => ({
        id: `mem_${String(index).padStart(3, '0')}`,
        title: `memória ${index}`,
        content: 'conteúdo',
        layer: 'private',
        owner_user_id: 'ana',
        owner_name: 'Ana',
        source_kind: 'manual',
        source_label: 'seed',
        tags: [],
        pinned: false,
        confidence: 0.96,
        created_at: T1,
        updated_at: T1,
      })),
    },
    ops: [
      {
        op: 'createMemory',
        id: 'mem_nova',
        owner,
        now: T2,
        body: { title: 'nova', content: 'chegou depois' },
      },
      { op: 'listMemories' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[1].result.length, 300);
      assert.equal(nodeResults[1].result[0].id, 'mem_nova');
    },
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
  console.error(`[sqlite-knowledge] FAIL: ${error?.message || error}`);
  process.exit(1);
}
