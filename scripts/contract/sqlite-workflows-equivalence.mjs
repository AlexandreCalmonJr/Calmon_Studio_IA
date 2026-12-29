#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `workflows` (Fase 5, Lote F).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `app_state_snapshots`/tabela `workflows` com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das 4 rotas de CRUD de
 *     `workflowsRouter.ts` + `persistWorkflows` com o store real) e no Rust
 *     (example `workflows-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots`, `workflows` e `workflow_runs` (+ `quick_check` e
 *     `foreign_key_check`).
 *
 * ## `run` e `cancel`
 *
 * Os cenários de execução rodam o `executeSavedWorkflow` REAL do Node (nós
 * determinísticos: trigger/condition/memória, sem IA) e capturam o run, as
 * memórias criadas e o `finished_at`. O lado Rust recebe esse material numa
 * operação `persistRun`, que chama `WorkflowsRepository::persist_run` — o
 * MESMO código que a rota `POST /workflows/:id/run` usa para gravar
 * `saved_workflows` (com `last_run_at`/`last_run_status`), `workflow_runs`
 * (corte 60), o espelho `workflows` e `brain_memories` (corte 300). A execução
 * dos nós em si é coberta por `cargo test` e `contract:axum:workflows`.
 *
 * O cancelamento é exercitado de verdade no Node: o store é envolvido por um
 * proxy que chama `requestWorkflowCancellation` logo após a gravação da
 * memória do nó, então o run para no nó seguinte e persiste `status: error` /
 * `last_run_status: error` com o resumo "cancelado após N/M etapas". A tabela
 * legada `workflow_runs` não tem escritor no Node nem no Rust: os runs vivem
 * no namespace `workflow_runs` de `app_state_snapshots` (o dump confere os
 * dois).
 *
 * Normalização declarada: só o `updated_at` real de `app_state_snapshots`
 * (o store Node usa o relógio do processo) e ids gerados (`wf_<10 hex>` →
 * `<wf-id>` no cenário de geração). Relógio (`now`) e ids das operações são
 * injetados nos cenários e comparados exatos; nos cenários de execução, o run
 * e as memórias produzidos pelo Node são passados verbatim ao Rust, então
 * `started_at`/`finished_at`/`duration_ms` também batem exatamente.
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
  parseWorkflowPromptToGraph,
  validateCronSchedule,
} from '../../frontend-antigo/services/agents/multiOrchestrator.ts';

// O runner importa o `serverState`, que gera e imprime um token de bootstrap
// efêmero quando o ambiente não define um. Fixar o token mantém a saída do
// contrato determinística; o valor nunca é usado aqui.
process.env.calmon_BOOTSTRAP_TOKEN ??= 'contract-bootstrap-token';
const { serverState } = await import('../../server/state/serverState.ts');
const { executeSavedWorkflow, requestWorkflowCancellation } = await import(
  '../../server/workflows/workflowRunner.ts'
);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';
const T5 = '2026-01-05T00:00:00.000Z';
const T6 = '2026-01-06T00:00:00.000Z';
const T7 = '2026-01-07T00:00:00.000Z';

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
const log = (message) => console.log(`[sqlite-workflows] ${message}`);

