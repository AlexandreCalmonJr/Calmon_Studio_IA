#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `brain` (Fase 4/5, Lote T).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e deixa o store semear identidade, perfis padrão e servidores MCP nativos;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (métodos do store usados pelas
 *     rotas migradas de `brainRouter.ts`/`brainProfilesRepo.ts`/
 *     `workspaceMcpRepo.ts`) e no Rust (example `brain-equivalence`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `brain_identity`, `brain_profiles`, `mcp_servers`, `mcp_tool_logs` e
 *     `audit_logs` (+ `quick_check` e `foreign_key_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - timestamps ISO-8601 de `nowIso()`/`Date.now()` → `<ts>`;
 *  - ids gerados `brain_<ms base36>_<hex>`, `mcp_<...>`, `aud_<...>` e
 *    `mcplog_<...>` → `<brain-id>`/`<mcp-id>`/`<audit-id>`/`<mcplog-id>`;
 *  - listas ordenadas por campo estável (nome do perfil/servidor, ação+detail
 *    da auditoria) por causa de empates no mesmo milissegundo.
 * Todo o resto é comparado exato.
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

const log = (message) => console.log(`[sqlite-brain] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example brain-equivalence --features test-writable');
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
      'brain-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'brain-equivalence.exe' : 'brain-equivalence';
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
    brainName: 'Equivalência Node × Rust brain',
    assistantName: 'calmon',
  });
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
// Espelho das rotas migradas de brainRouter.ts.
// ---------------------------------------------------------------------------

function runNodeOp(session, op) {
  const { store, db } = session;
  switch (op.op) {
    case 'listProfiles':
      return store.listBrainProfiles();
    case 'addProfile':
      return store.addBrainProfile(op.input);
    case 'deleteProfile':
      return store.deleteBrainProfile(op.id);
    case 'updateIdentity':
      return store.updateIdentity(op.patch);
    case 'listMcpServers':
      return { servers: store.listMcpServers(), logs: store.listMcpToolLogs(25) };
    case 'addMcpServer':
      return { created: store.addMcpServer(op.input), servers: store.listMcpServers() };
    case 'toggleMcpApproval':
      return {
        server: store.toggleMcpServerApproval(op.id, op.approved),
        servers: store.listMcpServers(),
      };
    case 'deleteMcpServer':
      store.deleteMcpServer(op.id);
      return null;
    case 'quickCheck':
      return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0];
    case 'foreignKeyCheck':
      return db.prepare('PRAGMA foreign_key_check').all().length;
    default:
      throw new Error(`operação Node não suportada: ${op.op}`);
  }
}

