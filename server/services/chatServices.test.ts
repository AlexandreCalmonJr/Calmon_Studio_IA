import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { createHubInfraRegistry } from '../infra/infraRegistry.ts';
import { DurableRunEngine } from '../agents/durableRunEngine.ts';
import {
  checkChatRateAndQuota,
  persistChatTurnRelational,
} from './chatSessionPersistence.ts';
import { getRunArtifactDownload } from './chatArtifactService.ts';

function createTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-chat-svc-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  return {
    store,
    cleanup: () => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('checkChatRateAndQuota permits normal usage and persists chat turns relationally', () => {
  const { store, cleanup } = createTempStore();
  try {
    const gate = checkChatRateAndQuota(store, 'alice_test');
    assert.equal(gate.allowed, true);

    const ids = persistChatTurnRelational(
      store,
      'alice_test',
      {
        session_id: 'sess_svc_1',
        title: 'Teste de Serviço',
        first_intent: 'standard',
        last_activity: new Date().toISOString(),
      },
      'Olá, meu token é sk-proj-secret12345678901234567890',
      'Resposta segura do assistente',
      { agentRole: 'assistant' },
    );

    assert.ok(ids.userMessageId.startsWith('sess_svc_1_u_'));
    assert.ok(ids.assistantMessageId.startsWith('sess_svc_1_a_'));

    const session = store.getChatSessionForUser('sess_svc_1', 'alice_test');
    assert.ok(session);
    assert.equal(session.messages.length, 2);
    assert.ok(!session.messages[0].content.includes('sk-proj-secret12345678901234567890'));
  } finally {
    cleanup();
  }
});

test('getRunArtifactDownload enforces ownership and returns safe filename + content', async () => {
  const { store, cleanup } = createTempStore();
  try {
    const infra = createHubInfraRegistry(store);
    const durableRuns = new DurableRunEngine({ store, storage: infra.storageAdapter });
    const run = durableRuns.startRun({
      sessionId: 'sess_art_1',
      userId: 'bob_owner',
      agentRole: 'coder',
      agentName: 'Coder',
      prompt: 'Gerar snippet',
      modelUsed: 'gemini-4-hydrogen',
      executionMode: 'ONLINE',
    });
    const artifact = await durableRuns.saveArtifact({
      runId: run.id,
      sessionId: 'sess_art_1',
      userId: 'bob_owner',
      title: 'meu relatório/final?.json',
      kind: 'document',
      filename: 'report.json',
      content: '{"ok":true}',
      mimeType: 'application/json',
    });

    const denied = await getRunArtifactDownload({
      durableRuns,
      infra,
      ownerUserId: 'intruder',
      runId: run.id,
      artifactId: artifact.id,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.status, 404);

    const allowed = await getRunArtifactDownload({
      durableRuns,
      infra,
      ownerUserId: 'bob_owner',
      runId: run.id,
      artifactId: artifact.id,
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.mimeType, 'application/json');
      assert.ok(!allowed.filename.includes('/'));
      assert.equal(Buffer.from(allowed.content).toString('utf8'), '{"ok":true}');
    }
  } finally {
    cleanup();
  }
});

