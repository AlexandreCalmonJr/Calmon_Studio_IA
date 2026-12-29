#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `workspace` (Fase 5, Lote E).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia os quatro namespaces de `persistWorkspace` com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das 5 rotas de escrita
 *     migradas de `workspaceRouter.ts` + `persistWorkspace`) e no Rust
 *     (example `workspace-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots` (+ `quick_check`).
 *
 * Normalização declarada: só o `updated_at` real dos snapshots (o store Node
 * usa o relógio do processo) e ids gerados (`pm_<ms>` e `chk_<8 hex>`) quando o
 * cenário não os injeta. Relógio (`now`) e ids das operações são comparados
 * exatos.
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
import { resolveSafeProjectFilePath } from '../../server/security/serverHardening.ts';
import {
  isHardBlockedWorkspacePath,
  isProtectedSecretPath,
} from '../../frontend-antigo/services/security/sentinelSecurity.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';
const T5 = '2026-01-05T00:00:00.000Z';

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
const log = (message) => console.log(`[sqlite-workspace] ${message}`);

/** Erro de rota espelhado (400/403/404 do Express). */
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
  log('cargo build --example workspace-equivalence --features test-writable');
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
      'workspace-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'workspace-equivalence.exe' : 'workspace-equivalence';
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
    store.saveStateNamespace('workspace_projects', state.projects ?? []);
    store.saveStateNamespace('ide_files', state.ideFiles ?? []);
    store.saveStateNamespace('ide_checkpoints', state.checkpoints ?? []);
    store.saveStateNamespace('project_memories', state.memories ?? []);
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

// ---------------------------------------------------------------------------
// Espelho das 5 rotas de escrita migradas de server/routes/workspaceRouter.ts.
// ---------------------------------------------------------------------------

/** `persistWorkspace` com o store real. */
function persistWorkspace(session) {
  session.store.saveStateNamespace('workspace_projects', session.projects);
  session.store.saveStateNamespace('ide_files', session.ideFiles);
  session.store.saveStateNamespace('ide_checkpoints', session.checkpoints.slice(0, 60));
  session.store.saveStateNamespace(
    'project_memories',
    Array.from(session.memories.entries())
  );
}

/** `DELETE /workspace/projects/:id` (workspaceRouter.ts:144-155). */
function deleteProject(session, op) {
  const projectId = String(op.projectId || '').trim();
  const before = session.projects.length;
  session.projects = session.projects.filter((project) => project.id !== projectId);
  if (session.projects.length === before) {
    throw new RouteError(404, 'Projeto não encontrado no workspace.');
  }
  session.memories.delete(projectId);
  persistWorkspace(session);
  return { deleted: true, project_id: projectId };
}

/** `POST /workspace/projects/:id/memory` (workspaceRouter.ts:286-294). */
function addMemory(session, op) {
  const projectId = String(op.projectId || '');
  const list = session.memories.get(projectId) || [];
  const entry = {
    id: op.entryId ?? `pm_${Date.now()}`,
    ...(op.body ?? {}),
    created_at: op.now,
  };
  list.unshift(entry);
  session.memories.set(projectId, list);
  persistWorkspace(session);
  return entry;
}

/** `POST /workspace/projects/:id/rollback` (workspaceRouter.ts:312-325). */
function rollback(session, op) {
  const latest = session.checkpoints[0];
  if (!latest) {
    throw new RouteError(404, 'Nenhum checkpoint disponível para rollback neste projeto.');
  }
  const file = session.ideFiles.find((entry) => entry.path === latest.file_path);
  if (file) {
    file.content = latest.previous_content;
    file.updated_at = op.now;
  }
  persistWorkspace(session);
  return {
    status: 'rolled_back',
    checkpoint_id: latest.id,
    file_path: latest.file_path,
  };
}

/** `POST /workspace/projects/:id/dockerize` (workspaceRouter.ts:359-377). */
function dockerize(session, op) {
  const projectId = String(op.projectId || 'workspace');
  const dockerfileContent = `FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["npm", "start"]\n`;
  const existing = session.ideFiles.find((file) => file.path === 'Dockerfile');
  if (existing) {
    existing.content = dockerfileContent;
    existing.updated_at = op.now;
  } else {
    session.ideFiles.push({
      path: 'Dockerfile',
      language: 'dockerfile',
      content: dockerfileContent,
      protected: false,
      updated_at: op.now,
    });
  }
  persistWorkspace(session);
  return { status: 'dockerized', project_id: projectId, files: ['Dockerfile'] };
}

/** `POST /workspace/projects/:id/files/write` (workspaceRouter.ts:228-280). */
function writeProjectFile(session, op) {
  const filePath = String(op.filePath || '').trim();
  const content = typeof op.content === 'string' ? op.content : '';
  const reason = String(op.reason || `Atualização em ${filePath}`).trim();
  if (!filePath) throw new RouteError(400, 'Caminho de arquivo obrigatório.');
  if (isHardBlockedWorkspacePath(filePath)) {
    throw new RouteError(403, 'Edição de segredos e bancos de dados é bloqueada nesta rota.');
  }
  const project = session.projects.find(
    (entry) => String(entry.id) === String(op.projectId)
  );
  const projectPath = project && typeof project.path === 'string' ? project.path : '';
  const baseDir = projectPath && fs.existsSync(projectPath) ? projectPath : process.cwd();
  try {
    resolveSafeProjectFilePath(baseDir, filePath);
  } catch (error) {
    throw new RouteError(400, error?.message || 'Caminho fora do workspace permitido.');
  }
  if (isProtectedSecretPath(filePath) && op.vaultLocked) {
    throw new RouteError(403, 'Vault Lock ativo: edição de arquivo sensível bloqueada.');
  }
  let existing = session.ideFiles.find((file) => file.path === filePath);
  const prev = existing?.content || '';
  if (!existing) {
    existing = {
      path: filePath,
      language: filePath.endsWith('.md') ? 'markdown' : 'typescript',
      content,
      protected: isProtectedSecretPath(filePath),
      updated_at: op.now,
    };
    session.ideFiles.push(existing);
  } else {
    existing.content = content;
    existing.updated_at = op.now;
  }
  const checkpoint = {
    id: op.checkpointId ?? `chk_${Math.random().toString(16).slice(2, 10)}`,
    file_path: filePath,
    label: reason,
    agent_name: op.agentName || 'workspace',
    previous_content: prev,
    new_content: content,
    created_at: op.now,
  };
  session.checkpoints.unshift(checkpoint);
  persistWorkspace(session);
  return { status: 'saved', file: existing, checkpoint };
}

function runNodeOp(session, op) {
  switch (op.op) {
    case 'deleteProject':
      return deleteProject(session, op);
    case 'addMemory':
      return addMemory(session, op);
    case 'rollback':
      return rollback(session, op);
    case 'dockerize':
      return dockerize(session, op);
    case 'writeProjectFile':
      return writeProjectFile(session, op);
    case 'listProjects':
      return session.projects;
    case 'listFiles':
      return session.ideFiles;
    case 'listCheckpoints':
      // A memória do Node guarda mais de 60 checkpoints; o snapshot (e o Rust)
      // só tem os 60 persistidos. A observação é o snapshot.
      return session.store.loadStateNamespace('ide_checkpoints') ?? [];
    case 'listMemories':
      return Array.from(session.memories.entries());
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
    return {
      snapshots: db
        .prepare(
          'SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace'
        )
        .all()
        .map(plain),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_IDS = /\b(pm_\d+|chk_[0-9a-f]{6,10})\b/g;

function normalizeString(value) {
  return value.replace(GENERATED_IDS, '<generated-id>');
}

function normalize(value) {
  if (typeof value === 'string') return normalizeString(value);
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/** Só o `updated_at` real do snapshot (relógio do processo Node) é volátil. */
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
    if (entry.ok) return { op: entry.op, ok: true, result: entry.result };
    return { op: entry.op, ok: false, error: { kind: entry.error?.kind || 'sql' } };
  });
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-workspace-eq-'));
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
        projects: store.loadStateNamespace('workspace_projects') ?? [],
        ideFiles: store.loadStateNamespace('ide_files') ?? [],
        checkpoints: store.loadStateNamespace('ide_checkpoints') ?? [],
        memories: new Map(store.loadStateNamespace('project_memories') ?? []),
      };
      nodeResults = runNodeOps(session, scenario.ops);
    } finally {
      db.close();
      store.close();
    }

    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(
      normalize(comparableResults(rustResults)),
      normalize(comparableResults(nodeResults)),
      `${scenario.name}: resultados divergentes`
    );
    assert.deepEqual(
      normalizeDump(dumpTables(rustFile)),
      normalizeDump(dumpTables(nodeFile)),
      `${scenario.name}: dump divergente`
    );
    scenario.check?.({ nodeResults, rustResults, nodeDump: dumpTables(nodeFile) });

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-workspace] FAIL ${scenario.name}: ${error?.message || error}`);
    if (process.env.CALMON_WORKSPACE_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- cenários

const seedProjects = [
  { id: 'p1', name: 'Projeto Um', description: 'primeiro', path: '.', files: ['server.ts'], created_at: T1 },
  { id: 'p2', name: 'Projeto Dois', path: 'docs', files: [], created_at: T2 },
];

const seedCheckpoints = [
  { id: 'chk_seed_1', file_path: 'src/a.ts', label: 'Edição inicial', agent_name: 'ana', previous_content: 'antigo', new_content: 'novo', created_at: T2 },
  { id: 'chk_seed_2', file_path: 'src/b.ts', label: 'Outra', agent_name: 'beto', previous_content: '', new_content: 'x', created_at: T1 },
];

const seedFiles = [
  { path: 'src/a.ts', language: 'typescript', content: 'novo', protected: false, updated_at: T2 },
];

const baseState = {
  projects: seedProjects,
  ideFiles: seedFiles,
  checkpoints: seedCheckpoints,
  memories: [
    ['p1', [{ id: 'm1', texto: 'memória 1', created_at: T1 }]],
    ['p2', [{ id: 'm2', texto: 'memória 2', created_at: T2 }]],
  ],
};

const scenarios = [
  {
    name: 'vazio: leituras e integridade',
    state: {},
    ops: [
      { op: 'listProjects' },
      { op: 'listFiles' },
      { op: 'listCheckpoints' },
      { op: 'listMemories' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'delete: remove projeto e memória; inexistente 404',
    state: baseState,
    ops: [
      { op: 'deleteProject', projectId: 'p1' },
      { op: 'deleteProject', projectId: 'p1' },
      { op: 'deleteProject', projectId: 'inexistente' },
      { op: 'listProjects' },
      { op: 'listMemories' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].ok, true);
      assert.equal(nodeResults[1].error.kind, 'not_found');
      assert.equal(nodeResults[3].result.length, 1);
      assert.equal(nodeResults[4].result.length, 1);
    },
  },
  {
    name: 'memory: unshift, id do body sobrescreve e projeto novo',
    state: baseState,
    ops: [
      { op: 'addMemory', projectId: 'p1', body: { texto: 'nova' }, now: T3, entryId: 'pm_fixo' },
      { op: 'addMemory', projectId: 'p1', body: { id: 'do-body', extra: [1, 2] }, now: T4, entryId: 'pm_fixo2' },
      { op: 'addMemory', projectId: 'p3', body: { texto: 'sem lista' }, now: T5, entryId: 'pm_fixo3' },
      { op: 'listMemories' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].result.id, 'pm_fixo');
      assert.equal(nodeResults[1].result.id, 'do-body');
      assert.equal(nodeResults[1].result.created_at, T4);
      assert.equal(nodeResults[3].result.length, 3);
    },
  },
  {
    name: 'rollback: checkpoint mais recente, arquivo ausente e sem checkpoint',
    state: baseState,
    ops: [
      { op: 'rollback', now: T3 },
      { op: 'listFiles' },
      { op: 'listCheckpoints' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].result.status, 'rolled_back');
      assert.equal(nodeResults[0].result.checkpoint_id, 'chk_seed_1');
      assert.equal(nodeResults[1].result[0].content, 'antigo');
    },
  },
  {
    name: 'rollback: sem checkpoint responde 404 sem persistir',
    state: { projects: seedProjects },
    ops: [{ op: 'rollback', now: T3 }, { op: 'quickCheck' }],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].error.kind, 'not_found');
    },
  },
  {
    name: 'dockerize: cria e atualiza o Dockerfile',
    state: baseState,
    ops: [
      { op: 'dockerize', projectId: 'p1', now: T3 },
      { op: 'dockerize', projectId: 'p1', now: T4 },
      { op: 'listFiles' },
    ],
    check({ nodeResults }) {
      const dockerfiles = nodeResults[2].result.filter((file) => file.path === 'Dockerfile');
      assert.equal(dockerfiles.length, 1);
      assert.equal(dockerfiles[0].updated_at, T4);
    },
  },
  {
    name: 'files/write: cria, atualiza, markdown e checkpoint',
    state: baseState,
    ops: [
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'src/novo.ts', content: 'const x = 1;', reason: 'criação', agentName: 'ana', now: T3, checkpointId: 'chk_fixo_1' },
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'src/novo.ts', content: 'const x = 2;', now: T4, checkpointId: 'chk_fixo_2' },
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'docs/nota.md', content: '# Nota', now: T5, checkpointId: 'chk_fixo_3' },
      { op: 'listFiles' },
      { op: 'listCheckpoints' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].result.file.language, 'typescript');
      assert.equal(nodeResults[1].result.checkpoint.previous_content, 'const x = 1;');
      assert.equal(nodeResults[2].result.file.language, 'markdown');
      assert.equal(nodeResults[2].result.checkpoint.label, 'Atualização em docs/nota.md');
      assert.equal(nodeResults[4].result.length, 5);
    },
  },
  {
    name: 'files/write: hard-block, path guard e vault lock',
    state: baseState,
    ops: [
      { op: 'writeProjectFile', projectId: 'p1', filePath: '.env', content: 'X=1', now: T3 },
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'brain.db', content: 'x', now: T3 },
      { op: 'writeProjectFile', projectId: 'p1', filePath: '../fora.ts', content: 'x', now: T3 },
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'senha.txt', content: 'x', now: T3, vaultLocked: true },
      { op: 'writeProjectFile', projectId: 'p1', filePath: 'senha.txt', content: 'x', now: T3, vaultLocked: false, checkpointId: 'chk_fixo_hb' },
      { op: 'writeProjectFile', projectId: 'p1', filePath: '', content: 'x', now: T3 },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].error.kind, 'validation');
      assert.equal(nodeResults[1].error.kind, 'validation');
      assert.equal(nodeResults[2].error.kind, 'validation');
      assert.equal(nodeResults[3].error.kind, 'validation');
      assert.equal(nodeResults[4].ok, true);
      assert.equal(nodeResults[5].error.kind, 'validation');
    },
  },
  {
    name: 'checkpoints cortados em 60 ao persistir',
    state: {
      projects: seedProjects,
      checkpoints: Array.from({ length: 70 }, (_, index) => ({
        id: `chk_${String(index).padStart(8, '0')}`,
        file_path: 'src/a.ts',
        label: `c${index}`,
        agent_name: 'ana',
        previous_content: '',
        new_content: String(index),
        created_at: T1,
      })),
    },
    ops: [{ op: 'dockerize', projectId: 'p1', now: T3 }, { op: 'listCheckpoints' }],
    check({ nodeResults, nodeDump }) {
      assert.equal(nodeResults[1].result.length, 60);
      const snapshot = nodeDump.snapshots.find((row) => row.namespace === 'ide_checkpoints');
      assert.equal(JSON.parse(snapshot.payload_json).length, 60);
    },
  },
  {
    name: 'unicode, emoji e conteúdo longo',
    state: { projects: [{ id: 'p-ção', name: 'Ação 🚀', path: '.' }] },
    ops: [
      { op: 'addMemory', projectId: 'p-ção', body: { texto: 'memória ção 🚀'.repeat(100) }, now: T3, entryId: 'pm_u' },
      { op: 'writeProjectFile', projectId: 'p-ção', filePath: 'src/ação.ts', content: 'const ção = "🚀";\n'.repeat(500), now: T4, checkpointId: 'chk_u' },
      { op: 'listMemories' },
      { op: 'listFiles' },
      { op: 'quickCheck' },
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
  console.error(`[sqlite-workspace] FAIL: ${error?.message || error}`);
  process.exit(1);
}
