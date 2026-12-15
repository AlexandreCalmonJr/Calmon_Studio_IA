#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `voice` (Fase 4/5, Lote R).
 *
 * Para cada cenário:
 *  1. cria um banco temporário com o SCHEMA REAL do Node (`SQLITE_SCHEMA_DDL`)
 *     e semeia `push_bridge_config` + `paired_devices` com o store Node;
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA lista de operações no Node (merge de `PUT /push/config` com
 *     `validateSafeExternalUrl` + `saveStateNamespace`, e `revokePairedDevice`)
 *     e no Rust (example `voice-equivalence`, feature `test-writable`);
 *  4. compara (a) os resultados das operações e (b) o dump canônico de
 *     `app_state_snapshots`/`paired_devices` (+ `quick_check`).
 *
 * Normalização declarada (campos voláteis):
 *  - `updated_at` do snapshot e `revoked_at` dos dispositivos (relógios
 *    diferentes) → `<ts>`;
 *  - nada mais: o payload mesclado e o `deleted` são comparados exato.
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
import { validateSafeExternalUrl } from '../../server/security/serverHardening.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';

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

const log = (message) => console.log(`[sqlite-voice] ${message}`);

const PUSH_CONFIG = {
  web_push_enabled: true,
  telegram_enabled: false,
  telegram_chat_id: '',
  telegram_bot_token: '123456789:segredo',
  webhook_url: 'https://example.com/inicial',
  channels: {
    task_completed: true,
    assistant_message: true,
    sentinel_alert: true,
    approval_required: true,
  },
};

const PAIRED_DEVICES = [
  {
    id: 'dev_android_1',
    name: 'Celular Android',
    platform: 'android',
    model: 'Pixel',
    os_version: 'Android 15',
    status: 'online',
    token_hint: 'ks_1234••••abcd',
    paired_at: T1,
    last_seen: T1,
  },
  {
    id: 'dev_android_2',
    name: 'Tablet Android',
    platform: 'android',
    model: 'Tab',
    os_version: 'Android 14',
    status: 'offline',
    token_hint: 'ks_5678••••efgh',
    paired_at: T2,
    last_seen: T2,
  },
];

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build --example voice-equivalence --features test-writable');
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
      'voice-equivalence',
    ],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'voice-equivalence.exe' : 'voice-equivalence';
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
    brainName: 'Equivalência Node × Rust voice',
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
    store.saveStateNamespace('push_bridge_config', PUSH_CONFIG);
    for (const device of PAIRED_DEVICES) store.savePairedDevice(device);
    store.revokePairedDevice('dev_android_2');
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
// Espelho do corpo de PUT /push/config (voiceCompanionRouter.ts:358-397).
// ---------------------------------------------------------------------------

function mergePushConfig(current, patch) {
  const next = { ...current };
  if (typeof patch?.web_push_enabled === 'boolean') next.web_push_enabled = patch.web_push_enabled;
  if (typeof patch?.telegram_enabled === 'boolean') next.telegram_enabled = patch.telegram_enabled;
  if (typeof patch?.telegram_chat_id === 'string') {
    next.telegram_chat_id = patch.telegram_chat_id.trim().slice(0, 64);
  }
  if (typeof patch?.telegram_bot_token === 'string' && patch.telegram_bot_token.trim()) {
    next.telegram_bot_token = patch.telegram_bot_token.trim().slice(0, 160);
  }
  if (typeof patch?.webhook_url === 'string') {
    const candidateUrl = patch.webhook_url.trim().slice(0, 240);
    if (candidateUrl) {
      const urlCheck = validateSafeExternalUrl(candidateUrl);
      if (!urlCheck.valid) return { error: 'validation' };
    }
    next.webhook_url = candidateUrl;
  }
  if (patch?.channels && typeof patch.channels === 'object') {
    for (const key of ['task_completed', 'assistant_message', 'sentinel_alert', 'approval_required']) {
      if (typeof patch.channels[key] === 'boolean') next.channels[key] = patch.channels[key];
    }
  }
  return { value: next };
}

function runNodeOp(store, op) {
  switch (op.op) {
    case 'updatePushConfig': {
      // O merge do Express muta `serverState.pushBridgeConfig.channels` no
      // lugar; aqui a entrada é clonada para cada operação ser independente.
      const merged = mergePushConfig(plain(op.current), op.patch);
      if (merged.error) throw new Error('validation');
      store.saveStateNamespace('push_bridge_config', merged.value);
      return plain(merged.value);
    }
    case 'revokeDevice':
      return store.revokePairedDevice(op.id);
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
      return { op: op.op, ok: false, error: { kind: error?.message === 'validation' ? 'validation' : 'sql' } };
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
    const devices = db
      .prepare('SELECT id, name, platform, model, os_version, status, token_hint, paired_at, last_seen, revoked_at FROM paired_devices ORDER BY id')
      .all();
    return {
      snapshots,
      devices,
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-voice-eq-'));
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
    name: 'push config: merge válido, inválido, limpeza e tipos errados',
    ops: [
      {
        op: 'updatePushConfig',
        current: PUSH_CONFIG,
        patch: {
          web_push_enabled: false,
          telegram_enabled: true,
          telegram_chat_id: '  42  ',
          telegram_bot_token: '  abc  ',
          webhook_url: 'https://example.com/novo',
          channels: { task_completed: false, bogus: true },
        },
      },
      {
        op: 'updatePushConfig',
        current: PUSH_CONFIG,
        patch: { webhook_url: 'http://127.0.0.1/hook', web_push_enabled: false },
      },
      {
        op: 'updatePushConfig',
        current: PUSH_CONFIG,
        patch: { webhook_url: '   ' },
      },
      {
        op: 'updatePushConfig',
        current: PUSH_CONFIG,
        patch: {
          telegram_chat_id: 'x'.repeat(70),
          telegram_bot_token: 'y'.repeat(170),
          webhook_url: `https://example.com/${'z'.repeat(260)}`,
          channels: { sentinel_alert: false, approval_required: 'nao-booleano' },
        },
      },
      {
        op: 'updatePushConfig',
        current: PUSH_CONFIG,
        patch: { webhook_url: 'http://10.1.2.3/hook' },
      },
      { op: 'quickCheck' },
    ],
  },
  {
    name: 'dispositivos: revogação existente, repetida e desconhecida',
    ops: [
      { op: 'revokeDevice', id: 'dev_android_1' },
      { op: 'revokeDevice', id: 'dev_android_1' },
      { op: 'revokeDevice', id: 'dev_android_2' },
      { op: 'revokeDevice', id: 'dev_inexistente' },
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
