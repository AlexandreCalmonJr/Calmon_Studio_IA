import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';

/**
 * Papel inexistente em rotas de execução nunca pode cair no primeiro agente da
 * lista: a resposta é 404 com envelope claro e nenhum histórico é gravado.
 */
test('role inexistente em stream/playground/task responde 404 e não grava histórico', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agent-role-404-'));
  const { createAgentsRouter } = await import('./agentsRouter.ts');
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { users, sessions, makeAccount } = await import('../state/authSessionManager.ts');
  const { serverState } = await import('../state/serverState.ts');

  const store = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Role 404',
    assistantName: 'calmon',
  });

  const username = 'admin';
  users.set(username, makeAccount(username, username, 'Role#404#2026', 'developer', false));
  users.get(username)!.must_change_password = false;
  const token = `tok_role_404_${Date.now()}`;
  sessions.set(token, {
    session_id: token,
    username,
    role: 'admin',
    kind: 'human',
    created_at: Date.now(),
  } as any);

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAgentsRouter({ store }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  const call = (route: string, body: Record<string, unknown>) =>
    fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { 'x-calmon-session': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const firstAgentRole = serverState.agentsList[0].role;
  const sessionId = 'sess_role_404';

  try {
    for (const route of ['/agents/nao_existe/stream', '/agents/nao_existe/playground', '/agents/nao_existe/task']) {
      await t.test(route, async () => {
        const response = await call(route, { prompt: 'Olá', session_id: sessionId });
        assert.equal(response.status, 404);
        const payload = (await response.json()) as any;
        assert.equal(payload.error_code, 'agent_not_found');
        assert.equal(payload.agent_role, 'nao_existe');
        assert.match(String(payload.detail), /nao_existe/);
        // Nada foi executado nem persistido sob o primeiro agente da lista.
        assert.deepEqual(store.listAgentHistoryMessages(firstAgentRole, sessionId, username), []);
        assert.deepEqual(store.listAgentHistoryMessages('nao_existe', sessionId, username), []);
      });
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    sessions.delete(token);
    users.delete(username);
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
