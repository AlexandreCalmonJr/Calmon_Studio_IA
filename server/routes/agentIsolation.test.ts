import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';

/**
 * Isolamento por dono das rotas de agentes: memórias, rotas de modelo e
 * histórico de conversa. Dois usuários distintos nunca leem/apagam dados um
 * do outro; o legado sem dono pertence ao admin local.
 */
test('rotas de agentes isolam memória, rota e histórico por dono', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agent-isolation-'));
  const { createAgentsRouter } = await import('./agentsRouter.ts');
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { users, sessions, makeAccount } = await import('../state/authSessionManager.ts');
  const { serverState } = await import('../state/serverState.ts');
  const { agentMemoryKey } = await import('../agents/agentOwnerScope.ts');

  const store = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Isolamento',
    assistantName: 'calmon',
  });

  const tokens: Record<string, string> = {};
  for (const username of ['admin', 'alice', 'bob']) {
    users.set(username, makeAccount(username, username, `Iso#${username}2026`, 'developer', false));
    users.get(username)!.must_change_password = false;
    const token = `tok_isolation_${username}_${Date.now()}`;
    tokens[username] = token;
    sessions.set(token, {
      session_id: token,
      username,
      role: username === 'admin' ? 'admin' : 'developer',
      kind: 'human',
      created_at: Date.now(),
    } as any);
  }

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAgentsRouter({ store }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  const headersFor = (username: string) => ({
    'x-calmon-session': tokens[username],
    'Content-Type': 'application/json',
  });
  const call = (username: string, route: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${route}`, { ...init, headers: { ...headersFor(username), ...(init.headers || {}) } });

  const origRoutes = structuredClone(serverState.agentRoutes);
  const origMemories = new Map(serverState.agentMemories);
  const role = 'english_tutor';

  try {
    await t.test('memória: alice grava, bob não vê e não apaga', async () => {
      const created = await call('alice', `/agents/${role}/memories`, {
        method: 'POST',
        body: JSON.stringify({ content: 'segredo-da-alice' }),
      });
      assert.equal(created.status, 201);
      const memory = await created.json();

      const aliceList = await (await call('alice', `/agents/${role}/memories`)).json();
      assert.ok(aliceList.some((m: any) => m.id === memory.id));

      const bobList = await (await call('bob', `/agents/${role}/memories`)).json();
      assert.deepEqual(bobList, []);

      const bobDelete = await call('bob', `/agents/${role}/memories/${memory.id}`, { method: 'DELETE' });
      assert.equal(bobDelete.status, 200);

      const aliceAfter = await (await call('alice', `/agents/${role}/memories`)).json();
      assert.ok(aliceAfter.some((m: any) => m.id === memory.id), 'bob não pode apagar memória da alice');
    });

    await t.test('memória legada (sem dono) é visível só para o admin', async () => {
      serverState.agentMemories.set(agentMemoryKey('admin', role), [
        { id: 'legacy_mem_1', agent_role: role, content: 'legado' },
      ]);
      store.saveStateNamespace('agent_memories', Array.from(serverState.agentMemories.entries()));
      const adminList = await (await call('admin', `/agents/${role}/memories`)).json();
      assert.ok(adminList.some((m: any) => m.id === 'legacy_mem_1'));
      const bobList = await (await call('bob', `/agents/${role}/memories`)).json();
      assert.ok(!bobList.some((m: any) => m.id === 'legacy_mem_1'));
    });

    await t.test('rotas de modelo: alice grava, bob não vê nem apaga', async () => {
      const put = await call('alice', `/agent-routes/${role}`, {
        method: 'PUT',
        body: JSON.stringify({ model: 'alice-model', key_id: 'alice-key' }),
      });
      assert.equal(put.status, 200);

      const aliceRoutes = (await (await call('alice', '/agent-routes')).json()).routes;
      assert.ok(aliceRoutes.some((r: any) => r.agent_role === role && r.model === 'alice-model'));

      const bobRoutes = (await (await call('bob', '/agent-routes')).json()).routes;
      assert.ok(!bobRoutes.some((r: any) => r.agent_role === role && r.model === 'alice-model'));

      await call('bob', `/agent-routes/${role}`, { method: 'DELETE' });
      const aliceAfter = (await (await call('alice', '/agent-routes')).json()).routes;
      assert.ok(aliceAfter.some((r: any) => r.agent_role === role && r.model === 'alice-model'));
    });

    await t.test('histórico: cada dono lê só o próprio; legado é do admin', async () => {
      const sessionId = 'sess_isolada';
      store.appendAgentHistoryMessage(role, sessionId, 'user', 'mensagem-da-alice', 'alice');
      store.appendAgentHistoryMessage(role, sessionId, 'user', 'mensagem-do-bob', 'bob');
      // Chamada legada sem dono: vai para o admin local.
      store.appendAgentHistoryMessage(role, sessionId, 'user', 'mensagem-legada');

      const listFor = async (username: string) =>
        (await (await call(username, `/agents/${role}/history?session_id=${sessionId}`)).json()).messages as any[];

      const alice = await listFor('alice');
      const bob = await listFor('bob');
      const admin = await listFor('admin');

      assert.deepEqual(alice.map((m) => m.content), ['mensagem-da-alice']);
      assert.deepEqual(bob.map((m) => m.content), ['mensagem-do-bob']);
      assert.deepEqual(admin.map((m) => m.content), ['mensagem-legada']);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    serverState.agentRoutes = origRoutes;
    serverState.agentMemories = origMemories;
    for (const token of Object.values(tokens)) sessions.delete(token);
    for (const username of ['admin', 'alice', 'bob']) users.delete(username);
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
