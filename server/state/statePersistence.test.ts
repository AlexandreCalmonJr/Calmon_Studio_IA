import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.calmon_BOOTSTRAP_TOKEN = 'unit-test-bootstrap-token';
process.env.ADMIN_PASSWORD = 'UnitTest@Admin#2026';
process.env.DEV_PASSWORD = 'UnitTest@Dev#2026';

const TEST_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const TEST_DEV_PASSWORD = process.env.DEV_PASSWORD;

function makeState(): Record<string, any> {
  return {
    chatSessions: new Map(),
    projectMemories: new Map(),
    agentMemories: new Map(),
    agentVersions: new Map(),
  };
}

test('hidratação invalida hashes legados de admin e dev e revoga sessões antigas', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, sessions, users, verifyPassword } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-legacy-auth-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });

  try {
    store.upsertAuthUser(
      makeAccount('admin', 'Administrador', 'calmon@2026!Admin', 'admin', false)
    );
    store.upsertAuthUser(
      makeAccount('dev', 'Desenvolvedor', 'calmon@2026!Dev', 'developer', false)
    );

    const legacySession = {
      session_id: 'legacy_admin_session',
      username: 'admin',
      role: 'admin' as const,
      kind: 'human' as const,
      created_at: Date.now(),
    };
    store.upsertAuthSession(legacySession);
    sessions.set(legacySession.session_id, legacySession);

    hydrateStateFromSqlite(store, makeState(), () => {});

    assert.equal(users.get('admin')?.must_change_password, true);
    assert.equal(users.get('dev')?.must_change_password, true);
    assert.equal(store.getAuthUserCredentials('admin')?.must_change_password, true);
    assert.equal(store.getAuthUserCredentials('dev')?.must_change_password, true);

    const persistedAdmin = store.getAuthUserCredentials('admin')!;
    const persistedDev = store.getAuthUserCredentials('dev')!;
    assert.equal(
      verifyPassword('calmon@2026!Admin', persistedAdmin.salt, persistedAdmin.password_hash),
      false,
      'senha padrão legada do admin não deve continuar válida'
    );
    assert.equal(
      verifyPassword('calmon@2026!Dev', persistedDev.salt, persistedDev.password_hash),
      false,
      'senha padrão legada do dev não deve continuar válida'
    );
    assert.equal(
      verifyPassword(TEST_ADMIN_PASSWORD, persistedAdmin.salt, persistedAdmin.password_hash),
      true
    );
    assert.equal(
      verifyPassword(TEST_DEV_PASSWORD, persistedDev.salt, persistedDev.password_hash),
      true
    );

    assert.equal(sessions.has(legacySession.session_id), false);
    assert.equal(store.getAuthSession(legacySession.session_id), null);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hidratação invalida senha legada mesmo quando must_change_password já é true', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, users, verifyPassword } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-legacy-flag-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });

  try {
    store.upsertAuthUser(
      makeAccount('admin', 'Administrador', 'calmon@2026!Admin', 'admin', true)
    );

    hydrateStateFromSqlite(store, makeState(), () => {});

    assert.equal(users.get('admin')?.must_change_password, true);
    const persisted = store.getAuthUserCredentials('admin')!;
    assert.equal(
      verifyPassword('calmon@2026!Admin', persisted.salt, persisted.password_hash),
      false,
      'a flag must_change_password sozinha não pode manter a senha padrão válida'
    );
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hidratação repara linha auth_users sem credenciais usando a senha do boot', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, users, verifyPassword } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-empty-auth-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });

  try {
    // Simula banco migrado: a linha existe, mas sem salt/hash.
    store.upsertAuthUser({
      ...makeAccount('admin', 'Administrador', 'ignorada', 'admin', false),
      salt: '',
      password_hash: '',
    });
    // Estado inicial de um boot limpo com ADMIN_PASSWORD definido.
    users.set('admin', makeAccount('admin', 'Administrador', TEST_ADMIN_PASSWORD, 'admin', false));

    hydrateStateFromSqlite(store, makeState(), () => {});

    const persisted = store.getAuthUserCredentials('admin')!;
    assert.ok(persisted.salt, 'salt deve ser reparado');
    assert.ok(persisted.password_hash, 'hash deve ser reparado');
    assert.equal(
      verifyPassword(TEST_ADMIN_PASSWORD, persisted.salt, persisted.password_hash),
      true,
      'senha configurada no boot deve passar a valer'
    );
    assert.equal(users.get('admin')?.must_change_password, false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hidratação preserva credenciais e não força troca para senha não legada', async () => {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { makeAccount, users, verifyPassword } = await import('./authSessionManager.ts');
  const { hydrateStateFromSqlite } = await import('./statePersistence.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-current-auth-'));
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