function nodeResult(op, fn) {
  try {
    return { op: op.op, ok: true, result: plain(fn()) };
  } catch (error) {
    const message = String(error?.message || error);
    const kind = /Informe |Endereço|Use apenas|Não inclua|reservado|Servidores externos|não encontrado|não pode ser removido|não podem ser removidos|operadores de shell/.test(
      message
    )
      ? 'validation'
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
  const db = openDatabase(file, true);
  try {
    const all = (sql) => db.prepare(sql).all().map(plain);
    return {
      identity: all('SELECT * FROM brain_identity ORDER BY id'),
      profiles: all('SELECT * FROM brain_profiles ORDER BY name, id'),
      servers: all('SELECT * FROM mcp_servers ORDER BY name, id'),
      logs: all('SELECT * FROM mcp_tool_logs ORDER BY server_name, tool_name, status'),
      audits: all(
        'SELECT id, action, actor, resource, detail, created_at FROM audit_logs ORDER BY action, detail'
      ),
      quick_check: Object.values(db.prepare('PRAGMA quick_check(1)').get())[0],
      foreign_key_check: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const GENERATED_ID = /^(brain|mcp|aud|mcplog)_[a-z0-9]+_[0-9a-f]+$/;

function sortLists(value) {
  if (Array.isArray(value)) return value.map(sortLists);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = sortLists(item);
    if (Array.isArray(out.profiles)) {
      out.profiles = [...out.profiles].sort((a, b) => String(a?.name).localeCompare(String(b?.name)));
    }
    if (Array.isArray(out.servers)) {
      out.servers = [...out.servers].sort((a, b) => String(a?.name).localeCompare(String(b?.name)));
    }
    if (Array.isArray(out.logs)) {
      out.logs = [...out.logs].sort((a, b) => String(a?.id).localeCompare(String(b?.id)));
    }
    return out;
  }
  return value;
}

function normalize(value) {
  if (typeof value === 'string') {
    if (ISO_TIMESTAMP.test(value)) return '<ts>';
    const id = GENERATED_ID.exec(value);
    if (id) return `<${id[1]}-id>`;
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = normalize(item);
    return sortLists(out);
  }
  return value;
}

function runScenario(scenario, binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-brain-eq-'));
  const nodeFile = path.join(dir, 'node', 'brain.db');
  const rustFile = path.join(dir, 'rust', 'brain.db');
  try {
    createSchemaDb(nodeFile);
    // O boot do store semeia identidade, perfis padrão e MCP nativos.
    openStore(nodeFile).close();
    if (scenario.seed) {
      const db = openDatabase(nodeFile);
      try {
        scenario.seed(db);
      } finally {
        db.close();
      }
    }
    copyDatabase(nodeFile, rustFile);

    const store = openStore(nodeFile);
    const db = openDatabase(nodeFile);
    let nodeResults;
    try {
      nodeResults = runNodeOps({ store, db }, scenario.ops);
    } finally {
      db.close();
      store.close();
    }
    const rustResults = runRust(binary, rustFile, scenario.ops, dir);

    assert.deepEqual(
      normalize(rustResults),
      normalize(nodeResults),
      `${scenario.name}: resultados das operações divergem`
    );
    assert.deepEqual(
      normalize(dumpTables(rustFile)),
      normalize(dumpTables(nodeFile)),
      `${scenario.name}: estado final do banco diverge`
    );
    return scenario.ops.length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SCENARIOS = [
  {
    name: 'perfis e identidade',
    ops: [
      { op: 'listProfiles' },
      { op: 'updateIdentity', patch: { name: '  Cérebro Equivalência  ', assistant_name: '  ' } },
      { op: 'updateIdentity', patch: { name: '  ' } },
      {
        op: 'addProfile',
        input: { name: 'Remoto', baseUrl: 'http://localhost:4444/', mode: 'cloud' },
      },
      { op: 'listProfiles' },
      { op: 'deleteProfile', id: 'brain_docker_home' },
      { op: 'deleteProfile', id: 'brain_docker_home' },
      { op: 'deleteProfile', id: 'brain_local_primary' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'MCP',
    seed: (db) =>
      db
        .prepare(
          `INSERT INTO mcp_servers (id, name, transport, endpoint, description, is_approved, is_builtin, status, tools_json, last_checked_at, created_at, updated_at)
           VALUES ('mcp_seed_extra', 'MCP Semeado', 'stdio', 'node seed.js', '', 0, 0, 'standby', '[]', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
        )
        .run(),
    ops: [
      { op: 'listMcpServers' },
      { op: 'addMcpServer', input: { name: 'MCP Stdio', transport: 'stdio', endpoint: 'node mcp.js' } },
      {
        op: 'addMcpServer',
        input: { name: 'MCP HTTP', transport: 'http', endpoint: 'http://localhost:5555/' },
      },
      { op: 'addMcpServer', input: { name: 'x', transport: 'stdio', endpoint: 'node x.js' } },
      { op: 'addMcpServer', input: { name: 'MCP Shell', transport: 'stdio', endpoint: 'bash; rm -rf /' } },
      { op: 'toggleMcpApproval', id: 'mcp_seed_extra', approved: true },
      { op: 'toggleMcpApproval', id: 'mcp_nao_existe', approved: true },
      { op: 'deleteMcpServer', id: 'mcp_seed_extra' },
      { op: 'deleteMcpServer', id: 'mcp_calmon_memory' },
      { op: 'deleteMcpServer', id: 'mcp_seed_extra' },
      { op: 'listMcpServers' },
      { op: 'quickCheck' },
      { op: 'foreignKeyCheck' },
    ],
  },
  {
    name: 'validações',
    ops: [
      { op: 'addProfile', input: { name: 'x', baseUrl: 'http://localhost:1' } },
      { op: 'addProfile', input: { name: 'Remoto', baseUrl: 'http://example.com' } },
      { op: 'addProfile', input: { name: 'Meta', baseUrl: 'http://169.254.169.254' } },
      { op: 'addProfile', input: { name: 'Cred', baseUrl: 'http://user:pass@localhost:3000' } },
      { op: 'addProfile', input: { name: 'Ftp', baseUrl: 'ftp://localhost' } },
      { op: 'addProfile', input: { name: 'Vazio', baseUrl: '' } },
      { op: 'addProfile', input: { name: 'Inválido', baseUrl: 'nao-e-url' } },
      { op: 'listProfiles' },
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
