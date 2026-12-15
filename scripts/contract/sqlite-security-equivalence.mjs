#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `security` (Fase 4/5, Lote P).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `security_flags`/`permissions_matrix`/`sentinel_incidents`
 *     (+ uma linha pré-existente de `audit_logs`) com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (lógica das 3 escritas migradas
 *     de `securityRouter.ts`: `persistSecurity` + `recordAuditEntry`) e no Rust
 *     (example `security-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots` e `audit_logs` (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()`/`Date.now()` (o relógio dos dois lados
 *    nunca é o mesmo) → `<ts>`;
 *  - ids de auditoria `aud_<ms base36>_<hex>` não entram no dump (o id é
 *    volátil; a linha é comparada por action/actor/resource/detail).
 * Todo o resto (payload dos snapshots, modo/escopo/capabilities da regra) é
 * comparado exato.
 *
 * Divergência declarada: `folder_scope.slice(0, 64)` é fatiado em unidades
 * UTF-16 no Node; o `js_slice` do Rust descarta o par substituto partido (o JS
 * manteria o high surrogate isolado). O cenário usa apenas cortes que não
 * partem par substituto.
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

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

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

const log = (message) => console.log(`[sqlite-security] ${message}`);

const FLAGS = {
  networkIsolated: false,
  killSwitchActive: false,
  vaultLocked: true,
  piiShieldEnabled: true,
  quarantinedAgents: ['agente_x'],
  onboardingCompleted: false,
  brainAutoDistill: true,
};

const MATRIX = [
  {
    agent_role: 'coding_agent',
    agent_name: 'Engenheiro de Código',
    proper_name: 'Dante',
    mode: 'ask_approval',
    folder_scope: 'workspace/src',
    capabilities: {
      read: true,
      create: true,
      modify_diff: true,
      run_terminal: true,
      network: false,
      integrations: true,
    },
    updated_at: T1,
  },
  {
    agent_role: 'security_auditor',
    agent_name: 'Agente Sentinela & Auditora',
    proper_name: 'Kira',
    mode: 'autonomous',
    folder_scope: '.env & Segredos',
    capabilities: {
      read: true,
      create: false,
      modify_diff: true,
      run_terminal: true,
      network: true,
      integrations: true,
    },
    updated_at: T1,
  },
];

const INCIDENTS = [
  { id: 'inc_1', severity: 'high', title: 'Seed', status: 'open', created_at: T1 },
  { id: 'inc_2', severity: 'medium', title: 'Seed 2', status: 'mitigated', created_at: T2 },
];

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example security-equivalence --features test-writable');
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
      'security-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'security-equivalence.exe' : 'security-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function openDatabase(file, readOnly = false) {
  const db = readOnly ? new DatabaseSync(file, { readOnly: true }) : new DatabaseSync(file);
  if (!readOnly) db.exec(PRAGMAS);
  return db;
}

function openStore(dbFile) {
  return createLocalSqliteBrainStore({
    dataDir: path.dirname(dbFile),
    dbFilename: path.basename(dbFile),
    brainName: 'Equivalência Node × Rust security',
    assistantName: 'calmon',
  });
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

function seedDatabase(dbFile) {
  const store = openStore(dbFile);
  try {
    store.saveStateNamespace('security_flags', FLAGS);
    store.saveStateNamespace('permissions_matrix', MATRIX);
    store.saveStateNamespace('sentinel_incidents', INCIDENTS);
    store.appendAuditLog({
      action: 'seed.pre_existente',
      actor: 'sistema',
      resource: 'seed',
      detail: 'linha anterior à equivalência',
    });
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

// ---------------------------------------------------------------------------
// Espelho da lógica das 3 escritas migradas (securityRouter.ts).
// ---------------------------------------------------------------------------

function runNodeOp(store, op) {
  switch (op.op) {
    case 'setNetworkIsolation': {
      const flags = { ...op.flags, networkIsolated: Boolean(op.isolated) };
      store.saveStateNamespace('security_flags', flags);
      return { isolated: flags.networkIsolated };
    }
    case 'applyPolicy': {
      const flags = { ...op.flags };
      if (op.templateId === 'secret-guard') flags.vaultLocked = true;
      store.saveStateNamespace('security_flags', flags);
      store.appendAuditLog({
        action: 'security.apply_policy',
        actor: op.actor,
        resource: `${op.projectId}:${op.templateId}`,
        detail: `Política "${op.templateId}" aplicada ao projeto "${op.projectId}".`,
      });
      return {
        status: 'applied',
        project_id: op.projectId,
        template_id: op.templateId,
        applied_at: op.now,
      };
    }
    case 'updateMatrix': {
      const matrix = JSON.parse(JSON.stringify(op.matrix));
      const rule = matrix.find((entry) => entry.agent_role === op.agentRole);
      if (!rule) return null;
      const body = op.body || {};
      const validModes = ['read_only', 'ask_approval', 'autonomous', 'blocked'];
      if (typeof body.mode === 'string' && validModes.includes(body.mode)) {
        rule.mode = body.mode;
      }
      if (typeof body.folder_scope === 'string' && body.folder_scope.trim()) {
        rule.folder_scope = body.folder_scope.trim().slice(0, 64);
      }
      if (body.capabilities && typeof body.capabilities === 'object') {
        for (const act of ['read', 'create', 'modify_diff', 'run_terminal', 'network', 'integrations']) {
          if (typeof body.capabilities[act] === 'boolean') {
            rule.capabilities[act] = body.capabilities[act];
          }
        }
      }
      rule.updated_at = op.now;
      store.saveStateNamespace('permissions_matrix', matrix);
      store.appendAuditLog({
        action: 'security.update_permission_matrix',
        actor: op.actor,
        resource: `${rule.proper_name} (${rule.folder_scope})`,
        detail: `Modo atualizado para ${rule.mode}`,
      });
      return rule;
    }
    case 'quickCheck':
      return 'ok';
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function runNodeOps(store, ops) {
  return ops.map((op) => {
    try {
      return { op: op.op, ok: true, result: plain(runNodeOp(store, op)) };
    } catch (error) {
      return { op: op.op, ok: false, error: { kind: 'sql' } };
    }
  });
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
  const db = openDatabase(file, true);
  try {
    const snapshots = db
      .prepare('SELECT namespace, payload_json, updated_at FROM app_state_snapshots ORDER BY namespace')
      .all()
      .map((row) => ({
        namespace: row.namespace,
        payload: JSON.parse(row.payload_json),
        updated_at: row.updated_at,
      }));
    const audits = db
      .prepare('SELECT action, actor, resource, detail, created_at FROM audit_logs ORDER BY action, resource, detail')
      .all();
    return {
      snapshots,
      audits,
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalize(value) {
  if (typeof value === 'string') {
    return ISO_TIMESTAMP.test(value) ? '<ts>' : value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-security-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    seedDatabase(nodeFile);
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    let nodeResults;
    try {
      nodeResults = runNodeOps(store, scenario.ops);
    } finally {
      store.close();
    }
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(normalize(rustResults), normalize(nodeResults), 'resultados das operações divergem');
    assert.deepEqual(normalize(dumpTables(rustFile)), normalize(dumpTables(nodeFile)), 'estado final do banco diverge');
    return scenario.ops.length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SCENARIOS = [
  {
    name: 'flags: isolamento de rede e aplicação de políticas',
    ops: [
      { op: 'setNetworkIsolation', flags: FLAGS, isolated: true, now: T1 },
      { op: 'setNetworkIsolation', flags: { ...FLAGS, vaultLocked: false }, isolated: false, now: T2 },
      { op: 'applyPolicy', flags: FLAGS, projectId: 'proj', templateId: 'strict-csp', actor: 'ana', now: T1 },
      {
        op: 'applyPolicy',
        flags: { ...FLAGS, vaultLocked: false },
        projectId: 'proj',
        templateId: 'secret-guard',
        actor: 'ana',
        now: T2,
      },
      { op: 'applyPolicy', flags: FLAGS, projectId: '', templateId: 'x', actor: '', now: T3 },
      { op: 'quickCheck' },
    ],
  },
  {
    name: 'matriz: campos aceitos, inválidos, capabilities e papel desconhecido',
    ops: [
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'coding_agent',
        body: {
          mode: 'blocked',
          folder_scope: '  workspace/outra  ',
          capabilities: { read: false, network: true, bogus: true },
        },
        actor: 'ana',
        now: T1,
      },
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'coding_agent',
        body: { mode: 'root', folder_scope: '   ' },
        actor: 'ana',
        now: T2,
      },
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'coding_agent',
        body: { capabilities: { run_terminal: false, read: 'nao-booleano' } },
        actor: 'ana',
        now: T3,
      },
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'security_auditor',
        body: { mode: 'read_only', folder_scope: 'área/ção' },
        actor: 'kira',
        now: T1,
      },
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'coding_agent',
        body: { folder_scope: `${'x'.repeat(60)}😀` },
        actor: 'ana',
        now: T2,
      },
      {
        op: 'updateMatrix',
        matrix: MATRIX,
        agentRole: 'fantasma',
        body: { mode: 'blocked' },
        actor: 'ana',
        now: T3,
      },
      { op: 'quickCheck' },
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
