#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `studio-extensions` (Fase 4/5, Lote M).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`),
 *     abre o store e semeia as tabelas do domínio;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (métodos reais do
 *     `store.studioExtRepo`) e no Rust (example
 *     `studio-extensions-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico das
 *     tabelas do domínio (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()`/`strftime` → `<ts>`;
 *  - ids aleatórios `fld_/prj_/prm_/prmv_/artv_` + 12 hex → `<...-id>`.
 * O restante (slices UTF-16, ordem das chaves, versões, upserts) é comparado
 * exato.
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

const log = (message) => console.log(`[sqlite-studio-extensions] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example studio-extensions-equivalence --features test-writable');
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
      'studio-extensions-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe =
    process.platform === 'win32'
      ? 'studio-extensions-equivalence.exe'
      : 'studio-extensions-equivalence';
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
    brainName: 'Equivalência Node × Rust studio-extensions',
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

function runNodeOp(store, op) {
  const repo = store.studioExtRepo;
  switch (op.op) {
    case 'listFolders':
      return repo.listFolders(op.owner);
    case 'createFolder':
      return repo.createFolder(op.owner, op.input);
    case 'updateFolder':
      return repo.updateFolder(op.owner, op.id, op.patch);
    case 'deleteFolder':
      return repo.deleteFolder(op.owner, op.id);
    case 'listProjects':
      return repo.listProjects(op.owner);
    case 'getProject':
      return repo.getProject(op.owner, op.id, op.include_documents ?? true);
    case 'createProject':
      return repo.createProject(op.owner, op.input);
    case 'updateProject':
      return repo.updateProject(op.owner, op.id, op.patch);
    case 'deleteProject':
      return repo.deleteProject(op.owner, op.id);
    case 'deleteProjectDocument':
      return repo.deleteProjectDocument(op.owner, op.project_id, op.doc_id);
    case 'listPrompts':
      return repo.listPrompts(op.owner);
    case 'createPrompt':
      return repo.createPrompt(op.owner, op.input);
    case 'updatePrompt':
      return repo.updatePrompt(op.owner, op.id, op.patch);
    case 'deletePrompt':
      return repo.deletePrompt(op.owner, op.id);
    case 'incrementPromptUsage':
      return repo.incrementPromptUsage(op.owner, op.id);
    case 'listPromptVersions':
      return repo.listPromptVersions(op.owner, op.prompt_id);
    case 'listArtifactVersions':
      return repo.listArtifactVersions(op.owner, op.artifact_id);
    case 'saveArtifactVersion':
      return repo.saveArtifactVersion(op.owner, op.artifact_id, op.input);
    case 'getUserQuota':
      return repo.getUserQuota(op.owner);
    case 'getUserQuotaUsageSnapshot':
      return repo.getUserQuotaUsageSnapshot(op.owner);
    case 'checkUserQuota':
      return repo.checkUserQuota(op.owner);
    case 'listAllUserQuotas':
      return repo.listAllUserQuotas();
    case 'upsertUserQuota':
      return repo.upsertUserQuota(op.owner, op.patch);
    case 'listStudioPreferences':
      return repo.listStudioPreferences(op.owner);
    case 'recordStudioModuleVisit':
      return repo.recordStudioModuleVisit(op.owner, op.module_id);
    case 'toggleStudioModuleFavorite':
      return repo.toggleStudioModuleFavorite(op.owner, op.module_id, op.explicit_value);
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

function dumpTables(file) {
  const db = openDatabase(file, true);
  try {
    const all = (sql) => db.prepare(sql).all().map(plain);
    return {
      chat_folders: all('SELECT * FROM chat_folders ORDER BY name, position'),
      chat_sessions: all('SELECT id, user_id, folder_id, project_id FROM chat_sessions ORDER BY id'),
      studio_projects: all('SELECT * FROM studio_projects ORDER BY name'),
      studio_project_documents: all(
        'SELECT * FROM studio_project_documents ORDER BY title'
      ),
      studio_project_chunks: all(
        'SELECT * FROM studio_project_chunks ORDER BY doc_id, chunk_index'
      ),
      prompt_templates: all('SELECT * FROM prompt_templates ORDER BY title'),
      prompt_versions: all(
        `SELECT pv.* FROM prompt_versions pv
         JOIN prompt_templates pt ON pt.id = pv.prompt_id
         ORDER BY pt.title, pv.version_number`
      ),
      artifact_versions: all(
        'SELECT * FROM artifact_versions ORDER BY artifact_id, owner_user_id, version_number'
      ),
      user_quotas: all('SELECT * FROM user_quotas ORDER BY owner_user_id'),
      usage_ledger: all('SELECT * FROM usage_ledger ORDER BY id'),
      studio_module_usage: all('SELECT * FROM studio_module_usage ORDER BY owner_user_id, module_id'),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RANDOM_ID = /^(fld|prj|prm|prmv|pchk|artv|usg)_[0-9a-f]{12}$/;

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    const match = RANDOM_ID.exec(value);
    if (match) return `<${match[1]}-id>`;
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-studio-ext-eq-'));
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

const OWNER = 'ana';
const OTHER = 'carla';

const SCENARIOS = [
  {
    name: 'pastas: create/list/update/delete + isolamento por owner',
    seed: {
      sql: [
        `INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at)
         VALUES ('fld_seed', 'ana', 'Semeada', '#111111', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO chat_sessions (id, user_id, title, folder_id, project_id, created_at, updated_at)
         VALUES ('sess-1', 'ana', 'Conversa', 'fld_seed', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ],
    },
    ops: [
      { op: 'listFolders', owner: OWNER },
      { op: 'listFolders', owner: OTHER },
      { op: 'createFolder', owner: OWNER, input: { name: '  Nova  ', color: '#abcdef' } },
      { op: 'createFolder', owner: OWNER, input: {} },
      { op: 'listFolders', owner: OWNER },
      { op: 'updateFolder', owner: OTHER, id: 'fld_seed', patch: { name: 'Hack' } },
      {
        op: 'updateFolder',
        owner: OWNER,
        id: 'fld_seed',
        patch: { name: '  Renomeada  ', color: '  #222222  ', position: 4.9 },
      },
      { op: 'updateFolder', owner: OWNER, id: 'fld_seed', patch: { name: '   ', position: -3 } },
      { op: 'deleteFolder', owner: OTHER, id: 'fld_seed' },
      { op: 'deleteFolder', owner: OWNER, id: 'fld_seed' },
      { op: 'deleteFolder', owner: OWNER, id: 'fld_seed' },
      { op: 'listFolders', owner: OWNER },
    ],
  },
  {
    name: 'projetos: create/list/get/update/delete + documentos',
    seed: {
      sql: [
        `INSERT INTO studio_projects (id, owner_user_id, name, description, system_instructions, default_model, default_agent_role, color, created_at, updated_at)
         VALUES ('prj_seed', 'ana', 'Semeado', '', '', '', '', '', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
        `INSERT INTO studio_project_documents (id, project_id, owner_user_id, title, source_type, content, size_bytes, created_at)
         VALUES ('pdoc_1', 'prj_seed', 'ana', 'Doc 1', 'markdown', 'conteúdo', 8, '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO studio_project_chunks (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at)
         VALUES ('pchk_1', 'pdoc_1', 'prj_seed', 'ana', 0, 'conteúdo', '[1,2]', 'local-hybrid-256', '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO chat_sessions (id, user_id, title, folder_id, project_id, created_at, updated_at)
         VALUES ('sess-p', 'ana', 'Conversa', NULL, 'prj_seed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ],
    },
    ops: [
      { op: 'listProjects', owner: OWNER },
      { op: 'listProjects', owner: OTHER },
      { op: 'getProject', owner: OWNER, id: 'prj_seed' },
      { op: 'getProject', owner: OWNER, id: 'prj_seed', include_documents: false },
      { op: 'getProject', owner: OTHER, id: 'prj_seed' },
      {
        op: 'createProject',
        owner: OWNER,
        input: {
          name: '  Projeto Novo  ',
          description: '  descrição  ',
          system_instructions: 'instruções',
          default_model: 'modelo',
          default_agent_role: '   ',
          color: '  #123456  ',
        },
      },
      { op: 'createProject', owner: OWNER, input: {} },
      { op: 'listProjects', owner: OWNER },
      {
        op: 'updateProject',
        owner: OWNER,
        id: 'prj_seed',
        patch: { name: '  Atualizado  ', description: 'd2', color: '' },
      },
      { op: 'updateProject', owner: OWNER, id: 'nao-existe', patch: { name: 'x' } },
      { op: 'deleteProject', owner: OTHER, id: 'prj_seed' },
      { op: 'deleteProjectDocument', owner: OWNER, project_id: 'prj_seed', doc_id: 'pdoc_1' },
      { op: 'deleteProjectDocument', owner: OWNER, project_id: 'prj_seed', doc_id: 'pdoc_1' },
      { op: 'deleteProject', owner: OWNER, id: 'prj_seed' },
      { op: 'deleteProject', owner: OWNER, id: 'prj_seed' },
      { op: 'listProjects', owner: OWNER },
    ],
  },
  {
    name: 'prompts: create/list/update/versionamento/use/delete',
    ops: [
      {
        op: 'createPrompt',
        owner: OWNER,
        input: {
          title: '  Prompt A  ',
          category: '  Categoria  ',
          description: '  desc  ',
          content: 'Olá {{nome}} e {{ nome }} {{outro}}',
          tags: [' a ', '', 'b', null, 1],
          change_note: ' nota ',
        },
      },
      { op: 'createPrompt', owner: OWNER, input: { title: '', content: '' } },
      { op: 'listPrompts', owner: OWNER },
      { op: 'createPrompt', owner: OTHER, input: { title: 'Da Carla', content: 'conteúdo' } },
      { op: 'listPrompts', owner: OTHER },
      {
        op: 'updatePrompt',
        owner: OWNER,
        id: 'prm_inexistente',
        patch: { title: 'x' },
      },
    ],
  },
  {
    name: 'prompts existentes: update com/sem mudança de conteúdo e uso',
    seed: {
      sql: [
        `INSERT INTO prompt_templates (id, owner_user_id, title, category, description, content, variables_json, tags_json, version, usage_count, created_at, updated_at)
         VALUES ('prm_seed', 'ana', 'Título', 'Geral', 'desc', 'Conteúdo {{x}}', '["x"]', '["t"]', 1, 2, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at)
         VALUES ('prmv_seed', 'prm_seed', 1, 'Conteúdo {{x}}', '["x"]', 'inicial', '2026-01-01T00:00:00.000Z')`,
      ],
    },
    ops: [
      { op: 'listPrompts', owner: OWNER },
      { op: 'updatePrompt', owner: OWNER, id: 'prm_seed', patch: { title: 'Novo título' } },
      {
        op: 'updatePrompt',
        owner: OWNER,
        id: 'prm_seed',
        patch: { content: 'Conteúdo {{y}}', change_note: ' mudou ' },
      },
      { op: 'incrementPromptUsage', owner: OWNER, id: 'prm_seed' },
      { op: 'incrementPromptUsage', owner: OWNER, id: 'nao-existe' },
      { op: 'incrementPromptUsage', owner: OTHER, id: 'prm_seed' },
      { op: 'listPromptVersions', owner: OWNER, prompt_id: 'prm_seed' },
      { op: 'listPromptVersions', owner: OTHER, prompt_id: 'prm_seed' },
      { op: 'deletePrompt', owner: OTHER, id: 'prm_seed' },
      { op: 'deletePrompt', owner: OWNER, id: 'prm_seed' },
      { op: 'listPromptVersions', owner: OWNER, prompt_id: 'prm_seed' },
    ],
  },
  {
    name: 'artefatos: save/list por owner e slices',
    ops: [
      {
        op: 'saveArtifactVersion',
        owner: OWNER,
        artifact_id: 'art_demo',
        input: { content: 'v1', title: 'Título', kind: 'code', language: 'ts', session_id: 's1' },
      },
      {
        op: 'saveArtifactVersion',
        owner: OWNER,
        artifact_id: 'art_demo',
        input: { content: 'v2', edit_note: 'nota' },
      },
      {
        op: 'saveArtifactVersion',
        owner: OTHER,
        artifact_id: 'art_demo',
        input: { content: 'outro dono' },
      },
      { op: 'listArtifactVersions', owner: OWNER, artifact_id: 'art_demo' },
      { op: 'listArtifactVersions', owner: OTHER, artifact_id: 'art_demo' },
      { op: 'listArtifactVersions', owner: OWNER, artifact_id: 'inexistente' },
    ],
  },
  {
    name: 'cotas/ledger: leituras, upsert sanitizado e avaliação',
    seed: {
      sql: [
        `INSERT INTO user_quotas (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at)
         VALUES ('ana', 10, 5.0, 1000, 'enforce', '2026-01-02T00:00:00.000Z')`,
        `INSERT INTO user_quotas (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at)
         VALUES ('carla', 4, 1.0, 512, 'warn_only', '2026-01-01T00:00:00.000Z')`,
        `INSERT INTO usage_ledger (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
         VALUES ('usg_1', 'ana', 'gemini', 'm', 10, 5, 15, 1.5, '2099-01-01T00:00:00.000Z')`,
        `INSERT INTO usage_ledger (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
         VALUES ('usg_2', 'ana', 'gemini', 'm', 10, 5, 15, 1.5, '2099-01-02T00:00:00.000Z')`,
      ],
    },
    ops: [
      { op: 'getUserQuota', owner: OWNER },
      { op: 'getUserQuota', owner: 'sem-cota' },
      { op: 'getUserQuotaUsageSnapshot', owner: OWNER },
      { op: 'checkUserQuota', owner: OWNER },
      { op: 'listAllUserQuotas' },
      {
        op: 'upsertUserQuota',
        owner: OWNER,
        patch: {
          daily_request_limit: '0',
          monthly_cost_limit_usd: 999_999,
          max_tokens_per_request: 1,
          enforcement_mode: 'warn_only',
        },
      },
      {
        op: 'upsertUserQuota',
        owner: OTHER,
        patch: { enforcement_mode: 'x', daily_request_limit: null },
      },
      { op: 'checkUserQuota', owner: OWNER },
      { op: 'listAllUserQuotas' },
    ],
  },
  {
    name: 'preferências: list/visit/favorite',
    seed: {
      sql: [
        `INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at)
         VALUES ('ana', 'm1', 2, 1, '2026-01-02T00:00:00.000Z')`,
      ],
    },
    ops: [
      { op: 'listStudioPreferences', owner: OWNER },
      { op: 'recordStudioModuleVisit', owner: OWNER, module_id: ' m1 ' },
      { op: 'recordStudioModuleVisit', owner: OWNER, module_id: 'novo' },
      { op: 'recordStudioModuleVisit', owner: OWNER, module_id: '   ' },
      { op: 'toggleStudioModuleFavorite', owner: OWNER, module_id: 'm1' },
      { op: 'toggleStudioModuleFavorite', owner: OWNER, module_id: 'm1', explicit_value: true },
      { op: 'toggleStudioModuleFavorite', owner: OWNER, module_id: 'm1', explicit_value: false },
      { op: 'toggleStudioModuleFavorite', owner: OWNER, module_id: 'novo' },
      { op: 'listStudioPreferences', owner: OWNER },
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
