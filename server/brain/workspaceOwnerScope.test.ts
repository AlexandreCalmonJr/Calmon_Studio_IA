import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';

/**
 * Metadados de workspace de agente por dono. O workspace legado (sem dono)
 * continua pertencendo ao admin local; um usuário não abre nem ativa o
 * workspace de outro.
 */
test('workspaces de agente isolam listagem, abertura e ativação por dono', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-workspace-owner-'));
  const store = createLocalSqliteBrainStore({ dataDir: tempDir });
  try {
    // Legado: o workspace padrão pertence ao admin local.
    assert.deepEqual(store.listWorkspaces('admin').workspaces.map((w) => w.slug), ['default']);
    assert.deepEqual(store.listWorkspaces('bob').workspaces, []);

    const created = store.createWorkspace({ name: 'Alice Labs', ownerUserId: 'alice' });
    const aliceSlug = created.created.slug;
    assert.equal(created.created.owner_user_id, 'alice');
    assert.deepEqual(created.workspaces.map((w) => w.slug), [aliceSlug]);

    assert.deepEqual(store.listWorkspaces('alice').workspaces.map((w) => w.slug), [aliceSlug]);
    assert.deepEqual(store.listWorkspaces('bob').workspaces, []);
    assert.deepEqual(store.listWorkspaces('admin').workspaces.map((w) => w.slug), ['default']);

    // Bob não abre o workspace da alice; a alice abre normalmente.
    assert.throws(() => store.getWorkspaceStore(aliceSlug, 'bob'), /não encontrado/);
    assert.ok(store.getWorkspaceStore(aliceSlug, 'alice'));

    // Ativação é por dono: bob falha, alice ativa, admin permanece no default.
    assert.throws(() => store.activateWorkspace(aliceSlug, 'bob'), /não encontrado/);
    store.activateWorkspace(aliceSlug, 'alice');
    assert.equal(store.getActiveWorkspace('alice').slug, aliceSlug);
    assert.equal(store.getActiveWorkspace('admin').slug, 'default');
  } finally {
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
