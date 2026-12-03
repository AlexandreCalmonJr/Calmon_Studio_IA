import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  MAX_MEMORY_APPROVALS,
  MAX_MEMORY_AUDIT_LOGS,
  recordApprovalEntry,
  recordAuditEntry,
  serverState,
} from './serverState.ts';

test('recordAuditEntry caps serverState.auditLogs at MAX_MEMORY_AUDIT_LOGS and persists to SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-state-cap-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  const prevLogs = [...serverState.auditLogs];
  serverState.auditLogs.length = 0;

  try {
    for (let i = 0; i < MAX_MEMORY_AUDIT_LOGS + 25; i++) {
      recordAuditEntry(
        {
          actor: 'tester',
          action: 'test.cap',
          resource: `res_${i}`,
          details: `Entry ${i}`,
        },
        i < 15 ? store : undefined,
      );
    }

    assert.equal(serverState.auditLogs.length, MAX_MEMORY_AUDIT_LOGS);
    assert.equal(store.countAuditLogs() >= 15, true);

    const page1 = store.listAuditLogs(5, 0);
    const page2 = store.listAuditLogs(5, 5);
    assert.equal(page1.length, 5);
    assert.equal(page2.length, 5);
    assert.notEqual(page1[0].id, page2[0].id);
  } finally {
    serverState.auditLogs.length = 0;
    serverState.auditLogs.push(...prevLogs);
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recordApprovalEntry caps serverState.approvals and paginates from SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-approval-cap-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  const prevApprovals = [...serverState.approvals];
  serverState.approvals.length = 0;

  try {
    for (let i = 0; i < MAX_MEMORY_APPROVALS + 10; i++) {
      recordApprovalEntry({ id: `apr_${i}`, status: 'pending' });
    }
    assert.equal(serverState.approvals.length, MAX_MEMORY_APPROVALS);

    recordApprovalEntry({ id: 'apr_latest', status: 'pending' }, store);
    const page = store.listApprovalsPaginated(10, 0);
    assert.equal(page.total, MAX_MEMORY_APPROVALS);
    assert.equal(page.items.length, 10);
    assert.equal(page.items[0].id, 'apr_latest');
  } finally {
    serverState.approvals.length = 0;
    serverState.approvals.push(...prevApprovals);
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

