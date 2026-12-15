#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `models` (Lote Q da Fase 4).
 *
 * A única leitura SQLite migrada é `GET /api/v1/models/vault`: metadados do
 * cofre (`provider_vault_keys`), sem decifrar a chave. Para cada dono:
 *  1. cria um banco temporário com o SCHEMA REAL (`SQLITE_SCHEMA_DDL`) e semeia
 *     casos de borda (default, ordem por updated_at, string vazia → null,
 *     inativos, dois donos, provedor desconhecido, Unicode);
 *  2. copia o banco para o lado Rust;
 *  3. roda a MESMA consulta no Node (`store.listProviderVaultKeys`) e no Rust
 *     (example `models-equivalence`, conexão READ-ONLY);
 *  4. compara as linhas e prova (sha256) que o Rust não modificou a cópia.
 *
 * Nada é normalizado: os timestamps são semeados explicitamente.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';
const T4 = '2026-01-04T00:00:00.000Z';

const log = (message) => console.log(`[contract:sqlite:models] ${message}`);

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureRustBinary() {
  log('cargo build -p calmon-storage --example models-equivalence');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'models-equivalence'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'models-equivalence.exe' : 'models-equivalence';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Schema real + linhas de borda do cofre (timestamps explícitos). */
function seedDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(SQLITE_SCHEMA_DDL);
    const insert = db.prepare(
      `INSERT INTO provider_vault_keys
         (id, owner_user_id, provider, label, encrypted_api_key, masked_key,
          base_url, default_model, detected_models_json, enabled_models_json,
          is_active, is_default, last_tested_at, last_test_status, last_test_message,
          last_latency_ms, last_status_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of [
      // Default primeiro, mesmo com updated_at mais antigo.
      ['session_openai', 'admin', 'openai', 'OpenAI · principal', 'cifrado', 'sk-***1',
        'https://api.openai.com/v1', 'gpt-4o-mini', 1, 1, null, 'ok', 'conectado', 120, 200, T1, T4],
      // String vazia em last_tested_at vira null no Node.
      ['session_groq', 'admin', 'groq', 'Groq', 'cifrado', 'gsk_***2',
        '', '', 1, 0, '', null, null, null, null, T1, T3],
      // Inativo, sem default, provedor desconhecido e Unicode.
      ['session_custom', 'admin', 'desconhecido', 'Endpoint ção · São Paulo', 'cifrado', 'sk-***3',
        'https://llm.local/v1', 'modelo-ç', 0, 0, T2, 'error', 'falha de conexão', null, null, T1, T2],
      // Outro dono: nunca aparece para o admin.
      ['session_ana', 'ana', 'openai', 'Da Ana', 'cifrado', 'sk-***4',
        'https://api.openai.com/v1', 'gpt-4o-mini', 1, 1, null, null, null, null, null, T1, T4],
    ]) {
      insert.run(...row);
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
}

/** Projeção idêntica à que o exemplo Rust imprime. */
function subset(key) {
  return {
    key_id: key.key_id,
    owner_user_id: key.owner_user_id,
    provider: key.provider,
    label: key.label,
    masked_key: key.masked_key,
    base_url: key.base_url,
    default_model: key.default_model,
    is_active: key.is_active,
    is_default: key.is_default,
    last_tested_at: key.last_tested_at,
    last_test_status: key.last_test_status,
    last_test_message: key.last_test_message,
  };
}

function nodeRows(dataDir, owner) {
  const store = createLocalSqliteBrainStore({
    dataDir,
    dbFilename: 'brain.db',
    brainName: 'Equivalência models',
    assistantName: 'calmon',
  });
  try {
    return store.listProviderVaultKeys(owner).map(subset);
  } finally {
    store.close();
  }
}

function rustRows(binary, dbPath, owner) {
  const before = sha256(dbPath);
  const run = spawnSync(binary, ['--db', dbPath, '--owner', owner], { encoding: 'utf8' });
  assert.equal(run.status, 0, `models-equivalence falhou: ${run.stderr}`);
  assert.equal(sha256(dbPath), before, 'a leitura Rust não pode modificar a cópia do banco');
  return JSON.parse(run.stdout.trim());
}

function main() {
  const binary = ensureRustBinary();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-sqlite-models-'));
  try {
    const nodeDir = path.join(work, 'node');
    const rustDir = path.join(work, 'rust');
    fs.mkdirSync(nodeDir);
    fs.mkdirSync(rustDir);
    seedDatabase(path.join(nodeDir, 'brain.db'));
    fs.copyFileSync(path.join(nodeDir, 'brain.db'), path.join(rustDir, 'brain.db'));

    let scenarios = 0;
    for (const owner of ['admin', 'ana', 'ninguem']) {
      const node = nodeRows(nodeDir, owner);
      const rust = rustRows(binary, path.join(rustDir, 'brain.db'), owner);
      assert.deepEqual(rust, node, `linhas divergentes para o dono ${owner}`);
      scenarios += 1;
    }

    // Ordem provada explicitamente no cenário principal.
    const admin = nodeRows(nodeDir, 'admin');
    assert.deepEqual(
      admin.map((row) => row.key_id),
      ['session_openai', 'session_groq', 'session_custom'],
      'is_default DESC, updated_at DESC'
    );
    assert.equal(admin[1].last_tested_at, null, 'string vazia vira null');
    assert.equal(admin[2].is_active, false);
    assert.equal(admin[2].label, 'Endpoint ção · São Paulo');
    assert.deepEqual(nodeRows(nodeDir, 'ninguem'), []);

    log(`PASS ${scenarios} cenários (admin/ana/ninguem) · cópia Rust intacta (sha256)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`[contract:sqlite:models] FAIL: ${error?.message || error}`);
  process.exit(1);
}
