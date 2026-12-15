import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';

// Define o token antes de carregar os módulos de autenticação (lidos no import).
const TEST_ADMIN_TOKEN = 'kill-switch-routes-test-token';
process.env.calmon_ADMIN_TOKEN = TEST_ADMIN_TOKEN;
process.env.calmon_BOOTSTRAP_TOKEN = 'kill-switch-routes-test-bootstrap';
process.env.ADMIN_PASSWORD = 'KillSwitchRoutes@Admin#2026';
process.env.DEV_PASSWORD = 'KillSwitchRoutes@Dev#2026';

const { buildApiRouter } = await import('../../server.ts');
const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
const { serverState, users, sessions, makeAccount } = await import('../state/serverState.ts');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('kill switch contém rotas de inferência/execução e preserva status e toggle', async () => {
  const tempDir = makeTempDir('calmon-kill-switch-routes-');
  const tempStore = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Kill Switch',
    assistantName: 'calmon',
  });
  tempStore.upsertAuthUser(makeAccount('admin', 'Administrador', 'calmon@2026!Admin', 'admin', false));
  tempStore.upsertAuthUser(makeAccount('dev', 'Desenvolvedor', 'calmon@2026!Dev', 'developer', false));

  const app = express();
  app.use('/api/v1', buildApiRouter({ store: tempStore }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const adminUser = users.get('admin')!;
  adminUser.must_change_password = false;
  let adminSessionId = '';
  for (const [sid, s] of sessions.entries()) {
    if (s.username === 'admin') {
      adminSessionId = sid;
      break;
    }
  }
  if (!adminSessionId) {
    adminSessionId = 'test_admin_session_kill_switch_' + Date.now();
    sessions.set(adminSessionId, {
      session_id: adminSessionId,
      username: 'admin',
      role: 'admin',
      kind: 'human',
      created_at: Date.now(),
    });
  }
  const headers = { 'x-calmon-session': adminSessionId, 'Content-Type': 'application/json' };
  const post = (route: string, body: unknown) =>
    fetch(`${baseUrl}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });

  const previousKillSwitch = serverState.killSwitchActive;
  const previousQuarantine = [...serverState.quarantinedAgents];
  serverState.killSwitchActive = true;
  try {
    const containedRoutes: Array<[string, unknown, string]> = [
      ['/chat', { prompt: 'olá' }, 'kill_switch_active'],
      ['/chat/stream', { prompt: 'olá' }, 'kill_switch_active'],
      ['/chat/compare', { prompt: 'olá' }, 'kill_switch_active'],
      ['/chat/runs/run_inexistente/resume', {}, 'kill_switch_active'],
      ['/chat/runs/run_inexistente/sandbox', { command: 'node', args: ['-v'] }, 'kill_switch_active'],
      ['/agents/software_architect/stream', { prompt: 'olá', session_id: 'sess_ks' }, 'kill_switch_active'],
      ['/agents/software_architect/task', { prompt: 'olá', session_id: 'sess_ks' }, 'kill_switch_active'],
      ['/agents/software_architect/playground', { prompt: 'olá' }, 'kill_switch_active'],
    ];

    for (const [route, body, expectedCode] of containedRoutes) {
      const res = await post(route, body);
      assert.equal(res.status, 423, route);
      const json = (await res.json()) as { detail?: string; code?: string };
      assert.equal(json.code, expectedCode, route);
      assert.ok(json.detail && json.detail.length > 0, route);
    }

    // Nenhum stream/run/histórico foi criado pelas tentativas contidas.
    assert.equal(tempStore.listChatSessionsForUser('admin').length, 0);
    assert.equal(tempStore.listAgentHistoryMessages('software_architect', 'sess_ks').length, 0);

    // Leitura de status continua permitida com o switch ativo.
    const statusRes = await fetch(`${baseUrl}/security/cyber-shield-status`, { headers });
    assert.equal(statusRes.status, 200);
    assert.equal(((await statusRes.json()) as { kill_switch_active: boolean }).kill_switch_active, true);

    // Alternar o switch (desativar) é permitido e efetivo.
    const toggleRes = await post('/system/kill-switch', { target: 'global' });
    assert.equal(toggleRes.status, 200);
    assert.equal(((await toggleRes.json()) as { global_killed: boolean }).global_killed, false);
    assert.equal(serverState.killSwitchActive, false);

    // Agente pausado: 423 mesmo com o switch inativo.
    tempStore.upsertAgentCore('admin', 'software_architect', { status: 'paused' });
    for (const route of ['/agents/software_architect/stream', '/agents/software_architect/task', '/agents/software_architect/playground']) {
      const res = await post(route, { prompt: 'olá', session_id: 'sess_ks' });
      assert.equal(res.status, 423, route);
      assert.equal(((await res.json()) as { code?: string }).code, 'agent_paused', route);
    }

    // Agente em quarentena: 403.
    tempStore.upsertAgentCore('admin', 'software_architect', { status: 'active' });
    serverState.quarantinedAgents = [...serverState.quarantinedAgents, 'software_architect'];
    const quarantinedRes = await post('/agents/software_architect/stream', { prompt: 'olá', session_id: 'sess_ks' });
    assert.equal(quarantinedRes.status, 403);
    assert.equal(((await quarantinedRes.json()) as { code?: string }).code, 'agent_quarantined');
  } finally {
    serverState.killSwitchActive = previousKillSwitch;
    serverState.quarantinedAgents = previousQuarantine;
    server.close();
    tempStore.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
