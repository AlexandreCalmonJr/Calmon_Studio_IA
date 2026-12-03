import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';
import { OfflineBrainEngine } from './offlineBrainEngine.ts';

test('listKnowledgeDocuments paginates and excludes full content column', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-kd-page-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  try {
    store.importJarvisPack({
      schemaVersion: '1.0',
      format: 'jarvis-brain-pack',
      exportedAt: new Date().toISOString(),
      sourceBrain: { name: 'test', mode: 'local', databaseEngine: 'sqlite', version: '3.8.0' },
      agents: [],
      skills: [],
      workflows: [],
      knowledge: [
        { name: 'doc1.md', category: 'geral', content: 'SECRET_OR_LARGE_CONTENT_1', file_type: 'md' },
        { name: 'doc2.md', category: 'geral', content: 'SECRET_OR_LARGE_CONTENT_2', file_type: 'md' },
        { name: 'doc3.md', category: 'geral', content: 'SECRET_OR_LARGE_CONTENT_3', file_type: 'md' },
      ],
    });

    const page1 = store.listKnowledgeDocuments(2, 0);
    const page2 = store.listKnowledgeDocuments(2, 2);
    assert.equal(page1.length, 2);
    assert.equal(page2.length, 1);
    assert.equal('content' in page1[0], false);
    assert.ok(page1[0].name);
    assert.ok(typeof page1[0].size_bytes === 'number');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OfflineBrainEngine.listPendingSync supports explicit limit and offset pagination', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-offline-page-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  try {
    const engine = new OfflineBrainEngine(store.db);
    engine.enqueueOfflineAction('u1', 'memory', { n: 1 });
    engine.enqueueOfflineAction('u1', 'memory', { n: 2 });
    engine.enqueueOfflineAction('u1', 'memory', { n: 3 });

    const p1 = engine.listPendingSync('u1', 2, 0);
    const p2 = engine.listPendingSync('u1', 2, 2);
    assert.equal(p1.length, 2);
    assert.equal(p2.length, 1);
    assert.notEqual(p1[0].id, p2[0].id);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

