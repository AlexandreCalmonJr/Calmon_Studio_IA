#!/usr/bin/env node
/**
 * Benchmark Node × Rust do domínio piloto `skills` (Fase 5, porta G4).
 *
 * Workload idêntico dos dois lados, sobre CÓPIAS separadas do mesmo banco
 * semeado: mistura de leituras e escritas do domínio (list, get, upsert, link,
 * toggle, assign transacional e sync transacional), N iterações (padrão 500)
 * + warmup. O Node roda store/repos + lógica do `skillsRouter`; o Rust roda o
 * `SkillsRepository` (example `skills-bench`, feature `test-writable`, build
 * release).
 *
 * Metodologia:
 *  - as operações são geradas UMA vez (determinísticas) e gravadas em
 *    `ops.json`; Node e Rust recebem exatamente o mesmo arquivo;
 *  - cada execução copia o banco semeado para `<run>/node.db` e
 *    `<run>/rust.db` (o Rust nunca toca o banco do Node);
 *  - as amostras por operação excluem abertura do pool/processo: o custo de
 *    abertura é medido à parte e relatado (`openMs`);
 *  - 3 execuções independentes por lado (configurável), ordem alternada entre
 *    Node e Rust para reduzir viés de cache/térmico;
 *  - baseline da G4 = p95 geral do Node no MESMO workload (mediana das
 *    execuções); o critério é Rust p95 ≤ baseline + 10%. O p95 oficial de
 *    0,849 ms (`sqlite-read-bench`) é outro workload (leitura de outros
 *    domínios) e entra só como contexto.
 *
 * Uso:
 *   node scripts/bench/skills-node-vs-rust.mjs
 *   node scripts/bench/skills-node-vs-rust.mjs --iterations 300 --runs 3
 *   node scripts/bench/skills-node-vs-rust.mjs --skip-build
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { SQLITE_SCHEMA_DDL } from '../../server/brain/models.ts';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';
import { median, percentile, round, summarizeLatency } from './lib/metrics.mjs';
import { collectGitInfo, collectSystemMetadata, removeDirWithRetry } from './lib/platform.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const OFFICIAL_READ_BASELINE_P95_MS = 0.849; // bench-results/sqlite-baseline-2026-12-15.txt

const T1 = '2026-12-15T10:00:00.000Z';
const T2 = '2026-12-15T11:00:00.000Z';
const T3 = '2026-12-15T12:00:00.000Z';

const SKILL_COUNT = 10;
const AGENT_COUNT = 5;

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

const UPSERT_SKILL_SQL = `INSERT INTO skills
  (id, name, origin, domain, description, instructions, is_approved, updated_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
  name = excluded.name, origin = excluded.origin, domain = excluded.domain,
  description = excluded.description, instructions = excluded.instructions,
  is_approved = excluded.is_approved, updated_at = excluded.updated_at`;
const INSERT_LINK_SQL =
  'INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?, ?, ?)';
const LIST_SKILLS_SQL =
  'SELECT id, name, description, domain, instructions FROM skills ORDER BY updated_at DESC LIMIT 500';
const GET_SKILL_SQL = `SELECT id, name, origin, domain, description, instructions, is_approved, updated_at,
  slug, version, when_to_use, keywords_json, body_markdown, content_hash, blueprint_version
  FROM skills WHERE id = ?`;
const LIST_LINKS_SQL = 'SELECT agent_role, skill_id FROM agent_skills LIMIT ?';

function log(message) {
  console.log(`[skills-bench] ${message}`);
}

// ------------------------------------------------------------------ argumentos

function parseArgs(argv) {
  const options = { iterations: 500, warmupIterations: 50, runs: 3, outDir: 'bench-results', skipBuild: false };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split('=');
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--iterations':
        options.iterations = Number(value());
        break;
      case '--warmup':
        options.warmupIterations = Number(value());
        break;
      case '--runs':
        options.runs = Number(value());
        break;
      case '--out':
        options.outDir = value();
        break;
      case '--skip-build':
        options.skipBuild = true;
        break;
      default:
        throw new Error(`flag desconhecida: ${flag}`);
    }
  }
  if (!Number.isInteger(options.iterations) || options.iterations < 1) {
    throw new Error('--iterations precisa ser um inteiro positivo.');
  }
  if (!Number.isInteger(options.warmupIterations) || options.warmupIterations < 0) {
    throw new Error('--warmup precisa ser um inteiro ≥ 0.');
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) {
    throw new Error('--runs precisa ser um inteiro positivo.');
  }
  return options;
}

// ------------------------------------------------------------ banco e estado

function openStore(dbFile) {
  return createLocalSqliteBrainStore({
    dataDir: path.dirname(dbFile),
    dbFilename: path.basename(dbFile),
    brainName: 'Benchmark Skills Node × Rust',
    assistantName: 'calmon',
  });
}

function createSchemaDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(PRAGMAS);
    db.exec(SQLITE_SCHEMA_DDL);
  } finally {
    db.close();
  }
}

function seedState() {
  const skills = Array.from({ length: SKILL_COUNT }, (_, index) => ({
    id: `skill_${index}`,
    name: `Skill ${index}`,
    version: '1.0.0',
    origin: 'system',
    license: 'MIT',
    description: `Descrição da skill ${index} com acentuação.`,
    domain: 'geral',
    allowed_tools: ['read_file'],
    required_permissions: ['skills:read'],
    assigned_agents: index % 2 === 0 ? [`agent_${index % AGENT_COUNT}`] : [],
    content_hash: `sha256:${String(index).padStart(12, '0')}`,
    is_approved: index % 3 !== 0,
    is_revoked: false,
    instructions: `Instruções da skill ${index}. `.repeat(8),
    created_at: T1,
    updated_at: T1,
  }));
  const agents = Array.from({ length: AGENT_COUNT }, (_, index) => ({
    role: `agent_${index}`,
    name: `Agente ${index}`,
    handle: `@agent_${index}`,
    description: `Agente ${index} do benchmark.`,
    system_prompt: `Você é o agente ${index}.`,
    preferred_model: 'gemini-2.5-flash',
    autonomy_level: 'confirm',
    is_custom: false,
    installed_skills: [],
    version: 1,
    updated_at: T1,
  }));
  return { skills, agents };
}

function seedDatabase(dbFile, state) {
  const store = openStore(dbFile);
  try {
    store.saveStateNamespace('skills_list', state.skills);
    store.syncWorkspaceSnapshot({
      agents: state.agents,
      skills: state.skills,
      workflows: [],
      knowledge: [],
    });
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
  fs.copyFileSync(from, to);
}

function finalCounts(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const count = (table) => db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total;
    return { skills: count('skills'), agents: count('agents'), links: count('agent_skills') };
  } finally {
    db.close();
  }
}

// --------------------------------------------------------------- workload

/**
 * Sequência determinística de operações. A mesma função gera warmup e medição:
 * `i` negativo = warmup, `i` ≥ 0 = medido. Os alvos usam módulo não negativo.
 */
