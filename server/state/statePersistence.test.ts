import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.JARVIS_BOOTSTRAP_TOKEN = 'unit-test-bootstrap-token';

function makeState(): Record<string, any> {
  return {
    chatSessions: new Map(),
    projectMemories: new Map(),
    agentMemories: new Map(),
    agentVersions: new Map(),
  };
}

test('hidratação força troca de senha para hashes legados de admin e dev', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, users } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-legacy-auth-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });

  try {
    store.upsertAuthUser(
      makeAccount('admin', 'Administrador', 'Jarvis@2026!Admin', 'admin', false)
    );
    store.upsertAuthUser(
      makeAccount('dev', 'Desenvolvedor', 'Jarvis@2026!Dev', 'developer', false)
    );

    hydrateStateFromSqlite(store, makeState(), () => {});

    assert.equal(users.get('admin')?.must_change_password, true);
    assert.equal(users.get('dev')?.must_change_password, true);
    assert.equal(store.getAuthUserCredentials('admin')?.must_change_password, true);
    assert.equal(store.getAuthUserCredentials('dev')?.must_change_password, true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hidratação preserva credenciais e não força troca para senha não legada', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, users, verifyPassword } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-current-auth-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });

  try {
    store.upsertAuthUser(
      makeAccount('admin', 'Administrador', 'SenhaForte@2026!Ok', 'admin', false)
    );

    hydrateStateFromSqlite(store, makeState(), () => {});

    assert.equal(users.get('admin')?.must_change_password, false);
    const persisted = store.getAuthUserCredentials('admin');
    assert.ok(persisted?.salt);
    assert.ok(persisted?.password_hash);
    assert.equal(
      verifyPassword('SenhaForte@2026!Ok', persisted!.salt, persisted!.password_hash),
      true
    );
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
