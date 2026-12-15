#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio piloto `skills` (Fase 5, portas G1/G2).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL via Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia o estado inicial com o store Node (`syncWorkspaceSnapshot`);
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (store/repos + lógica da rota
 *     `skillsRouter`) e no Rust (example `skills-equivalence`, pool gravável de
 *     teste protegido pela feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `skills`, `agents`, `agent_skills` e `app_state_snapshots` (+ `quick_check`
 *     e `foreign_key_check`).
 *
 * Normalização: por padrão NADA é normalizado (relógio e ids são injetados nos
 * cenários). Só os cenários de geração real de id (colisão e id gerado)
 * normalizam timestamps/ids voláteis (`<ts>`/`<gen-id>`), como manda a Etapa 2
 * do plano.
 *
 * O pool de runtime do calmon-storage continua READ-ONLY: o binário Rust deste
 * script só abre CÓPIAS temporárias, via feature `test-writable`.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { SQLITE_SCHEMA_DDL } from '../../server/brain/models.ts';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const NOW = '2026-12-15T12:00:00.000Z';
const T1 = '2026-12-15T10:00:00.000Z';
const T2 = '2026-12-15T11:00:00.000Z';
const T3 = '2026-12-15T12:00:00.000Z';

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

// SQL copiado de server/brain/repos/brainTransferRepo.ts (prova de rollback).
const UPSERT_AGENT_SQL = `INSERT INTO agents
  (role, name, handle, description, system_prompt, preferred_model, autonomy_level, is_custom, installed_skills_json, version, updated_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(role) DO UPDATE SET
  name = excluded.name, handle = excluded.handle, description = excluded.description,
  system_prompt = excluded.system_prompt, preferred_model = excluded.preferred_model,
  autonomy_level = excluded.autonomy_level, is_custom = excluded.is_custom,
  installed_skills_json = excluded.installed_skills_json, version = excluded.version,
  updated_at = excluded.updated_at`;
const UPSERT_SKILL_SQL = `INSERT INTO skills
  (id, name, origin, domain, description, instructions, is_approved, updated_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
  name = excluded.name, origin = excluded.origin, domain = excluded.domain,
  description = excluded.description, instructions = excluded.instructions,
  is_approved = excluded.is_approved, updated_at = excluded.updated_at`;
const INSERT_LINK_SQL =
  'INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?, ?, ?)';

const results = { passed: 0, failed: [] };

const log = (message) => console.log(`[sqlite-skills] ${message}`);

/** Espelho de `newSkillId()` em server/routes/skillsRouter.ts. */
function newSkillId() {
  return `skill_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

/** Congela `Date.now` para provar resistência a colisão no mesmo milissegundo. */
function freezeDateNow(fixedMs = 1_700_000_000_000) {
  const realNow = Date.now;
  Date.now = () => fixedMs;
  return () => {
    Date.now = realNow;
  };
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example skills-equivalence --features test-writable');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--features', 'test-writable', '--example', 'skills-equivalence'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'skills-equivalence.exe' : 'skills-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function skillState(overrides = {}) {
  return {
    id: 'skill_alpha',
    name: 'Habilidade Alpha',
    version: '1.0.0',
    origin: 'system',
    license: 'MIT',
    description: 'Descrição da Alpha.',
    domain: 'geral',
    allowed_tools: ['read_file'],
    required_permissions: ['skills:read'],
    assigned_agents: [],
    content_hash: 'sha256:aa',
    is_approved: true,
    is_revoked: false,
    instructions: 'Instruções da Alpha.',
    created_at: T1,
    updated_at: T1,
    ...overrides,
  };
}

function agentState(overrides = {}) {
  return {
    role: 'calmon_master',
    name: 'Calmon Master',
    handle: '@calmon_master',
    description: 'Agente mestre.',
    system_prompt: 'Você é o mestre.',
    preferred_model: 'gemini-2.5-flash',
    autonomy_level: 'confirm',
    is_custom: false,
    installed_skills: [],
    version: 1,
    updated_at: T1,
    ...overrides,
  };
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
    if (state.skills.length || state.agents.length) {
      store.saveStateNamespace('skills_list', state.skills);
      store.syncWorkspaceSnapshot({
        agents: state.agents,
        skills: state.skills,
        workflows: [],
        knowledge: [],
      });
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

function nodeResult(op, fn) {
  try {
    const value = fn();
    return { op, ok: true, result: plain(value) };
  } catch (error) {
    const message = String(error?.message || error);
    const kind = /FOREIGN KEY/i.test(message) ? 'fk' : /UNIQUE/i.test(message) ? 'unique' : 'sql';
    return { op, ok: false, error: { kind, message } };
  }
}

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
  const { db, store, state } = session;
  switch (op.op) {
    case 'listSkills':
      return db
        .prepare(
          'SELECT id, name, description, domain, instructions FROM skills ORDER BY updated_at DESC LIMIT 500'
        )
        .all();
    case 'getSkill': {
      const row = db
        .prepare(
          `SELECT id, name, origin, domain, description, instructions, is_approved, updated_at,
                  slug, version, when_to_use, keywords_json, body_markdown, content_hash, blueprint_version
             FROM skills WHERE id = ?`
        )
        .get(op.id);
      return row ? { ...row, is_approved: Boolean(row.is_approved) } : null;
    }
    case 'upsertSkill':
      store.syncWorkspaceSnapshot({ agents: [], skills: [op.skill], workflows: [], knowledge: [] });
      return null;
    case 'linkSkillToAgent':
      return (
        db
          .prepare(INSERT_LINK_SQL)
          .run(op.agent_role, op.skill_id, op.linked_at).changes === 1
      );
    case 'listSkillLinks':
      return db.prepare('SELECT agent_role, skill_id FROM agent_skills LIMIT ?').all(op.limit ?? 2000);
    case 'createSkill': {
      const input = op.input;
      const created = {
        id: input.id || newSkillId(),
        name: input.name || 'Nova Habilidade',
        version: '1.0.0',
        origin: 'user',
        license: 'Custom',
        description: input.description || '',
        domain: input.domain || 'general',
        allowed_tools: ['read_file'],
        required_permissions: ['skills:read'],
        assigned_agents: input.assigned_agents || [],
        content_hash: input.content_hash || `sha256:${'0'.repeat(12)}`,
        is_approved: true,
        is_revoked: false,
        instructions: input.instructions || '',
        created_at: input.now,
        updated_at: input.now,
      };
      state.skills.unshift(created);
      persistState(session);
      return created;
    }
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
    case 'saveSkillsSnapshot':
      store.saveStateNamespace('skills_list', op.payload);
      return null;
    case 'loadSkillsSnapshot':
      return store.loadStateNamespace('skills_list');
    case 'syncSkillsTx': {
      const before = db.prepare('SELECT COUNT(*) AS total FROM agent_skills').get().total;
      store.syncWorkspaceSnapshot({
        agents: op.snapshot.agents,
        skills: op.snapshot.skills,
        workflows: [],
        knowledge: [],
      });
      const after = db.prepare('SELECT COUNT(*) AS total FROM agent_skills').get().total;
      return {
        agents: op.snapshot.agents.filter((agent) => agent?.role).length,
        skills: op.snapshot.skills.filter((skill) => skill?.id).length,
        links: after - before,
      };
    }
    case 'syncSkillsTxBadLink': {
      // Mesma transação do repositório, mas SEM o filtro de papéis válidos:
      // o vínculo com papel inexistente viola a FK e derruba tudo.
      const upsertAgent = db.prepare(UPSERT_AGENT_SQL);
      const upsertSkill = db.prepare(UPSERT_SKILL_SQL);
      const insertLink = db.prepare(INSERT_LINK_SQL);
      db.exec('BEGIN');
      try {
        for (const agent of op.snapshot.agents) {
          if (!agent?.role) continue;
          upsertAgent.run(
            agent.role,
            agent.name || agent.role,
            agent.handle || `@${agent.role}`,
            agent.description || '',
            agent.system_prompt || '',
            agent.preferred_model || 'gemini-2.5-flash',
            agent.autonomy_level || 'confirm',
            agent.is_custom ? 1 : 0,
            JSON.stringify(Array.isArray(agent.installed_skills) ? agent.installed_skills : []),
            Number(agent.version || 1),
            agent.updated_at || op.now
          );
        }
        for (const skill of op.snapshot.skills) {
          if (!skill?.id) continue;
          upsertSkill.run(
            skill.id,
            skill.name || skill.id,
            skill.origin || 'system',
            skill.domain || 'geral',
            skill.description || '',
            skill.instructions || '',
            skill.is_approved === false ? 0 : 1,
            skill.updated_at || op.now
          );
          for (const role of skill.assigned_agents || []) {
            insertLink.run(role, skill.id, op.now);
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { agents: 0, skills: 0, links: 0 };
    }
    case 'deleteSkillRaw':
      return db.prepare('DELETE FROM skills WHERE id = ?').run(op.id).changes;
    case 'countLinksForSkill':
      return db.prepare('SELECT COUNT(*) AS total FROM agent_skills WHERE skill_id = ?').get(op.skill_id)
        .total;
    case 'foreignKeyCheck':
      return db.prepare('PRAGMA foreign_key_check').all().length;
    case 'quickCheck':
      return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function runRust(binary, dbFile, state, ops, workDir, label) {
  const opsFile = path.join(workDir, `${label}-ops.json`);
  const outFile = path.join(workDir, `${label}-out.json`);
  fs.writeFileSync(opsFile, JSON.stringify({ state, ops }, null, 2));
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
      skills: all(
        `SELECT id, name, origin, domain, description, instructions, is_approved, updated_at,
                slug, version, when_to_use, keywords_json, body_markdown, content_hash, blueprint_version
           FROM skills ORDER BY id`
      ),
      agents: all(
        `SELECT role, name, handle, description, system_prompt, preferred_model, autonomy_level,
                is_custom, installed_skills_json, version, updated_at
           FROM agents ORDER BY role`
      ),
      agent_skills: all('SELECT agent_role, skill_id, linked_at FROM agent_skills ORDER BY agent_role, skill_id'),
      app_state_snapshots: all(
        'SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace'
      ).map((row) => ({
        namespace: row.namespace,
        payload: JSON.parse(row.payload_json),
        updated_at: row.updated_at,
      })),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

function normalize(value) {
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return '<ts>';
    if (/^skill_\d+_[0-9a-f]{8}$/.test(value)) return '<gen-id>';
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/**
 * Campos voláteis por construção: `linked_at` de vínculos criados dentro de
 * `syncWorkspaceSnapshot` e `updated_at` do snapshot usam o relógio do processo
 * Node (`nowIso()`), que o lado Rust não pode prever. O conteúdo é comparado;
 * só o valor do timestamp é mascarado.
 */
function canonicalDump(dump) {
  return {
    ...dump,
    agent_skills: dump.agent_skills.map((link) => ({ ...link, linked_at: '<ts-volátil>' })),
    app_state_snapshots: dump.app_state_snapshots.map((snapshot) => ({
      ...snapshot,
      updated_at: '<ts-volátil>',
    })),
  };
}

function comparableResults(resultsList) {
  return resultsList.map((entry) => {
    if (entry.ok) return { op: entry.op, ok: true, result: entry.result };
    return { op: entry.op, ok: false, error: { kind: entry.error?.kind || 'sql' } };
  });
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-skills-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, scenario.state);
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    const session = { store, db: store.getDatabaseHandle(), state: structuredClone(scenario.state) };
    let nodeResults;
    const restoreClock = scenario.freezeNodeClock ? freezeDateNow() : null;
    try {
      nodeResults = scenario.ops.map((op) => nodeResult(op.op, () => runNodeOp(session, op)));
    } finally {
      restoreClock?.();
      store.close();
    }

    const rustResults = runRust(
      binary,
      rustFile,
      scenario.state,
      scenario.ops,
      dir,
      'main'
    );

    const nodeDump = dumpTables(nodeFile);
    const rustDump = dumpTables(rustFile);

    let nodeComparable = comparableResults(nodeResults);
    let rustComparable = comparableResults(rustResults);
    let nodeDumpComparable = canonicalDump(nodeDump);
    let rustDumpComparable = canonicalDump(rustDump);
    if (scenario.normalize) {
      nodeComparable = normalize(nodeComparable);
      rustComparable = normalize(rustComparable);
      nodeDumpComparable = normalize(nodeDump);
      rustDumpComparable = normalize(rustDump);
    }
    assert.deepEqual(rustComparable, nodeComparable, `${scenario.name}: resultados divergentes`);
    assert.deepEqual(rustDumpComparable, nodeDumpComparable, `${scenario.name}: dump divergente`);

    if (scenario.rustOnly) {
      const rustOnly = runRust(binary, rustFile, { skills: [], agents: [] }, scenario.rustOnly, dir, 'rust-only');
      scenario.assertRustOnly?.(rustOnly);
    }
    scenario.check?.({ nodeResults, rustResults, nodeDump, rustDump });

    results.passed += 1;
    log(`PASS ${scenario.name}`);
  } catch (error) {
    results.failed.push(scenario.name);
    console.error(`[sqlite-skills] FAIL ${scenario.name}: ${error?.message || error}`);
    if (process.env.CALMON_SKILLS_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- cenários

const baseSkills = [
  skillState({ id: 'skill_alpha', name: 'Alpha', updated_at: T1, assigned_agents: ['calmon_master'] }),
  skillState({ id: 'skill_beta', name: 'Beta', updated_at: T3, is_approved: false }),
  skillState({ id: 'skill_gamma', name: 'Gamma', updated_at: T2, assigned_agents: ['sentinel'] }),
];
const baseAgents = [
  agentState({ role: 'calmon_master', name: 'Calmon Master' }),
  agentState({ role: 'sentinel', name: 'Sentinel', handle: '@sentinel' }),
];

const scenarios = [
  {
    name: 'vazio: leituras, snapshot e integridade',
    state: { skills: [], agents: [] },
    ops: [
      { op: 'listSkills' },
      { op: 'listSkillLinks' },
      { op: 'getSkill', id: 'skill_inexistente' },
      { op: 'loadSkillsSnapshot' },
      { op: 'saveSkillsSnapshot', payload: [{ id: 'skill_x', nome: 'çã 🚀' }], now: NOW },
      { op: 'loadSkillsSnapshot' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'seed: listSkills ordenado, getSkill e vínculos',
    state: { skills: baseSkills, agents: baseAgents },
    ops: [
      { op: 'listSkills' },
      { op: 'getSkill', id: 'skill_beta' },
      { op: 'listSkillLinks' },
      { op: 'quickCheck' },
    ],
  },
  {
    name: 'upsert repetido: segundo vence e updated_at muda',
    state: { skills: [], agents: [] },
    ops: [
      {
        op: 'upsertSkill',
        skill: {
          id: 'skill_rep',
          name: 'Primeira',
          origin: 'system',
          domain: 'geral',
          description: '',
          instructions: '',
          is_approved: true,
          updated_at: T2,
        },
      },
      {
        op: 'upsertSkill',
        skill: {
          id: 'skill_rep',
          name: 'Segunda',
          origin: 'user',
          domain: 'qa',
          description: 'desc',
          instructions: 'instr',
          is_approved: false,
          updated_at: T3,
        },
      },
      { op: 'listSkills' },
      { op: 'getSkill', id: 'skill_rep' },
    ],
  },
  {
    name: 'link idempotente: INSERT OR IGNORE',
    state: {
      skills: [skillState({ id: 'skill_link', name: 'Link' })],
      agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
    },
    ops: [
      { op: 'linkSkillToAgent', agent_role: 'a1', skill_id: 'skill_link', linked_at: T1 },
      { op: 'linkSkillToAgent', agent_role: 'a1', skill_id: 'skill_link', linked_at: T2 },
      { op: 'listSkillLinks' },
    ],
  },
  {
    name: 'quirk: upsert-only não apaga skill nem vínculo',
    state: {
      skills: [skillState({ id: 'skill_keep', name: 'Keep', assigned_agents: ['a1'] })],
      agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
    },
    ops: [
      {
        op: 'syncSkillsTx',
        snapshot: { agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })], skills: [] },
        now: NOW,
      },
      { op: 'assignAgents', id: 'skill_keep', roles: [], now: NOW },
      { op: 'getSkill', id: 'skill_keep' },
      { op: 'listSkillLinks' },
    ],
  },
  {
    name: 'cascata de FK: DELETE skills → agent_skills',
    state: {
      skills: [skillState({ id: 'skill_cascade', name: 'Cascade', assigned_agents: ['a1'] })],
      agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
    },
    ops: [
      { op: 'countLinksForSkill', skill_id: 'skill_cascade' },
      { op: 'deleteSkillRaw', id: 'skill_cascade' },
      { op: 'countLinksForSkill', skill_id: 'skill_cascade' },
      { op: 'getSkill', id: 'skill_cascade' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'booleano 0/1: upsert, get e toggle',
    state: {
      skills: [skillState({ id: 'skill_bool', name: 'Bool', is_approved: true })],
      agents: [],
    },
    ops: [
      {
        op: 'upsertSkill',
        skill: {
          id: 'skill_bool',
          name: 'Bool',
          origin: 'system',
          domain: 'geral',
          description: '',
          instructions: '',
          is_approved: false,
          updated_at: T2,
        },
      },
      { op: 'getSkill', id: 'skill_bool' },
      { op: 'toggleApproval', id: 'skill_bool', now: T3 },
      { op: 'getSkill', id: 'skill_bool' },
      { op: 'toggleApproval', id: 'skill_inexistente', now: T3 },
      { op: 'listSkills' },
    ],
  },
  {
    name: 'acentos, emoji e instruções > 100 KB',
    state: { skills: [], agents: [] },
    ops: [
      {
        op: 'upsertSkill',
        skill: {
          id: 'skill_unicode',
          name: 'Habilidade Acentuação ção 🚀',
          origin: 'system',
          domain: 'geral',
          description: 'descrição com acentos, emoji 🚀 e "aspas"',
          instructions: 'instrução longa ção 🚀 '.repeat(6000),
          is_approved: true,
          updated_at: T1,
        },
      },
      { op: 'getSkill', id: 'skill_unicode' },
      { op: 'listSkills' },
    ],
  },
  {
    name: 'empate de updated_at na ordenação',
    state: { skills: [], agents: [] },
    ops: [
      ...['e', 'd', 'c', 'b', 'a'].map((id) => ({
        op: 'upsertSkill',
        skill: {
          id: `skill_tie_${id}`,
          name: `Tie ${id}`,
          origin: 'system',
          domain: 'geral',
          description: '',
          instructions: '',
          is_approved: true,
          updated_at: T2,
        },
      })),
      { op: 'listSkills' },
    ],
  },
  {
    name: 'rollback transacional: FK inválida no meio',
    state: {
      skills: [skillState({ id: 'skill_rollback', name: 'Rollback' })],
      agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
    },
    ops: [
      {
        op: 'syncSkillsTxBadLink',
        snapshot: {
          agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
          skills: [skillState({ id: 'skill_bad', name: 'Bad', assigned_agents: ['fantasma'] })],
        },
        now: NOW,
      },
      { op: 'getSkill', id: 'skill_bad' },
      { op: 'listSkills' },
      { op: 'listSkillLinks' },
      { op: 'quickCheck' },
    ],
  },
  {
    name: 'colisão de id: dois creates no mesmo ms geram dois registros',
    state: { skills: [], agents: [] },
    normalize: true,
    freezeNodeClock: true,
    ops: [
      {
        op: 'createSkill',
        input: {
          name: 'Duplicada',
          description: 'mesmo conteúdo',
          domain: 'qa',
          instructions: 'i',
          assigned_agents: [],
          content_hash: 'sha256:dup',
          now: T1,
        },
      },
      {
        op: 'createSkill',
        input: {
          name: 'Duplicada',
          description: 'mesmo conteúdo',
          domain: 'qa',
          instructions: 'i',
          assigned_agents: [],
          content_hash: 'sha256:dup',
          now: T1,
        },
      },
      { op: 'listSkills' },
      { op: 'loadSkillsSnapshot' },
    ],
    check({ nodeResults, rustResults, nodeDump, rustDump }) {
      for (const [side, resultsList, dump] of [
        ['Node', nodeResults, nodeDump],
        ['Rust', rustResults, rustDump],
      ]) {
        const ids = resultsList
          .filter((entry) => entry.op === 'createSkill')
          .map((entry) => entry.result.id);
        assert.equal(ids.length, 2, `${side}: dois creates`);
        assert.equal(new Set(ids).size, 2, `${side}: ids distintos no mesmo ms`);
        for (const id of ids) assert.match(id, /^skill_\d+_[0-9a-f]{8}$/);
        assert.equal(dump.skills.length, 2, `${side}: dois registros persistidos`);
      }
    },
  },
  {
    name: 'id gerado: Node × Rust anticolisão (normalizado)',
    state: { skills: [], agents: [] },
    normalize: true,
    ops: [
      {
        op: 'createSkill',
        input: {
          name: 'Gerada',
          description: '',
          domain: 'general',
          instructions: '',
          assigned_agents: [],
          content_hash: 'sha256:gen',
          now: T1,
        },
      },
      { op: 'listSkills' },
    ],
    rustOnly: [{ op: 'generateSkillId' }, { op: 'generateSkillId' }],
    check({ nodeResults }) {
      assert.match(nodeResults[0].result.id, /^skill_\d+_[0-9a-f]{8}$/);
    },
    assertRustOnly(rustOnly) {
      assert.equal(rustOnly.every((entry) => entry.ok), true);
      assert.match(rustOnly[0].result, /^skill_\d+_[0-9a-f]{8}$/);
      assert.notEqual(rustOnly[0].result, rustOnly[1].result);
    },
  },
];

/** Prova a leitura concorrente em WAL: Node lê enquanto o Rust escreve. */
async function runWalScenario(binary) {
  const name = 'WAL: leitura concorrente durante escrita Rust';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-skills-wal-'));
  try {
    const nodeFile = path.join(dir, 'node', 'brain.db');
    const rustFile = path.join(dir, 'rust', 'brain.db');
    const seedSkills = Array.from({ length: 50 }, (_, index) =>
      skillState({
        id: `skill_seed_${index}`,
        name: `Seed ${index}`,
        updated_at: T1,
        assigned_agents: ['a1'],
      })
    );
    const state = { skills: seedSkills, agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })] };
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile, state);
    copyDatabase(nodeFile, rustFile);

    const before = { skills: 50, links: 50 };
    const incoming = Array.from({ length: 1200 }, (_, index) =>
      skillState({
        id: `skill_wal_${index}`,
        name: `Wal ${index}`,
        updated_at: T2,
        instructions: 'x'.repeat(200),
        assigned_agents: ['a1'],
      })
    );
    const ops = [
      {
        op: 'syncSkillsTx',
        snapshot: { agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })], skills: incoming },
        now: T2,
      },
    ];
    const opsFile = path.join(dir, 'wal-ops.json');
    const outFile = path.join(dir, 'wal-out.json');
    fs.writeFileSync(opsFile, JSON.stringify({ state: { skills: [], agents: [] }, ops }));

    const reader = new DatabaseSync(rustFile, { readOnly: true, timeout: 5000 });
    const observed = new Set();
    let quickCheckOk = true;
    try {
      const read = () => {
        const row = reader
          .prepare(
            'SELECT (SELECT COUNT(*) FROM skills) AS s, (SELECT COUNT(*) FROM agent_skills) AS l'
          )
          .get();
        observed.add(`${row.s}-${row.l}`);
        const quick = Object.values(reader.prepare('PRAGMA quick_check(1)').get())[0];
        if (quick !== 'ok') quickCheckOk = false;
      };
      read();
      const child = spawn(binary, ['--db', rustFile, '--ops', opsFile, '--out', outFile]);
      const exit = new Promise((resolve, reject) => {
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Rust WAL saiu com ${code}`))));
        child.once('error', reject);
      });
      const deadline = Date.now() + 120_000;
      while (child.exitCode === null && child.signalCode === null) {
        read();
        if (Date.now() > deadline) {
          child.kill();
          throw new Error('timeout esperando a escrita Rust no cenário WAL');
        }
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      await exit;
      read();
    } finally {
      reader.close();
    }

    const rustResults = JSON.parse(fs.readFileSync(outFile, 'utf8')).results;
    assert.equal(rustResults[0].ok, true, 'sync no Rust falhou');
    const after = { skills: 50 + 1200, links: 50 + 1200 };
    const allowed = new Set([`${before.skills}-${before.links}`, `${after.skills}-${after.links}`]);
    for (const pair of observed) {
      assert.ok(allowed.has(pair), `leitura parcial observada: ${pair} (esperado antes ou depois)`);
    }
    assert.equal(quickCheckOk, true, 'quick_check deixou de ser ok durante a escrita');

    // Mesma carga no Node, para comparar o estado final das duas cópias.
    const store = openStore(nodeFile);
    try {
      store.syncWorkspaceSnapshot({
        agents: [agentState({ role: 'a1', name: 'A1', handle: '@a1' })],
        skills: incoming,
        workflows: [],
        knowledge: [],
      });
    } finally {
      store.close();
    }
    assert.deepEqual(
      canonicalDump(dumpTables(rustFile)),
      canonicalDump(dumpTables(nodeFile)),
      'dump divergente após escrita concorrente'
    );

    results.passed += 1;
    log(`PASS ${name} (observado: ${[...observed].join(', ')})`);
  } catch (error) {
    results.failed.push(name);
    console.error(`[sqlite-skills] FAIL ${name}: ${error?.message || error}`);
    if (process.env.CALMON_SKILLS_EQ_DEBUG) console.error(error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const binary = ensureRustBinary();

  // Gerador atual: mesmo com o relógio congelado, o sufixo aleatório evita colisão.
  const restoreClock = freezeDateNow();
  try {
    const first = newSkillId();
    const second = newSkillId();
    assert.notEqual(first, second);
    assert.match(first, /^skill_\d+_[0-9a-f]{8}$/);
    assert.match(second, /^skill_\d+_[0-9a-f]{8}$/);
  } finally {
    restoreClock();
  }
  log('id gerado do Node resiste a colisão no mesmo ms (skill_<ms>_<8 hex>)');

  for (const scenario of scenarios) {
    runScenario(scenario, binary);
  }
  await runWalScenario(binary);

  if (results.failed.length) {
    throw new Error(`${results.failed.length} cenário(s) falharam: ${results.failed.join(', ')}`);
  }
  log(`PASS ${results.passed} cenários de equivalência Node × Rust`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[sqlite-skills] FAIL: ${error?.message || error}`);
    process.exit(1);
  });
