import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';
import { queryAllAsync, runQuickCheckAsync } from './sqliteAsyncWorker.ts';

test('sqliteAsyncWorker runs quick_check and parameterized queries off the main thread', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-sqlite-worker-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  try {
    store.appendAuditLog({ action: 'worker.test', actor: 'tester', resource: 'res1', detail: 'ok' });

    const quick = await runQuickCheckAsync(store.dbPath);
    assert.equal(quick.integrity.toLowerCase(), 'ok');
    assert.equal(quick.journalMode, 'wal');

    const { rows } = await queryAllAsync<{ action: string; actor: string }>(
      store.dbPath,
      'SELECT action, actor FROM audit_logs WHERE actor = ? LIMIT 5',
      ['tester'],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'worker.test');

    const health = await store.getDatabaseHealthAsync();
    assert.equal(health.ok, true);

    const backup = await store.createSqliteBackupAsync();
    assert.equal(fs.existsSync(backup.path), true);
    assert.ok(backup.size_bytes > 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getDatabaseHealth and getTableStats cache within TTL and refresh on invalidateDiagnosticsCache()', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-sqlite-cache-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  try {
    const h1 = store.getDatabaseHealth();
    const h2 = store.getDatabaseHealth();
    assert.strictEqual(h1, h2);

    const s1 = store.getTableStats();
    const s2 = store.getTableStats();
    assert.strictEqual(s1, s2);

    store.invalidateDiagnosticsCache();
    const h3 = store.getDatabaseHealth();
    assert.notStrictEqual(h1, h3);
    assert.equal(h3.ok, true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