/** Erro de rota espelhado (400 de validação / 404 de fluxo ausente). */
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
  log('cargo build --example workflows-equivalence --features test-writable');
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
      'workflows-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'workflows-equivalence.exe' : 'workflows-equivalence';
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
    const workflows = state.workflows ?? [];
    const runs = state.runs ?? [];
    store.saveStateNamespace('saved_workflows', workflows);
    store.saveStateNamespace('workflow_runs', runs);
    if (state.brainMemories) {
      store.saveStateNamespace('brain_memories', state.brainMemories);
    }
    if (workflows.length) {
      store.syncWorkspaceSnapshot({ agents: [], skills: [], workflows, knowledge: [] });
    }
    if (state.extraWorkflowsTable?.length) {
      const db = openDatabase(dbFile);
      try {
        const insert = db.prepare(
          `INSERT INTO workflows
             (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const row of state.extraWorkflowsTable) {
          insert.run(
            row.id,
            row.title,
            row.description ?? '',
            row.schedule_cron ?? null,
            row.schedule_enabled ? 1 : 0,
            JSON.stringify(row.nodes ?? []),
            JSON.stringify(row.edges ?? []),
            row.updated_at ?? T1
          );
        }
      } finally {
        db.close();
      }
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

// ---------------------------------------------------------------------------
// Espelho das 4 rotas de CRUD de server/routes/workflowsRouter.ts.
// ---------------------------------------------------------------------------

/** `String(value)` do JS para os tipos que chegam em JSON. */
function jsString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    return Array.isArray(value) ? value.map(jsString).join(',') : '[object Object]';
  }
  return String(value);
}

function bodyStringOr(body, key, fallback) {
  const value = body?.[key];
  return value ? jsString(value) : fallback;
}

/** `persistWorkflows` com o store real (agents/skills/knowledge ficam vazios). */
function persistWorkflows(session) {
  const { store, workflows, runs } = session;
  store.saveStateNamespace('saved_workflows', workflows);
  store.saveStateNamespace('workflow_runs', runs.slice(0, 60));
  store.syncWorkspaceSnapshot({ agents: [], skills: [], workflows, knowledge: [] });
}

/** `POST /workflows` (workflowsRouter.ts:234-258). */
function createWorkflow(session, op) {
  const body = op.body ?? {};
  const title = jsString(body.title || 'Novo Fluxo').trim();
  const cron = jsString(body.schedule_cron || '0 8 * * *').trim();
  if (body.schedule_enabled && !validateCronSchedule(cron)) {
    throw new RouteError(400, 'Expressão Cron inválida. Use 5 campos (ex.: 0 8 * * *).');
  }
  const created = {
    id: op.id,
    title,
    description: jsString(body.description || ''),
    schedule_cron: cron,
    schedule_label: jsString(body.schedule_label || `Cron ${cron}`),
    schedule_enabled: Boolean(body.schedule_enabled),
    nodes: Array.isArray(body.nodes) ? body.nodes : [],
    connections: Array.isArray(body.connections) ? body.connections : [],
    last_run_at: null,
    last_run_status: 'idle',
    created_at: op.now,
    updated_at: op.now,
  };
  session.workflows.unshift(created);
  persistWorkflows(session);
  return created;
}

/** `POST /workflows/generate` (workflowsRouter.ts:214-232). */
function generateWorkflow(session, op) {
  const body = op.body ?? {};
  const prompt = jsString(body.prompt || '').trim();
  if (!prompt) {
    throw new RouteError(400, 'Descreva em português o fluxo que o Flow Architect deve montar.');
  }
  const created = {
    id: op.id,
    ...parseWorkflowPromptToGraph(prompt),
    last_run_at: null,
    last_run_status: 'idle',
    created_at: op.now,
    updated_at: op.now,
  };
  session.workflows.unshift(created);
  persistWorkflows(session);
  return created;
}

/** `PUT /workflows/:id` (workflowsRouter.ts:260-282). */
function updateWorkflow(session, op) {
  const body = op.body ?? {};
  const wf = session.workflows.find((entry) => entry.id === op.id);
  if (!wf) throw new RouteError(404, 'Fluxo não encontrado.');
  if (typeof body.schedule_cron === 'string') {
    if (body.schedule_enabled && !validateCronSchedule(body.schedule_cron)) {
      throw new RouteError(400, 'Expressão Cron inválida (ex.: 0 8 * * *).');
    }
    wf.schedule_cron = body.schedule_cron.trim();
  }
  if (typeof body.title === 'string') wf.title = body.title.trim() || wf.title;
  if (typeof body.description === 'string') wf.description = body.description;
  if (typeof body.schedule_label === 'string') wf.schedule_label = body.schedule_label;
  if (typeof body.schedule_enabled === 'boolean') wf.schedule_enabled = body.schedule_enabled;
  if (Array.isArray(body.nodes)) wf.nodes = body.nodes;
  if (Array.isArray(body.connections)) wf.connections = body.connections;
  wf.updated_at = op.now;
  persistWorkflows(session);
  return wf;
}

/** `DELETE /workflows/:id` (workflowsRouter.ts:284-288). */
function deleteWorkflow(session, op) {
  session.workflows = session.workflows.filter((entry) => entry.id !== op.id);
  persistWorkflows(session);
  return { deleted: true };
}

/**
 * Store que pede o cancelamento do fluxo assim que o run grava uma memória do
 * Segundo Cérebro (o nó de memória do runner). O `requestWorkflowCancellation`
 * real marca a execução ativa, então o nó seguinte é recusado como no uso real
 * de `POST /workflows/:id/cancel`.
 */
function cancelRequestingStore(store, workflowId) {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property === 'saveStateNamespace') {
        return (namespace, payload) => {
          const result = value.call(target, namespace, payload);
          if (namespace === 'brain_memories') requestWorkflowCancellation(workflowId);
          return result;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * `POST /workflows/:id/run`: executa o `executeSavedWorkflow` REAL do Node
 * (sem nós `agent`, que chamariam IA) sobre o store do cenário.
 *
 * `serverState` é a fonte que o runner muta; o cenário injeta os arrays do
 * banco e o `finally` limpa para o próximo cenário. Devolve o run e as
 * memórias criadas (material que o lado Rust vai persistir).
 */
async function runWorkflow(session, op) {
  const workflow = session.workflows.find((entry) => entry.id === op.id);
  if (!workflow) throw new RouteError(404, 'Fluxo não encontrado para execução.');
  const previous = {
    savedWorkflows: serverState.savedWorkflows,
    workflowRuns: serverState.workflowRuns,
    brainMemories: serverState.brainMemories,
  };
  serverState.savedWorkflows = session.workflows;
  serverState.workflowRuns = session.runs;
  serverState.brainMemories = session.brainMemories;
  const before = new Set(session.brainMemories.map((memory) => memory?.id));
  const store = op.cancel ? cancelRequestingStore(session.store, op.id) : session.store;
  try {
    const run = await executeSavedWorkflow(workflow, {
      store,
      user: op.user ?? { username: 'admin' },
    });
    const created_memories = session.brainMemories.filter(
      (memory) => !before.has(memory?.id)
    );
    return { run: plain(run), created_memories: plain(created_memories) };
  } finally {
    serverState.savedWorkflows = previous.savedWorkflows;
    serverState.workflowRuns = previous.workflowRuns;
    serverState.brainMemories = previous.brainMemories;
  }
}

async function runNodeOp(session, op) {
  switch (op.op) {
    case 'createWorkflow':
      return createWorkflow(session, op);
    case 'generateWorkflow':
      return generateWorkflow(session, op);
    case 'updateWorkflow':
      return updateWorkflow(session, op);
    case 'deleteWorkflow':
      return deleteWorkflow(session, op);
    case 'runWorkflow':
      return runWorkflow(session, op);
    case 'listWorkflows':
      return session.workflows;
    case 'listRuns':
      // A memória do Node guarda mais de 60 execuções; o Rust só vê o
      // snapshot persistido. A observação é o snapshot (o dump cobre o resto).
      return session.store.loadStateNamespace('workflow_runs') ?? [];
    case 'quickCheck':
      return Object.values(session.db.prepare('PRAGMA quick_check(1)').get())[0];
    case 'foreignKeyCheck':
      return session.db.prepare('PRAGMA foreign_key_check').all().length;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

async function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(await fn()) };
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

async function runNodeOps(session, ops) {
  const results = [];
  for (const op of ops) results.push(await nodeResult(op, () => runNodeOp(session, op)));
  return results;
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
    return {
      snapshots: all(
        'SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace'
      ),
      workflows: all(
        `SELECT id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at
           FROM workflows ORDER BY id`
      ),
      runs: all(
        `SELECT id, workflow_id, status, output_summary, started_at, finished_at
           FROM workflow_runs ORDER BY id`
      ),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_WF_ID = /\bwf_[0-9a-f]{10}\b/g;

function normalizeString(value) {
  return value.replace(GENERATED_WF_ID, '<wf-id>');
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

async function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-workflows-eq-'));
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
        workflows: store.loadStateNamespace('saved_workflows') ?? [],
        runs: store.loadStateNamespace('workflow_runs') ?? [],
        brainMemories: store.loadStateNamespace('brain_memories') ?? [],
      };
      nodeResults = await runNodeOps(session, scenario.ops);
    } finally {
      db.close();
      store.close();
    }

    const nodeDump = dumpTables(nodeFile);
    // Cenários de execução: o run real do Node vira a operação `persistRun`
    // do Rust (o runtime dos nós vive no `calmon-api`).
    const rustOps = scenario.rustOps
      ? scenario.rustOps({ nodeResults, nodeDump })
      : scenario.ops;
    const rustResults = runRust(binary, rustFile, rustOps, dir);

    if (scenario.compareResults !== false) {
      assert.deepEqual(
        normalize(comparableResults(rustResults)),
        normalize(comparableResults(nodeResults)),
        `${scenario.name}: resultados divergentes`
      );
    }
    const rustDump = dumpTables(rustFile);
    assert.deepEqual(
      normalizeDump(rustDump),
      normalizeDump(nodeDump),
      `${scenario.name}: dump divergente`
    );
    scenario.check?.({
      nodeResults,
      rustResults,
      nodeDump,
      rustDump,
    });

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-workflows] FAIL ${scenario.name}: ${error?.message || error}`);
    if (process.env.CALMON_WORKFLOWS_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- cenários

const seedWorkflows = [
  {
    id: 'wf_seed_1',
    title: 'Fluxo Semeado',
    description: '',
    schedule_cron: '0 8 * * *',
    schedule_enabled: false,
    nodes: [{ id: 'node-trigger', type: 'trigger' }],
    connections: [],
    last_run_at: null,
    last_run_status: 'idle',
    created_at: T1,
    updated_at: T1,
  },
  {
    id: 'wf_seed_2',
    title: 'Outro Fluxo',
    description: 'descrição',
    schedule_cron: null,
    schedule_enabled: true,
    nodes: [{ id: 'n1' }],
    connections: [{ id: 'c1' }],
    last_run_at: T2,
    last_run_status: 'success',
    created_at: T2,
    updated_at: T2,
  },
];

const seedRuns = Array.from({ length: 70 }, (_, index) => ({
  id: `run_seed_${String(index).padStart(2, '0')}`,
  workflow_id: 'wf_seed_1',
  workflow_title: 'Fluxo Semeado',
  status: 'success',
  steps: [],
  summary: `execução ${index}`,
  started_at: T1,
  finished_at: T1,
}));

const baseState = { workflows: seedWorkflows, runs: seedRuns };

/**
 * Fluxos dos cenários de execução: só nós determinísticos (trigger,
 * condition e memória) - nenhum nó `agent`, que chamaria IA.
 */
const runWorkflows = [
  {
    id: 'wf_run_ok',
    title: 'Fluxo de Execução',
    description: 'descrição do fluxo',
    schedule_cron: '0 8 * * *',
    schedule_enabled: false,
    nodes: [
      { id: 'n1', type: 'trigger', title: 'Gatilho' },
      {
        id: 'n2',
        type: 'condition',
        title: 'Checagem',
        config: { operator: 'contains', value: 'manual' },
      },
      { id: 'n3', type: 'memory', title: 'Entrega' },
    ],
    connections: [],
    last_run_at: null,
    last_run_status: 'idle',
    created_at: T1,
    updated_at: T1,
  },
  {
    id: 'wf_run_cancel',
    title: 'Fluxo Cancelável',
    description: '',
    schedule_cron: '0 8 * * 1',
    schedule_label: 'Semanalmente às 08:00',
    schedule_enabled: true,
    nodes: [
      { id: 'c1', type: 'trigger', title: 'Gatilho' },
      { id: 'c2', type: 'memory', title: 'Memória' },
      { id: 'c3', type: 'memory', title: 'Depois do cancelamento' },
    ],
    connections: [],
    last_run_at: T2,
    last_run_status: 'success',
    created_at: T2,
    updated_at: T2,
  },
  {
    id: 'wf_run_stop',
    title: 'Fluxo Interrompido',
    description: '',
    schedule_cron: null,
    schedule_enabled: false,
    nodes: [
      { id: 's1', type: 'trigger', title: 'Gatilho' },
      {
        id: 's2',
        type: 'condition',
        title: 'Checagem',
        config: { operator: 'contains', value: 'inexistente' },
      },
      { id: 's3', type: 'memory', title: 'Nunca roda' },
    ],
    connections: [],
    last_run_at: null,
    last_run_status: 'idle',
    created_at: T3,
    updated_at: T3,
  },
];

/** Snapshot de um namespace no dump. */
function snapshotOf(dump, namespace) {
  const row = dump.snapshots.find((entry) => entry.namespace === namespace);
  return row ? JSON.parse(row.payload_json) : null;
}

const scenarios = [
  {
    name: 'vazio: leituras e integridade',
    state: {},
    ops: [
      { op: 'listWorkflows' },
      { op: 'listRuns' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'create: defaults, coerções e cron inválido',
    state: {},
    ops: [
      { op: 'createWorkflow', id: 'wf_test_1', body: {}, now: T1 },
      {
        op: 'createWorkflow',
        id: 'wf_test_2',
        body: {
          title: '   ',
          description: 0,
          schedule_cron: '  5 4 * * * ',
          schedule_label: '',
          schedule_enabled: 'sim',
          nodes: 'x',
          connections: { a: 1 },
        },
        now: T2,
      },
      {
        op: 'createWorkflow',
        id: 'wf_test_3',
        body: { schedule_enabled: true, schedule_cron: 'invalido' },
        now: T3,
      },
      {
        op: 'createWorkflow',
        id: 'wf_test_4',
        body: { title: 0, schedule_cron: 0, schedule_enabled: false },
        now: T4,
      },
      { op: 'listWorkflows' },
    ],
    check({ nodeResults, nodeDump }) {
      assert.equal(nodeResults[0].result.title, 'Novo Fluxo');
      assert.equal(nodeResults[0].result.schedule_label, 'Cron 0 8 * * *');
      assert.equal(nodeResults[1].result.title, '');
      assert.equal(nodeResults[1].result.schedule_cron, '5 4 * * *');
      assert.equal(nodeResults[1].result.schedule_enabled, true);
      assert.equal(nodeResults[1].result.schedule_label, 'Cron 5 4 * * *');
      assert.deepEqual(nodeResults[1].result.nodes, []);
      assert.deepEqual(nodeResults[1].result.connections, []);
      assert.equal(nodeResults[2].ok, false);
      assert.equal(nodeResults[3].result.title, 'Novo Fluxo');
      assert.equal(nodeDump.snapshots.find((row) => row.namespace === 'saved_workflows').payload_json.includes('wf_test_3'), false);
    },
  },
  {
    name: 'generate: parser determinístico do prompt',
    state: {},
    ops: [
      { op: 'generateWorkflow', id: 'wf_test_10', body: { prompt: '   ' }, now: T1 },
      {
        op: 'generateWorkflow',
        id: 'wf_test_11',
        body: { prompt: 'Todo dia às 8h quero que a Clara prepare expressões de inglês' },
        now: T2,
      },
      {
        op: 'generateWorkflow',
        id: 'wf_test_12',
        body: {
          prompt:
            'Toda segunda às 9h chama o Atlas para pesquisar tendências de IA e o Dante para montar slides PowerPoint',
        },
        now: T3,
      },
      {
        op: 'generateWorkflow',
        id: 'wf_test_13',
        body: { prompt: 'toda sexta às 18h a Kira verifica links e golpes' },
        now: T4,
      },
      {
        op: 'generateWorkflow',
        id: 'wf_test_14',
        body: { prompt: 'Todo domingo às 19h a Iris consolida meus gastos e o orçamento' },
        now: T5,
      },
      {
        op: 'generateWorkflow',
        id: 'wf_test_15',
        body: { prompt: 'at 7:30 faça um resumo executivo em PDF' },
        now: T6,
      },
      {
        op: 'generateWorkflow',
        id: 'wf_test_16',
        body: { prompt: '🚀 Ação rápida com acentuação ção' },
        now: T7,
      },
      { op: 'listWorkflows' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].ok, false);
      assert.equal(nodeResults[1].result.schedule_cron, '0 8 * * *');
      assert.equal(nodeResults[1].result.nodes[1].agentRole, 'english_tutor');
      assert.equal(nodeResults[2].result.schedule_cron, '0 9 * * 1');
      assert.equal(nodeResults[2].result.schedule_label, 'Semanalmente às 09:00');
      assert.equal(nodeResults[2].result.nodes[2].agentRole, 'presentation_creator');
      assert.equal(nodeResults[2].result.nodes[3].title, 'Exportar .PPTX & Cérebro');
      assert.equal(nodeResults[3].result.schedule_cron, '0 18 * * 5');
      assert.equal(nodeResults[4].result.schedule_cron, '0 19 * * 0');
      assert.equal(nodeResults[5].result.schedule_cron, '0 8 * * *');
      assert.equal(nodeResults[5].result.schedule_enabled, false);
      assert.equal(nodeResults[5].result.nodes[2].title, 'Exportar .PDF & Cérebro');
    },
  },
  {
    name: 'update: campos tipados, cron e 404',
    state: baseState,
    ops: [
      {
        op: 'updateWorkflow',
        id: 'wf_seed_1',
        body: { title: '  Novo Título  ', description: 'd', schedule_cron: '*/10 * * * *' },
        now: T3,
      },
      {
        op: 'updateWorkflow',
        id: 'wf_seed_1',
        body: { schedule_cron: 'nope', schedule_enabled: true },
        now: T4,
      },
      {
        op: 'updateWorkflow',
        id: 'wf_seed_1',
        body: {
          title: '   ',
          nodes: [{ id: 'n' }],
          connections: [],
          schedule_enabled: 'nao',
          schedule_label: 5,
        },
        now: T5,
      },
      { op: 'updateWorkflow', id: 'wf_seed_2', body: {}, now: T6 },
      { op: 'updateWorkflow', id: 'wf_inexistente', body: { title: 'x' }, now: T7 },
      { op: 'listWorkflows' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[0].result.title, 'Novo Título');
      assert.equal(nodeResults[1].ok, false);
      assert.equal(nodeResults[1].error.kind, 'validation');
      assert.equal(nodeResults[2].result.title, 'Novo Título');
      assert.equal(nodeResults[2].result.schedule_cron, '*/10 * * * *');
      // O PUT não recalcula o label: o fluxo semeado não tinha o campo.
      assert.equal('schedule_label' in nodeResults[2].result, false);
      // `schedule_enabled: 'nao'` não é boolean → ignorado (segue false).
      assert.equal(nodeResults[2].result.schedule_enabled, false);
      assert.deepEqual(nodeResults[2].result.nodes, [{ id: 'n' }]);
      assert.equal(nodeResults[3].result.updated_at, T6);
      assert.equal(nodeResults[4].error.kind, 'not_found');
    },
  },
  {
    name: 'delete: existente, repetido e inexistente',
    state: baseState,
    ops: [
      { op: 'deleteWorkflow', id: 'wf_seed_1', now: T3 },
      { op: 'deleteWorkflow', id: 'wf_seed_1', now: T4 },
      { op: 'deleteWorkflow', id: 'wf_inexistente', now: T5 },
      { op: 'listWorkflows' },
    ],
    check({ nodeResults }) {
      assert.deepEqual(nodeResults[0].result, { deleted: true });
      assert.deepEqual(nodeResults[1].result, { deleted: true });
      assert.equal(nodeResults[3].result.length, 1);
      assert.equal(nodeResults[3].result[0].id, 'wf_seed_2');
    },
  },
  {
    name: 'runs cortadas em 60 no snapshot',
    state: baseState,
    ops: [
      { op: 'createWorkflow', id: 'wf_test_20', body: {}, now: T3 },
      { op: 'listRuns' },
    ],
    check({ nodeResults }) {
      assert.equal(nodeResults[1].result.length, 60);
    },
  },
  {
    name: 'espelho workflows é upsert-only (linha órfã permanece)',
    state: {
      workflows: seedWorkflows,
      runs: [],
      extraWorkflowsTable: [
        {
          id: 'wf_removido',
          title: 'Já removido do snapshot',
          nodes: [],
          updated_at: T1,
        },
      ],
    },
    ops: [
      { op: 'deleteWorkflow', id: 'wf_seed_1', now: T3 },
      { op: 'createWorkflow', id: 'wf_test_30', body: { title: 'Novo' }, now: T4 },
      { op: 'listWorkflows' },
    ],
    check({ nodeDump }) {
      assert.ok(nodeDump.workflows.some((row) => row.id === 'wf_removido'));
      assert.ok(nodeDump.workflows.some((row) => row.id === 'wf_seed_1'));
    },
  },
  {
    name: 'acentos, emoji e conteúdo longo no create/update',
    state: {},
    ops: [
      {
        op: 'createWorkflow',
        id: 'wf_test_40',
        body: {
          title: 'Ação 🚀 com acentuação ção e ' + 'x'.repeat(200),
          description: 'instrução longa ção 🚀 '.repeat(5_000),
          nodes: [{ id: 'nó-1', label: 'Ação', config: { prompt: 'çãõ 🚀' } }],
          connections: [{ id: 'c1', fromNodeId: 'nó-1', toNodeId: 'nó-2' }],
          schedule_enabled: true,
          schedule_cron: '0 6 * * 1-5',
        },
        now: T3,
      },
      {
        op: 'updateWorkflow',
        id: 'wf_test_40',
        body: { description: 'nova descrição 🚀', connections: [] },
        now: T4,
      },
      { op: 'listWorkflows' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'run: executa nós, grava o run e atualiza last_run do fluxo',
    state: {
      workflows: runWorkflows,
      runs: seedRuns,
      brainMemories: [{ id: 'mem_antiga', title: 'Memória antiga', content: 'x' }],
    },
    ops: [
      {
        op: 'runWorkflow',
        id: 'wf_run_ok',
        user: { username: 'ana', display_name: 'Ana' },
      },
    ],
    compareResults: false,
    rustOps({ nodeResults }) {
      const { run, created_memories } = nodeResults[0].result;
      return [
        {
          op: 'persistRun',
          id: 'wf_run_ok',
          run,
          memories: created_memories,
          now: run.finished_at,
        },
      ];
    },
    check({ nodeResults, nodeDump, rustDump }) {
      const { run, created_memories } = nodeResults[0].result;
      assert.equal(run.status, 'success');
      assert.equal(run.steps.length, 3);
      assert.equal(
        run.steps[0].output,
        'Execução iniciada manualmente pelo painel Flow Architect.'
      );
      assert.equal(run.steps[1].output, 'Condição atendida (contains "manual").');
      assert.match(run.summary, /3\/3 etapas concluídas/);
      assert.equal(created_memories.length, 1);
      for (const dump of [nodeDump, rustDump]) {
        const saved = snapshotOf(dump, 'saved_workflows');
        const workflow = saved.find((entry) => entry.id === 'wf_run_ok');
        // O espelho de last_run_* vive no registro do fluxo no snapshot (a
        // tabela `workflows` não tem essas colunas no schema do Node).
        assert.equal(workflow.last_run_at, run.finished_at);
        assert.equal(workflow.last_run_status, 'success');
        assert.equal(workflow.updated_at, run.finished_at);
        // A linha da execução está no namespace `workflow_runs`, cortado em 60.
        const runs = snapshotOf(dump, 'workflow_runs');
        assert.equal(runs.length, 60);
        assert.equal(runs[0].id, run.id);
        assert.equal(runs[0].status, 'success');
        assert.deepEqual(runs[0].steps, run.steps);
        // A tabela legada `workflow_runs` continua sem escritor nos dois lados.
        assert.equal(dump.runs.length, 0);
        // Memória nova na frente, antiga preservada no fim.
        const brain = snapshotOf(dump, 'brain_memories');
        assert.equal(brain[0].id, created_memories[0].id);
        assert.equal(brain.at(-1).id, 'mem_antiga');
        // Espelho `workflows` com o updated_at do run.
        assert.equal(dump.workflows.find((row) => row.id === 'wf_run_ok').updated_at, run.finished_at);
      }
    },
  },
  {
    name: 'cancel: run cancelado entre nós persiste status error',
    state: { workflows: runWorkflows, runs: [], brainMemories: [] },
    ops: [{ op: 'runWorkflow', id: 'wf_run_cancel', cancel: true }],
    compareResults: false,
    rustOps({ nodeResults }) {
      const { run, created_memories } = nodeResults[0].result;
      return [
        {
          op: 'persistRun',
          id: 'wf_run_cancel',
          run,
          memories: created_memories,
          now: run.finished_at,
        },
      ];
    },
    check({ nodeResults, nodeDump, rustDump }) {
      const { run, created_memories } = nodeResults[0].result;
      assert.equal(run.status, 'error');
      // trigger + a primeira memória; o nó seguinte é recusado pelo cancelamento.
      assert.equal(run.steps.length, 2);
      assert.equal(run.summary, 'Fluxo "Fluxo Cancelável" cancelado após 2/3 etapas.');
      assert.equal(created_memories.length, 1);
      for (const dump of [nodeDump, rustDump]) {
        const workflow = snapshotOf(dump, 'saved_workflows').find(
          (entry) => entry.id === 'wf_run_cancel'
        );
        assert.equal(workflow.last_run_at, run.finished_at);
        assert.equal(workflow.last_run_status, 'error');
        const runs = snapshotOf(dump, 'workflow_runs');
        assert.equal(runs.length, 1);
        assert.equal(runs[0].status, 'error');
        assert.equal(runs[0].summary, run.summary);
      }
    },
  },
  {
    name: 'run: condição não atendida interrompe e não grava memória',
    state: { workflows: runWorkflows, runs: [], brainMemories: [] },
    ops: [{ op: 'runWorkflow', id: 'wf_run_stop' }],
    compareResults: false,
    rustOps({ nodeResults }) {
      const { run } = nodeResults[0].result;
      return [
        {
          op: 'persistRun',
          id: 'wf_run_stop',
          run,
          memories: [],
          now: run.finished_at,
        },
      ];
    },
    check({ nodeResults, nodeDump, rustDump }) {
      const { run } = nodeResults[0].result;
      assert.equal(run.status, 'success');
      assert.equal(run.steps.length, 2);
      assert.equal(
        run.summary,
        'Fluxo "Fluxo Interrompido" interrompido pela condição em "Checagem" (2/3 etapas).'
      );
      for (const dump of [nodeDump, rustDump]) {
        const workflow = snapshotOf(dump, 'saved_workflows').find(
          (entry) => entry.id === 'wf_run_stop'
        );
        // O status do run vem do runner, não da condição: sucesso com parada.
        assert.equal(workflow.last_run_status, 'success');
        // Nenhuma memória nova (o namespace semeado vazio continua vazio).
        assert.deepEqual(snapshotOf(dump, 'brain_memories') ?? [], []);
        assert.equal(snapshotOf(dump, 'workflow_runs').length, 1);
      }
    },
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
  console.error(`[sqlite-workflows] FAIL: ${error?.message || error}`);
  process.exit(1);
});
