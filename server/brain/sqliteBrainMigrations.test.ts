import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BRAIN_SQLITE_PRAGMAS, SCHEMA_MIGRATIONS, SQLITE_SCHEMA_DDL, SQLITE_SCHEMA_TABLES_DDL } from './models.ts';
import {
  BRAIN_MIGRATIONS,
  MIGRATION_LEDGER_TABLE,
  MigrationApplyError,
  MigrationBackupError,
  MigrationChecksumError,
  MigrationLedgerError,
  runBrainMigrations,
} from './migrations/index.ts';
import { tableColumns } from './migrations/inspect.ts';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function openDb(dbPath: string): DatabaseSync {
  return new DatabaseSync(dbPath);
}

function quickCheck(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
  return String(row?.quick_check || '').toLowerCase();
}

function ledgerRows(db: DatabaseSync): Array<{ version: number; name: string; checksum: string; mode: string }> {
  return db
    .prepare(`SELECT version, name, checksum, mode FROM ${MIGRATION_LEDGER_TABLE} ORDER BY version`)
    .all() as Array<{ version: number; name: string; checksum: string; mode: string }>;
}

function schemaSnapshot(db: DatabaseSync): unknown {
  const master = db
    .prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all();
  const tables = master
    .filter((row) => (row as { type: string }).type === 'table')
    .map((row) => String((row as { name: string }).name));
  const columns: Record<string, string[]> = {};
  for (const table of tables) {
    columns[table] = Array.from(tableColumns(db, table)).sort();
  }
  return { master, columns };
}

function count(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get() as { n?: number } | undefined;
  return Number(row?.n || 0);
}

