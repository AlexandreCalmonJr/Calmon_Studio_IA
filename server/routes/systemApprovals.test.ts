import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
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

test('P0-11: POST /approvals/:id/decide exige role admin', async (t) => {
  const tempDir = makeTempDir('jarvis-system-approvals-test-');
  const tempStore = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Aprovações',
    assistantName: 'JARVIS',
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createSystemRouter({ store: tempStore }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  // Contas de teste: sessões são criadas diretamente nos Maps para não depender de tokens default.
  const adminUser = users.get('admin')!;
  const devUser = users.get('dev')!;
  const previousAdminMustChange = adminUser.must_change_password;
  const previousDevMustChange = devUser.must_change_password;
  adminUser.must_change_password = false;
  devUser.must_change_password = false;

  const adminSessionId = seedSession('admin', 'admin');
  const devSessionId = seedSession('dev', 'developer');

  const approvalId = `appr_test_${Date.now()}`;
  serverState.approvals.push({ id: approvalId, status: 'pending', title: 'Ação administrativa de teste' });

  const devHeaders = {
    'x-jarvis-session': devSessionId,
    'Content-Type': 'application/json',
  };
  const adminHeaders = {
    'x-jarvis-session': adminSessionId,
    'Content-Type': 'application/json',
  };

  try {
    await t.test('desenvolvedor autenticado recebe 403 e não altera a aprovação', async () => {
      const res = await fetch(`${baseUrl}/approvals/${approvalId}/decide`, {
        method: 'POST',
        headers: devHeaders,
        body: JSON.stringify({ action: 'approve' }),
      });
      assert.equal(res.status, 403);

      const item = serverState.approvals.find((a) => a.id === approvalId);
      assert.ok(item);
      assert.equal(item.status, 'pending');
    });

    await t.test('admin aprova a solicitação com sucesso', async () => {
      const res = await fetch(`${baseUrl}/approvals/${approvalId}/decide`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'approve' }),
      });
      assert.equal(res.status, 200);

      const json = await res.json();
      assert.equal(json.status, 'approved');
      assert.equal(json.id, approvalId);

      const item = serverState.approvals.find((a) => a.id === approvalId);
      assert.ok(item);
      assert.equal(item.status, 'approved');
    });
  } finally {
    adminUser.must_change_password = previousAdminMustChange;
    devUser.must_change_password = previousDevMustChange;
    sessions.delete(adminSessionId);
    sessions.delete(devSessionId);
    const index = serverState.approvals.findIndex((a) => a.id === approvalId);
    if (index >= 0) serverState.approvals.splice(index, 1);
    server.close();
    tempStore.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