function buildOps(iterations, warmupIterations) {
  const ops = [];
  let warmupOpCount = 0;
  const mod = (value, size) => ((value % size) + size) % size;
  for (let i = -warmupIterations; i < iterations; i += 1) {
    const before = ops.length;
    const skillId = `skill_${mod(i, SKILL_COUNT)}`;
    ops.push({ op: 'listSkills' });
    ops.push({ op: 'getSkill', id: skillId });
    ops.push({ op: 'listSkillLinks', limit: 2000 });
    ops.push({
      op: 'upsertSkill',
      skill: {
        id: skillId,
        name: `Skill ${mod(i, SKILL_COUNT)} v${i + warmupIterations}`,
        origin: 'system',
        domain: 'geral',
        description: `descrição ${i + warmupIterations} `.repeat(6),
        instructions: `instruções ${i + warmupIterations} `.repeat(20),
        is_approved: true,
        updated_at: T2,
      },
    });
    ops.push({
      op: 'linkSkillToAgent',
      agent_role: `agent_${mod(i, AGENT_COUNT)}`,
      skill_id: `skill_${mod(i * 3, SKILL_COUNT)}`,
      linked_at: T2,
    });
    ops.push({ op: 'toggleApproval', id: `skill_${mod(i * 7, SKILL_COUNT)}`, now: T3 });
    ops.push({
      op: 'assignAgents',
      id: `skill_${mod(i * 3, SKILL_COUNT)}`,
      roles: ['agent_0', 'agent_1', 'agent_1', 'agent_2'],
      now: T3,
    });
    if (mod(i, 5) === 0) {
      ops.push({
        op: 'syncSkillsTx',
        snapshot: {
          agents: [
            { role: 'agent_0', name: 'Agente 0', handle: '@agent_0', system_prompt: 's0', installed_skills: [] },
            { role: 'agent_1', name: 'Agente 1', handle: '@agent_1', system_prompt: 's1', installed_skills: [] },
          ],
          skills: [0, 1, 2].map((offset) => {
            const index = mod(i + offset, SKILL_COUNT);
            return {
              id: `skill_${index}`,
              name: `Skill ${index}`,
              origin: 'system',
              domain: 'geral',
              description: '',
              instructions: '',
              is_approved: true,
              assigned_agents: [`agent_${mod(index, AGENT_COUNT)}`],
              updated_at: T2,
            };
          }),
        },
        now: T3,
      });
    }
    if (i < 0) warmupOpCount += ops.length - before;
  }
  return { ops, warmupOpCount };
}