test('banco novo aplica a cadeia completa, cria FTS/triggers e não gera backup', () => {
  const dir = makeTempDir('calmon-mig-new-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    const report = runBrainMigrations({ db, backupsDir });

    assert.deepEqual(
      report.applied,
      BRAIN_MIGRATIONS.map((migration) => migration.version)
    );
    assert.deepEqual(report.baseline, []);
    assert.equal(report.backupPath, null);
    assert.equal(fs.existsSync(backupsDir), false, 'banco novo não precisa de backup');

    const rows = ledgerRows(db);
    assert.equal(rows.length, BRAIN_MIGRATIONS.length);
    assert.ok(rows.every((row) => row.mode === 'applied'));

    for (const table of [
      'agent_references',
      'auth_users',
      'auth_sessions',
      'agent_runs',
      'chat_folders',
      'studio_project_chunks',
      'user_quotas',
    ]) {
      assert.ok(
        db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
        `tabela ${table} ausente`
      );
    }
    assert.ok(tableColumns(db, 'skills').has('blueprint_version'));
    assert.ok(tableColumns(db, 'provider_vault_keys').has('detected_models_json'));

    db.prepare("INSERT INTO chat_sessions (id, title, created_at, updated_at) VALUES ('s1', 't', 'now', 'now')").run();
    db.prepare(
      "INSERT INTO chat_messages (id, session_id, role, content, created_at) VALUES ('m1', 's1', 'user', 'olá mundo', 'now')"
    ).run();
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM chat_messages_fts WHERE chat_messages_fts MATCH 'mundo'"), 1);
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reexecução N vezes é idempotente (schema, ledger e linhas não mudam)', () => {
  const dir = makeTempDir('calmon-mig-idem-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    runBrainMigrations({ db, backupsDir });
    db.prepare("INSERT INTO skills (id, name, updated_at) VALUES ('sentinel', 'Sentinel', '2020')").run();
    const beforeLedger = ledgerRows(db);
    const beforeSchema = schemaSnapshot(db);

    for (let run = 0; run < 3; run += 1) {
      const report = runBrainMigrations({ db, backupsDir });
      assert.deepEqual(report.applied, []);
      assert.deepEqual(report.baseline, []);
      assert.equal(report.backupPath, null);
    }

    assert.deepEqual(ledgerRows(db), beforeLedger);
    assert.deepEqual(schemaSnapshot(db), beforeSchema);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM skills WHERE id = 'sentinel'"), 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checksum divergente no ledger falha com erro claro e não altera o banco', () => {
  const dir = makeTempDir('calmon-mig-checksum-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    runBrainMigrations({ db, backupsDir });
    const beforeLedger = ledgerRows(db);
    db.prepare(`UPDATE ${MIGRATION_LEDGER_TABLE} SET checksum = 'deadbeef' WHERE version = 3`).run();

    assert.throws(
      () => runBrainMigrations({ db, backupsDir }),
      (err: unknown) =>
        err instanceof MigrationChecksumError &&
        /Checksum divergente na migração v3/.test((err as Error).message) &&
        /003_durable_runs_channels/.test((err as Error).message)
    );

    const after = ledgerRows(db).filter((row) => row.version !== 3);
    assert.deepEqual(
      after,
      beforeLedger.filter((row) => row.version !== 3)
    );
    assert.equal(fs.existsSync(backupsDir), false, 'validação falha antes de qualquer backup/escrita');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('banco legado parcial: baseline por inspeção, migra o que falta, preserva sentinelas e faz backup antes', () => {
  const dir = makeTempDir('calmon-mig-legacy-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    // Simula um banco antigo: tabelas criadas antes das colunas aditivas.
    db.exec(`
      CREATE TABLE skills (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'system',
        domain TEXT NOT NULL DEFAULT 'geral', description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '', is_approved INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
      );
      CREATE TABLE chat_sessions (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'admin', title TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'standard', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    db.prepare(
      "INSERT INTO skills (id, name, instructions, updated_at) VALUES ('sentinel-skill', 'Sentinel', 'instruções antigas', '2020')"
    ).run();
    db.prepare(
      "INSERT INTO chat_sessions (id, title, created_at, updated_at) VALUES ('sentinel-session', 'Conversa antiga', 'now', 'now')"
    ).run();

    db.exec(SQLITE_SCHEMA_TABLES_DDL); // migração 1 já refletida no schema
    db.exec(SCHEMA_MIGRATIONS[1].sql); // auth (migração 2)
    db.exec('PRAGMA user_version = 2');
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    db.prepare("INSERT INTO schema_migrations VALUES (1, '001_composite_indices', '2026-01-01')").run();
    db.prepare("INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) VALUES ('sentinel-ns', '{\"x\":1}', 'now')")
      .run();
    db.prepare(
      "INSERT INTO auth_users (username, display_name, salt, password_hash, created_at, updated_at) VALUES ('admin', 'Admin', 's', 'h', 'now', 'now')"
    ).run();
    db.prepare(
      "INSERT INTO auth_sessions (session_id, username, created_at, expires_at) VALUES ('old-session', 'admin', 0, 0)"
    ).run();

    const report = runBrainMigrations({ db, backupsDir });

    assert.deepEqual(report.baseline, [1, 2, 8]);
    assert.deepEqual(report.applied, [3, 4, 5, 6, 7, 9, 10, 11, 12]);
    assert.equal(report.legacy.userVersion, 2);
    assert.deepEqual(report.legacy.schemaMigrations.map((row) => row.version), [1]);
    assert.ok(report.backupPath && fs.existsSync(report.backupPath));

    // Backup é o estado PRÉ-migração: tem a sentinela e ainda não tem agent_runs.
    const backup = openDb(report.backupPath as string);
    try {
      assert.equal(quickCheck(backup), 'ok');
      assert.equal(count(backup, "SELECT COUNT(*) AS n FROM skills WHERE id = 'sentinel-skill'"), 1);
      assert.equal(
        count(backup, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'"),
        0
      );
    } finally {
      backup.close();
    }

    // Dados sentinela preservados; colunas novas recebem defaults.
    const skill = db.prepare("SELECT * FROM skills WHERE id = 'sentinel-skill'").get() as Record<string, unknown>;
    assert.equal(skill.name, 'Sentinel');
    assert.equal(skill.instructions, 'instruções antigas');
    assert.equal(skill.version, '1.0.0');
    assert.equal(skill.blueprint_version, 0);
    const session = db.prepare("SELECT * FROM chat_sessions WHERE id = 'sentinel-session'").get() as Record<string, unknown>;
    assert.equal(session.title, 'Conversa antiga');
    assert.equal(session.pinned, 0);
    assert.equal(session.settings_json, '{}');
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM app_state_snapshots WHERE namespace = 'sentinel-ns'"), 1);
    // Migração 7 (retenção) rodou: sessão expirada em 1970 foi removida.
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM auth_sessions WHERE session_id = 'old-session'"), 0);

    const rows = ledgerRows(db);
    assert.deepEqual(
      rows.filter((row) => row.mode === 'baseline').map((row) => row.version),
      [1, 2, 8]
    );
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 2);

    const rerun = runBrainMigrations({ db, backupsDir });
    assert.deepEqual(rerun.applied, []);
    assert.deepEqual(rerun.baseline, []);
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fontes antigas reconhecidas: user_version=5 e schema_migrations v1–v2 não são reexecutados', () => {
  const dir = makeTempDir('calmon-mig-legacy-recognize-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    db.exec(SQLITE_SCHEMA_DDL);
    db.exec(SCHEMA_MIGRATIONS[1].sql);
    db.exec(SCHEMA_MIGRATIONS[2].sql);
    db.exec(SCHEMA_MIGRATIONS[3].sql);
    db.exec(SCHEMA_MIGRATIONS[4].sql);
    db.exec('PRAGMA user_version = 5');
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    db.prepare("INSERT INTO schema_migrations VALUES (1, '001_composite_indices', '2026-01-01')").run();
    db.prepare("INSERT INTO schema_migrations VALUES (2, '002_retention_cleanup_90d', '2026-01-01')").run();
    db.exec('CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at);');
    db.prepare(
      "INSERT INTO auth_users (username, display_name, salt, password_hash, created_at, updated_at) VALUES ('admin', 'Admin', 's', 'h', 'now', 'now')"
    ).run();
    const expiredAt = Date.now() - 200 * 24 * 60 * 60 * 1000;
    db.prepare(
      'INSERT INTO auth_sessions (session_id, username, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run('ancient-session', 'admin', expiredAt, expiredAt);

    const report = runBrainMigrations({ db, backupsDir });

    assert.equal(report.legacy.userVersion, 5);
    assert.deepEqual(report.legacy.schemaMigrations.map((row) => row.version), [1, 2]);
    // v11/v12 (escopo por dono) são posteriores a este banco legado e aplicam.
    assert.deepEqual(report.applied, [11, 12]);
    assert.deepEqual(
      report.baseline,
      BRAIN_MIGRATIONS.filter((migration) => migration.version <= 10).map((migration) => migration.version)
    );
    // v2 legado já tinha rodado: a sessão expirada NÃO é apagada de novo.
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM auth_sessions WHERE session_id = 'ancient-session'"), 1);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 5);
    assert.equal(
      count(db, "SELECT COUNT(*) AS n FROM schema_migrations"),
      2,
      'tabela legada permanece intacta'
    );
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ledger com versão desconhecida (banco de app mais novo) falha sem panic', () => {
  const dir = makeTempDir('calmon-mig-future-');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    runBrainMigrations({ db, backupsDir: path.join(dir, 'backups') });
    db.prepare(
      `INSERT INTO ${MIGRATION_LEDGER_TABLE} (version, name, checksum, mode, applied_at) VALUES (999, 'futuro', 'x', 'applied', 'now')`
    ).run();
    assert.throws(
      () => runBrainMigrations({ db, backupsDir: path.join(dir, 'backups') }),
      (err: unknown) => err instanceof MigrationLedgerError && /v999/.test((err as Error).message)
    );
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('falha no meio de uma migração faz rollback e não registra a versão', () => {
  const dir = makeTempDir('calmon-mig-rollback-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    db.exec(SQLITE_SCHEMA_TABLES_DDL);
    db.exec(SCHEMA_MIGRATIONS[1].sql);
    // Tabela agent_runs antiga/incompleta: o índice da migração v3 falha.
    db.exec('CREATE TABLE agent_runs (id TEXT PRIMARY KEY)');
    db.exec('PRAGMA user_version = 2');
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    db.prepare("INSERT INTO schema_migrations VALUES (1, '001_composite_indices', '2026-01-01')").run();

    assert.throws(
      () => runBrainMigrations({ db, backupsDir }),
      (err: unknown) =>
        err instanceof MigrationApplyError && /Migração v3 \(003_durable_runs_channels\) falhou/.test((err as Error).message)
    );

    // Rollback: tabelas criadas antes do índice que falhou não ficaram.
    assert.equal(
      count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_run_steps'"),
      0
    );
    const versions = ledgerRows(db).map((row) => row.version);
    assert.ok(!versions.includes(3) && !versions.includes(7), `ledger não deveria ter v3/v7: ${versions.join(',')}`);
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('falha ao criar backup aborta a migração antes de qualquer escrita de schema', () => {
  const dir = makeTempDir('calmon-mig-backup-fail-');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    db.exec(SQLITE_SCHEMA_TABLES_DDL);
    db.exec('PRAGMA user_version = 2');
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'não é diretório');

    assert.throws(
      () => runBrainMigrations({ db, backupsDir: path.join(blocker, 'backups') }),
      (err: unknown) => err instanceof MigrationBackupError && /backup/i.test((err as Error).message)
    );

    assert.equal(ledgerRows(db).length, 0);
    assert.equal(
      count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'"),
      0
    );
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store real usa o ledger único e reabrir não reaplica nada', () => {
  const dir = makeTempDir('calmon-mig-store-');
  try {
    const store = createLocalSqliteBrainStore({ dataDir: dir });
    const db = openDb(store.dbPath);
    try {
      assert.equal(ledgerRows(db).length, BRAIN_MIGRATIONS.length);
    } finally {
      db.close();
    }
    store.close();

    const reopened = createLocalSqliteBrainStore({ dataDir: dir });
    const db2 = openDb(reopened.dbPath);
    try {
      const rows = ledgerRows(db2);
      assert.equal(rows.length, BRAIN_MIGRATIONS.length);
      assert.ok(rows.every((row) => row.mode === 'applied'));
      assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 0);
    } finally {
      db2.close();
      reopened.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migração de escopo por dono: colunas aditivas, legado no admin e reexecução idempotente', () => {
  const dir = makeTempDir('calmon-mig-owner-scope-');
  const backupsDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'brain.db'));
  try {
    db.exec(BRAIN_SQLITE_PRAGMAS);
    db.exec(SQLITE_SCHEMA_TABLES_DDL);
    db.prepare(
      "INSERT INTO agent_conversation_history (agent_role, session_id, role, content, created_at) VALUES ('english_tutor', 'default', 'user', 'legado', 'now')"
    ).run();
    db.prepare(
      `INSERT INTO agent_workspaces (slug, name, description, storage_subdir, db_filename, is_active, created_at, updated_at)
       VALUES ('default', 'Perfil Principal', '', 'workspaces/default', 'state.db', 1, 'now', 'now')`
    ).run();

    runBrainMigrations({ db, backupsDir });

    assert.ok(tableColumns(db, 'agent_conversation_history').has('owner_user_id'));
    assert.ok(tableColumns(db, 'agent_workspaces').has('owner_user_id'));
    assert.equal(
      count(db, "SELECT COUNT(*) AS n FROM agent_conversation_history WHERE owner_user_id = 'admin'"),
      1
    );
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM agent_workspaces WHERE owner_user_id = 'admin'"), 1);

    const before = ledgerRows(db);
    const rerun = runBrainMigrations({ db, backupsDir });
    assert.deepEqual(rerun.applied, []);
    assert.deepEqual(ledgerRows(db), before);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM agent_conversation_history"), 1);
    assert.equal(quickCheck(db), 'ok');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DDL completo é a soma de PRAGMAs + DDL congelado e o registro é imutável/ordenado', () => {
  assert.equal(SQLITE_SCHEMA_DDL, `${BRAIN_SQLITE_PRAGMAS}${SQLITE_SCHEMA_TABLES_DDL}`);
  assert.ok(Object.isFrozen(BRAIN_MIGRATIONS));
  for (const migration of BRAIN_MIGRATIONS) assert.ok(Object.isFrozen(migration));
  assert.deepEqual(
    BRAIN_MIGRATIONS.map((migration) => migration.version),
    Array.from({ length: BRAIN_MIGRATIONS.length }, (_, index) => index + 1)
  );
  assert.equal(new Set(BRAIN_MIGRATIONS.map((migration) => migration.checksum)).size, BRAIN_MIGRATIONS.length);
});
