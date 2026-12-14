import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';

test('runRetentionCleanup deletes expired audit_logs and unpinned chat_messages while preserving pinned sessions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-retention-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  const db = store.getDatabaseHandle();

  try {
    const oldDate = new Date(Date.now() - 120 * 86_400_000).toISOString();
    const freshDate = new Date().toISOString();

    db.prepare('INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'aud_old',
      'old.action',
      'alice',
      'r1',
      'old',
      oldDate,
    );
    db.prepare('INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'aud_fresh',
      'fresh.action',
      'alice',
      'r2',
      'fresh',
      freshDate,
    );

    store.upsertChatSessionRecord({ id: 'sess_unpinned', user_id: 'alice', title: 'Unpinned', pinned: false });
    store.upsertChatSessionRecord({ id: 'sess_pinned', user_id: 'alice', title: 'Pinned', pinned: true });

    store.appendChatMessageRecord({
      id: 'msg_old_unpinned',
      session_id: 'sess_unpinned',
      user_id: 'alice',
      role: 'user',
      content: 'old unpinned',
      created_at: oldDate,
    });
    store.appendChatMessageRecord({
      id: 'msg_old_pinned',
      session_id: 'sess_pinned',
      user_id: 'alice',
      role: 'user',
      content: 'old pinned',
      created_at: oldDate,
    });

    const summary = store.runRetentionCleanup(90);
    assert.equal(summary.daysRetention, 90);
    assert.equal(summary.deleted.auditLogs, 1);
    assert.equal(summary.deleted.chatMessages, 1);

    const remainingAudit = store.listAuditLogs(20, 0).map((r) => r.id);
    assert.ok(!remainingAudit.includes('aud_old'));
    assert.ok(remainingAudit.includes('aud_fresh'));

    const unpinnedMsgs = store.getChatSessionMessagesRelational('sess_unpinned', 20);
    const pinnedMsgs = store.getChatSessionMessagesRelational('sess_pinned', 20);
    assert.equal(unpinnedMsgs.length, 0);
    assert.equal(pinnedMsgs.length, 1);
    assert.equal(pinnedMsgs[0].id, 'msg_old_pinned');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runRetentionCleanup deletes only expired auth_sessions (expires_at em ms, não ISO)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-retention-auth-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  const db = store.getDatabaseHandle();

  try {
    const now = Date.now();
    db.prepare(
      'INSERT INTO auth_users (username, display_name, role, salt, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('alice', 'Alice', 'admin', 'salt', 'hash', new Date(now).toISOString(), new Date(now).toISOString());
    db.prepare(
      'INSERT INTO auth_sessions (session_id, username, role, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('sess_expired', 'alice', 'admin', 'human', now - 120 * 86_400_000, now - 100 * 86_400_000);
    db.prepare(
      'INSERT INTO auth_sessions (session_id, username, role, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('sess_valid', 'alice', 'admin', 'human', now, now + 86_400_000);

    const summary = store.runRetentionCleanup(90);
    assert.equal(summary.deleted.authSessions, 1);

    const ids = (db.prepare('SELECT session_id FROM auth_sessions').all() as Array<{ session_id: string }>).map(
      (row) => row.session_id,
    );
    assert.ok(ids.includes('sess_valid'));
    assert.ok(!ids.includes('sess_expired'));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

