import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';

/**
 * Origem das referências: o PUT do editor grava `origin = 'user'` e o
 * `refresh:agent-references --apply` pula essas referências, sem tocar no
 * conteúdo, e lista quais ficaram de fora.
 */
test('PUT de referência marca origin=user e o refresh pula e relata a edição', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-reference-origin-'));
  const { createAgentsRouter } = await import('./agentsRouter.ts');
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { users, sessions, makeAccount } = await import('../state/authSessionManager.ts');
  const { refreshAgentReferences } = await import('../../scripts/agent-blueprints/refresh-references.ts');

  const store = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Origem',
    assistantName: 'calmon',
  });

  users.set('admin', makeAccount('admin', 'Administrador', 'Pacotes#Teste2026', 'admin', false));
  const adminUser = users.get('admin')!;
  adminUser.must_change_password = false;
  const sessionId = `test_reference_origin_session_${Date.now()}`;
  sessions.set(sessionId, {
    session_id: sessionId,
    username: 'admin',
    role: 'admin',
    kind: 'human',
    created_at: Date.now(),
  });

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/v1', createAgentsRouter({ store }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const headers = { 'x-calmon-session': sessionId, 'Content-Type': 'application/json' };
  const owner = 'admin';
  const role = 'english_tutor';

  try {
    const opened = await fetch(`${baseUrl}/agents/${role}/package`, { headers });
    assert.equal(opened.status, 200);

    const seeded = store.listAgentReferences(owner, role);
    assert.ok(seeded.length >= 1, 'o agente precisa ter referências semeadas');
    const target = seeded[0]!;
    assert.equal(target.origin, 'blueprint', 'a referência semeada começa como blueprint');

    const editedContent = '# Referência do usuário\n\n## Quando carregar\nSó quando eu pedir.\n';
    const put = await fetch(`${baseUrl}/agents/${role}/references/${encodeURIComponent(target.path)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ content_markdown: editedContent }),
    });
    assert.equal(put.status, 200);

    const saved = store.getAgentReference(owner, role, target.path);
    assert.ok(saved);
    assert.equal(saved.origin, 'user');
    assert.equal(saved.content_markdown, editedContent);

    const lines: string[] = [];
    const report = refreshAgentReferences({ store, apply: true, log: (line) => lines.push(line) });

    assert.equal(report.applied, true);
    assert.equal(report.skippedEdited, 1);
    assert.deepEqual(report.skipped, [{ owner, role, path: target.path }]);
    assert.equal(
      report.changes.some((change) => change.path === target.path),
      false,
      'o apply não pode regravar a referência editada'
    );

    const after = store.getAgentReference(owner, role, target.path);
    assert.ok(after);
    assert.equal(after.content_markdown, editedContent);
    assert.equal(after.origin, 'user');

    const output = lines.join('\n');
    assert.match(output, /^Aplicado\.$/m);
    assert.match(output, /puladas_editadas=1/);
    assert.match(output, /Puladas por edição do usuário/);
    assert.ok(
      lines.some((line) => line.includes(`[${owner}] ${role}:`) && line.includes(target.path)),
      'o relatório precisa citar o dono, o papel e o caminho pulado'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    sessions.delete(sessionId);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
