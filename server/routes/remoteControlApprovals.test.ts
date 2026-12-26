import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createRemoteControlRouter } from './remoteControlRouter.ts';
import { createSystemRouter } from './systemRouter.ts';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { serverState, users, sessions } from '../state/serverState.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedSession(username: string, role: 'admin' | 'developer'): string {
  const sessionId = `test_${username}_session_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  sessions.set(sessionId, {
    session_id: sessionId,
    username,
    role,
    kind: 'human',
    created_at: Date.now(),
  });
  return sessionId;
}

// Regressão FIND-01: aprovação criada por POST /remote/system-action precisa
// chegar ao SQLite para aparecer em GET /approvals e ser decidível.
test('FIND-01: aprovação de remote/system-action é persistida, listada e decidível', async () => {
  const tempDir = makeTempDir('calmon-remote-approvals-test-');
  const tempStore = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Remote Approvals',
    assistantName: 'calmon',
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createSystemRouter({ store: tempStore }));
  app.use('/api/v1', createRemoteControlRouter({ store: tempStore }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const adminUser = users.get('admin')!;
  const previousAdminMustChange = adminUser.must_change_password;
  adminUser.must_change_password = false;
  const adminSessionId = seedSession('admin', 'admin');
  const adminHeaders = {
    'x-calmon-session': adminSessionId,
    'Content-Type': 'application/json',
  };

  const originalApprovals = [...serverState.approvals];
  let approvalId = '';

  try {
    const created = await fetch(`${baseUrl}/remote/system-action`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'winget_list' }),
    });
    assert.equal(created.status, 202);
    const createdBody = (await created.json()) as { requires_approval?: boolean; approval_id?: string };
    assert.equal(createdBody.requires_approval, true);
    approvalId = String(createdBody.approval_id || '');
    assert.match(approvalId, /^apr_remote_/);

    // GET /approvals usa o snapshot SQLite quando há itens; a nova aprovação
    // precisa estar lá (antes ficava só na memória do Node e sumia).
    const listed = await fetch(`${baseUrl}/approvals`, { headers: adminHeaders });
    assert.equal(listed.status, 200);
    const listedBody = (await listed.json()) as Array<{ id?: string; status?: string }>;
    const found = listedBody.find((item) => item.id === approvalId);
    assert.ok(found, 'aprovação criada deve aparecer em GET /approvals');
    assert.equal(found.status, 'pending');

    const persisted = tempStore.loadStateNamespace<Array<{ id?: string; status?: string }>>('approvals') || [];
    assert.ok(persisted.some((item) => item.id === approvalId), 'aprovação deve estar no SQLite');

    const decided = await fetch(`${baseUrl}/approvals/${approvalId}/decide`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'reject' }),
    });
    assert.equal(decided.status, 200);
    const decidedBody = (await decided.json()) as { status?: string; id?: string };
    assert.equal(decidedBody.status, 'rejected');
    assert.equal(decidedBody.id, approvalId);

    const after = tempStore.loadStateNamespace<Array<{ id?: string; status?: string }>>('approvals') || [];
    assert.equal(after.find((item) => item.id === approvalId)?.status, 'rejected');
  } finally {
    adminUser.must_change_password = previousAdminMustChange;
    sessions.delete(adminSessionId);
    serverState.approvals = originalApprovals;
    server.close();
    tempStore.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