// ------------------------------------------------------------------ Node

function persistState(session) {
  session.store.saveStateNamespace('skills_list', session.state.skills);
  session.store.syncWorkspaceSnapshot({
    agents: session.state.agents,
    skills: session.state.skills,
    workflows: [],
    knowledge: [],
  });
}

function runNodeOp(session, op) {
  const { store, state, stmts } = session;
  switch (op.op) {
    case 'listSkills':
      return stmts.listSkills.all();
    case 'getSkill':
      return stmts.getSkill.get(op.id);
    case 'listSkillLinks':
      return stmts.listLinks.all(op.limit ?? 2000);
    case 'upsertSkill':
      return stmts.upsertSkill.run(
        op.skill.id,
        op.skill.name,
        op.skill.origin,
        op.skill.domain,
        op.skill.description,
        op.skill.instructions,
        op.skill.is_approved ? 1 : 0,
        op.skill.updated_at
      );
    case 'linkSkillToAgent':
      return stmts.insertLink.run(op.agent_role, op.skill_id, op.linked_at);
    case 'toggleApproval': {
      const skill = state.skills.find((item) => item.id === op.id);
      if (!skill) return null;
      skill.is_approved = !skill.is_approved;
      skill.updated_at = op.now;
      persistState(session);
      return skill;
    }
    case 'assignAgents': {
      const skill = state.skills.find((item) => item.id === op.id);
      if (!skill) return null;
      skill.assigned_agents = Array.from(new Set(op.roles.map(String)));
      skill.updated_at = op.now;
      for (const agent of state.agents) {
        agent.installed_skills = state.skills
          .filter((item) => item.is_approved && item.assigned_agents.includes(agent.role))
          .map((item) => item.name);
      }
      persistState(session);
      return skill;
    }
    case 'syncSkillsTx':
      store.syncWorkspaceSnapshot({
        agents: op.snapshot.agents,
        skills: op.snapshot.skills,
        workflows: [],
        knowledge: [],
      });
      return null;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function runNodeWorkload(dbFile, state, ops, warmupOpCount) {
  const openStart = performance.now();
  const store = openStore(dbFile);
  const db = store.getDatabaseHandle();
  const openMs = performance.now() - openStart;
  const session = {
    store,
    state: structuredClone(state),
    stmts: {
      listSkills: db.prepare(LIST_SKILLS_SQL),
      getSkill: db.prepare(GET_SKILL_SQL),
      listLinks: db.prepare(LIST_LINKS_SQL),
      upsertSkill: db.prepare(UPSERT_SKILL_SQL),
      insertLink: db.prepare(INSERT_LINK_SQL),
    },
  };
  const samples = {};
  let totalMeasuredMs = 0;
  try {
    ops.forEach((op, index) => {
      if (index < warmupOpCount) {
        runNodeOp(session, op);
        return;
      }
      const start = performance.now();
      runNodeOp(session, op);
      const elapsed = performance.now() - start;
      totalMeasuredMs += elapsed;
      (samples[op.op] ||= []).push(elapsed);
    });
  } finally {
    store.close();
  }
  return { openMs, totalMeasuredMs, samples, finalCounts: finalCounts(dbFile) };
}

// ------------------------------------------------------------------ Rust

function cargoCommand(name) {
  const env = process.env[name === 'cargo' ? 'CARGO' : 'RUSTC'];
  if (env) return env;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : name;
}

function ensureRustBench(skipBuild) {
  const binary = path.join(
    RUST_ROOT,
    'target',
    'release',
    'examples',
    process.platform === 'win32' ? 'skills-bench.exe' : 'skills-bench'
  );
  if (skipBuild && fs.existsSync(binary)) return binary;
  log('cargo build --release --example skills-bench --features test-writable');
  const build = spawnSync(
    cargoCommand('cargo'),
    ['build', '--quiet', '--release', '-p', 'calmon-storage', '--features', 'test-writable', '--example', 'skills-bench'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function rustVersion() {
  const run = spawnSync(cargoCommand('rustc'), ['--version'], { encoding: 'utf8' });
  return run.status === 0 ? run.stdout.trim() : null;
}

function runRustWorkload(binary, dbFile, opsFile) {
  const outFile = path.join(path.dirname(dbFile), 'rust-out.json');
  const run = spawnSync(binary, ['--db', dbFile, '--ops', opsFile, '--out', outFile], {
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`Rust falhou (code=${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(fs.readFileSync(outFile, 'utf8'));
}

// ------------------------------------------------------------- agregação

function overall(samples, totalMeasuredMs) {
  const values = Object.values(samples).flat();
  const summary = summarizeLatency(values);
  return {
    count: summary.count,
    p50Ms: round(summary.p50, 4),
    p95Ms: round(summary.p95, 4),
    p99Ms: round(summary.p99, 4),
    maxMs: round(summary.max, 4),
    throughputOpsPerSecond: totalMeasuredMs > 0 ? round(values.length / (totalMeasuredMs / 1000), 1) : null,
  };
}

function perOp(runs, side) {
  const names = new Set(runs.flatMap((run) => Object.keys(run[side].samples)));
  const table = {};
  for (const name of [...names].sort()) {
    const values = runs.flatMap((run) => run[side].samples[name] || []);
    const summary = summarizeLatency(values);
    table[name] = {
      count: summary.count,
      p50Ms: round(summary.p50, 4),
      p95Ms: round(summary.p95, 4),
      p99Ms: round(summary.p99, 4),
      maxMs: round(summary.max, 4),
    };
  }
  return table;
}

function runStats(run, side) {
  return {
    openMs: round(run[side].openMs, 3),
    totalMeasuredMs: round(run[side].totalMeasuredMs, 1),
    ...overall(run[side].samples, run[side].totalMeasuredMs),
  };
}

function dispersion(values) {
  const summary = summarizeLatency(values);
  return {
    values: values.map((value) => round(value, 4)),
    median: round(summary.p50, 4),
    min: round(summary.min, 4),
    max: round(summary.max, 4),
    iqr: round(summary.iqr, 4),
    mad: round(summary.mad, 4),
  };
}

// ------------------------------------------------------------------ relatório

function renderMarkdown(report) {
  const lines = [];
  const { environment: env, config, summary, verdict } = report;
  lines.push('# Skills Node × Rust — porta G4');
  lines.push('');
  lines.push(
    `Gerado em **${report.generatedAt}** · ${config.iterations} iterações + ${config.warmupIterations} de warmup · ` +
      `${config.runs} execução(ões) por lado · commit **${env.git?.shortCommit || 'n/a'}**`
  );
  lines.push('');
  lines.push('## Ambiente');
  lines.push('');
  lines.push('| Item | Valor |');
  lines.push('| --- | --- |');
  lines.push(`| SO | ${env.os?.caption || env.os?.platform} ${env.os?.version || ''} (${env.os?.arch}) |`);
  lines.push(`| CPU | ${env.cpu?.model} · ${env.cpu?.cores} núcleos / ${env.cpu?.logicalProcessors} threads |`);
  lines.push(`| RAM | ${env.memory?.totalMB} MB total · ${env.memory?.freeMB} MB livre |`);
  lines.push(`| Node | ${env.node} |`);
  lines.push(`| Rust | ${env.rust || 'n/a'} |`);
  lines.push(`| Perfil Rust | release (\`target/release/examples/skills-bench\`) |`);
  lines.push('');
  lines.push('## Desenho');
  lines.push('');
  lines.push(
    '- Mesmo `ops.json` determinístico para os dois lados; cópias separadas do banco semeado por execução;'
  );
  lines.push(
    '- Operações por iteração: `listSkills`, `getSkill`, `listSkillLinks`, `upsertSkill`, `linkSkillToAgent`, `toggleApproval`, `assignAgents` (+ `syncSkillsTx` a cada 5).'
  );
  lines.push(
    '- Node = store/repos (`sqliteBrainStore` + SQL de `brainTransferRepo`) e lógica do `skillsRouter`; Rust = `SkillsRepository`.'
  );
  lines.push(
    '- Abertura do pool/processo medida à parte (`openMs`), fora das amostras por operação; ordem Node/Rust alternada entre execuções.'
  );
  lines.push('');
  lines.push('## Resultado geral (por execução)');
  lines.push('');
  lines.push('| Lado | Run | p50 | p95 | p99 | máx | ops/s | abertura |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const entry of report.runs) {
    for (const side of ['node', 'rust']) {
      const stats = entry[side];
      lines.push(
        `| ${side} | ${entry.run} | ${stats.p50Ms} ms | ${stats.p95Ms} ms | ${stats.p99Ms} ms | ${stats.maxMs} ms | ${stats.throughputOpsPerSecond} | ${stats.openMs} ms |`
      );
    }
  }
  lines.push('');
  lines.push('## Comparação agregada');
  lines.push('');
  lines.push('| Métrica | Node | Rust | Δ |');
  lines.push('| --- | --- | --- | --- |');
  lines.push(
    `| p50 (mediana das execuções) | ${summary.node.p50Ms.median} ms | ${summary.rust.p50Ms.median} ms | ${verdict.deltaP50Pct}% |`
  );
  lines.push(
    `| p95 (mediana das execuções) | ${summary.node.p95Ms.median} ms | ${summary.rust.p95Ms.median} ms | ${verdict.deltaP95Pct}% |`
  );
  lines.push(
    `| p99 (mediana das execuções) | ${summary.node.p99Ms.median} ms | ${summary.rust.p99Ms.median} ms | ${verdict.deltaP99Pct}% |`
  );
  lines.push(
    `| throughput (mediana) | ${summary.node.throughputOpsPerSecond.median} ops/s | ${summary.rust.throughputOpsPerSecond.median} ops/s | ${verdict.deltaThroughputPct}% |`
  );
  lines.push(
    `| abertura do pool (mediana) | ${summary.node.openMs.median} ms | ${summary.rust.openMs.median} ms | — |`
  );
  lines.push('');
  lines.push(`Dispersão do p95 por execução: Node ${JSON.stringify(summary.node.p95Ms.values)} · Rust ${JSON.stringify(summary.rust.p95Ms.values)}`);
  lines.push('');
  lines.push('## Por operação (amostras agrupadas das execuções)');
  lines.push('');
  lines.push('| Operação | Node p50 | Node p95 | Rust p50 | Rust p95 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const name of Object.keys(report.perOp.node)) {
    const n = report.perOp.node[name];
    const r = report.perOp.rust[name];
    lines.push(`| ${name} | ${n.p50Ms} ms | ${n.p95Ms} ms | ${r?.p50Ms ?? 'n/a'} ms | ${r?.p95Ms ?? 'n/a'} ms |`);
  }
  lines.push('');
  lines.push('## Veredito G4');
  lines.push('');
  lines.push(
    `**Baseline usado:** p95 geral do **Node no mesmo workload** = **${verdict.baselineP95Ms} ms** (mediana das execuções). ` +
      `Critério do plano: Rust p95 ≤ baseline + 10% = **${verdict.limitP95Ms} ms**.`
  );
  lines.push('');
  lines.push(
    `Rust p95 = **${verdict.rustP95Ms} ms** → **${verdict.pass ? 'PASS' : 'FAIL'}** (Δ ${verdict.deltaP95Pct}% sobre o Node).`
  );
  lines.push('');
  lines.push(
    `Contexto (não é a baseline da G4): \`sqlite-read-bench\` p95 oficial = ${OFFICIAL_READ_BASELINE_P95_MS} ms (workload só de leitura, outros domínios).`
  );
  lines.push('');
  lines.push('## Limitações');
  lines.push('');
  for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  lines.push('');
  return lines.join('\n');
}

// ------------------------------------------------------------------ main

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const binary = ensureRustBench(options.skipBuild);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-skills-bench-'));
  const state = seedState();
  const { ops, warmupOpCount } = buildOps(options.iterations, options.warmupIterations);
  const opsFile = path.join(workDir, 'ops.json');
  fs.writeFileSync(opsFile, JSON.stringify({ state, warmup: warmupOpCount, ops }));

  log(
    `workload: ${ops.length} operações (${warmupOpCount} warmup + ${ops.length - warmupOpCount} medidas) · ` +
      `${options.runs} execução(ões) por lado`
  );

  const runs = [];
  try {
    const seededFile = path.join(workDir, 'seeded.db');
    createSchemaDb(seededFile);
    seedDatabase(seededFile, state);

    for (let run = 1; run <= options.runs; run += 1) {
      const runDir = path.join(workDir, `run-${run}`);
      fs.mkdirSync(runDir, { recursive: true });
      const nodeFile = path.join(runDir, 'node.db');
      const rustFile = path.join(runDir, 'rust.db');
      copyDatabase(seededFile, nodeFile);
      fs.copyFileSync(nodeFile, rustFile);

      const entry = { run };
      const order = run % 2 === 1 ? ['node', 'rust'] : ['rust', 'node'];
      for (const side of order) {
        entry[side] =
          side === 'node'
            ? runNodeWorkload(nodeFile, state, ops, warmupOpCount)
            : runRustWorkload(binary, rustFile, opsFile);
      }
      assert.deepEqual(
        entry.rust.finalCounts,
        entry.node.finalCounts,
        `run ${run}: estado final divergente Node × Rust`
      );
      entry.node = { ...entry.node, ...runStats(entry, 'node') };
      entry.rust = { ...entry.rust, ...runStats(entry, 'rust') };
      runs.push(entry);
      log(
        `run ${run}: Node p95 ${entry.node.p95Ms} ms · Rust p95 ${entry.rust.p95Ms} ms · ` +
          `ordem ${order.join('→')} · estado final igual (${JSON.stringify(entry.node.finalCounts)})`
      );
    }

    const nodeP95 = median(runs.map((run) => run.node.p95Ms));
    const rustP95 = median(runs.map((run) => run.rust.p95Ms));
    const nodeP50 = median(runs.map((run) => run.node.p50Ms));
    const rustP50 = median(runs.map((run) => run.rust.p50Ms));
    const nodeP99 = median(runs.map((run) => run.node.p99Ms));
    const rustP99 = median(runs.map((run) => run.rust.p99Ms));
    const nodeThroughput = median(runs.map((run) => run.node.throughputOpsPerSecond));
    const rustThroughput = median(runs.map((run) => run.rust.throughputOpsPerSecond));
    const limitP95 = nodeP95 * 1.1;
    const pct = (rust, node) => round(((rust - node) / node) * 100, 2);

    const report = {
      generatedAt: new Date().toISOString(),
      config: {
        iterations: options.iterations,
        warmupIterations: options.warmupIterations,
        runs: options.runs,
        warmupOpCount,
        measuredOpCount: ops.length - warmupOpCount,
        rustProfile: 'release',
        skillCount: SKILL_COUNT,
        agentCount: AGENT_COUNT,
      },
      environment: {
        ...(await collectSystemMetadata()),
        rust: rustVersion(),
        git: await collectGitInfo(ROOT),
      },
      baseline: {
        g4: 'p95 geral do Node no mesmo workload (mediana das execuções)',
        officialReadBaselineP95Ms: OFFICIAL_READ_BASELINE_P95_MS,
        officialReadBaselineNote:
          'npm run bench:sqlite (sqlite-read-bench) mede leitura de outros domínios; não é comparável ao mix de escrita do skills.',
      },
      runs: runs.map(({ run, node, rust }) => ({
        run,
        node: {
          openMs: node.openMs,
          totalMeasuredMs: node.totalMeasuredMs,
          p50Ms: node.p50Ms,
          p95Ms: node.p95Ms,
          p99Ms: node.p99Ms,
          maxMs: node.maxMs,
          throughputOpsPerSecond: node.throughputOpsPerSecond,
          finalCounts: node.finalCounts,
        },
        rust: {
          openMs: rust.openMs,
          totalMeasuredMs: rust.totalMeasuredMs,
          p50Ms: rust.p50Ms,
          p95Ms: rust.p95Ms,
          p99Ms: rust.p99Ms,
          maxMs: rust.maxMs,
          throughputOpsPerSecond: rust.throughputOpsPerSecond,
          finalCounts: rust.finalCounts,
        },
      })),
      summary: {
        node: {
          p50Ms: dispersion(runs.map((run) => run.node.p50Ms)),
          p95Ms: dispersion(runs.map((run) => run.node.p95Ms)),
          p99Ms: dispersion(runs.map((run) => run.node.p99Ms)),
          throughputOpsPerSecond: dispersion(runs.map((run) => run.node.throughputOpsPerSecond)),
          openMs: dispersion(runs.map((run) => run.node.openMs)),
        },
        rust: {
          p50Ms: dispersion(runs.map((run) => run.rust.p50Ms)),
          p95Ms: dispersion(runs.map((run) => run.rust.p95Ms)),
          p99Ms: dispersion(runs.map((run) => run.rust.p99Ms)),
          throughputOpsPerSecond: dispersion(runs.map((run) => run.rust.throughputOpsPerSecond)),
          openMs: dispersion(runs.map((run) => run.rust.openMs)),
        },
      },
      perOp: { node: perOp(runs, 'node'), rust: perOp(runs, 'rust') },
      verdict: {
        pass: rustP95 <= limitP95,
        criterion: 'Rust p95 ≤ baseline (Node, mesmo workload) + 10%',
        baselineP95Ms: round(nodeP95, 4),
        limitP95Ms: round(limitP95, 4),
        rustP95Ms: round(rustP95, 4),
        deltaP95Pct: pct(rustP95, nodeP95),
        deltaP50Pct: pct(rustP50, nodeP50),
        deltaP99Pct: pct(rustP99, nodeP99),
        deltaThroughputPct: pct(rustThroughput, nodeThroughput),
      },
      limitations: [
        'Windows/uma máquina: sem controle de plano de energia, antivírus ou carga externa; compare apenas execuções deste relatório.',
        'Node é síncrono (DatabaseSync, uma conexão) e Rust é assíncrono (SQLx/tokio, pool de 1 conexão): o custo de scheduling do Rust entra nas amostras.',
        'A abertura do pool não está nas amostras por operação: no Node ela inclui quick_check + DDL do schema; no Rust é só conectar o pool. O processo Rust (spawn + carregamento do binário) também não entra nas amostras.',
        'Ambos usam WAL, synchronous=NORMAL, cache de 64 MiB e mmap 256 MiB na cópia local; com 3 execuções p95/p99 são indicativos e o relatório expõe IQR/MAD.',
        'O banco é sintético (10 skills, 5 agentes) e cabe no cache: não representa volumes grandes nem I/O frio do disco.',
        'O workload é single-thread: não mede concorrência leitor×escritor nem contenção entre processos.',
        'toggle/assign persistem a lista inteira (snapshot + sync), como o router faz hoje; o custo cresce com o número de skills.',
      ],
    };

    const outDir = path.resolve(ROOT, options.outDir);
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = report.generatedAt.replace(/[:.]/g, '-');
    const base = path.join(outDir, `skills-node-vs-rust-${stamp}`);
    fs.writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    fs.writeFileSync(`${base}.md`, renderMarkdown(report), 'utf8');
    log(`relatórios: ${base}.json / ${base}.md`);
    log(
      `G4 ${report.verdict.pass ? 'PASS' : 'FAIL'}: Rust p95 ${report.verdict.rustP95Ms} ms vs limite ` +
        `${report.verdict.limitP95Ms} ms (Node ${report.verdict.baselineP95Ms} ms +10%)`
    );
    if (!report.verdict.pass) process.exitCode = 1;
  } finally {
    const cleanup = await removeDirWithRetry(workDir);
    if (!cleanup.removed) log(`aviso: diretório temporário não removido (${cleanup.error})`);
  }
}

main().catch((error) => {
  console.error(`[skills-bench] FAIL: ${error?.stack || error}`);
  process.exit(1);
});
