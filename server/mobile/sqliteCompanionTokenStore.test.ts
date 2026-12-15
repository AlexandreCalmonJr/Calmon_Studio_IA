import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createCompanionPairingTicket,
  exchangePairingTicketForDeviceToken,
  listPairedCompanionDevices,
  resetCompanionTokenStore,
  revokePersistentDeviceByDeviceId,
  setCompanionTokenStore,
  verifyPersistentDeviceToken,
} from './companionPairingEngine.ts';
import { createSqliteCompanionTokenStore, ensureCompanionDevicesSchema } from './sqliteCompanionTokenStore.ts';

const activeOwner = () => 'active' as const;

test('store SQLite: upsert, get, list e remove', () => {
  const db = new DatabaseSync(':memory:');
  const store = createSqliteCompanionTokenStore(db);
  store.upsert('tok_a', {
    deviceId: 'mob_1',
    deviceName: 'Android',
    pairedAt: '2026-12-11T10:00:00.000Z',
  });
  assert.equal(store.get('tok_a')?.deviceName, 'Android');
  assert.equal(store.list().length, 1);
  // O token em claro nunca é persistido: apenas o hash SHA-256 (64 hex).
  const persisted = db
    .prepare('SELECT device_token FROM assistant_companion_devices')
    .all() as Array<{ device_token: string }>;
  assert.equal(persisted.length, 1);
  assert.notEqual(persisted[0].device_token, 'tok_a');
  assert.match(persisted[0].device_token, /^[a-f0-9]{64}$/);
  assert.equal(store.remove('tok_a'), true);
  assert.equal(store.get('tok_a'), null);
  assert.equal(store.remove('tok_a'), false);
});

test('verify atualiza last_used_at do dispositivo', () => {
  const db = new DatabaseSync(':memory:');
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Pixel');
  assert.equal(paired.ok, true);
  const token = paired.ok ? paired.deviceToken : '';
  assert.equal(verifyPersistentDeviceToken(token, activeOwner), true);
  // `last_used_at` é gravado no uso, e não só no pareamento.
  const get = createSqliteCompanionTokenStore(db).get(token);
  assert.ok(get?.lastUsedAt, 'último uso registrado');
  // Token desconhecido não cria linha nova.
  assert.equal(verifyPersistentDeviceToken('tok_inexistente', activeOwner), false);
});

test('token persistido sobrevive a “restart” (novo engine com mesmo banco)', () => {
  const db = new DatabaseSync(':memory:');
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'iPhone');
  assert.equal(paired.ok, true);
  const token = paired.ok ? paired.deviceToken : '';
  assert.equal(verifyPersistentDeviceToken(token, activeOwner), true);

  // Simula reinício: novo store sobre o mesmo banco.
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));
  assert.equal(verifyPersistentDeviceToken(token, activeOwner), true);
  resetCompanionTokenStore();
});

test('revogar por deviceId invalida o token e some da lista', () => {
  const db = new DatabaseSync(':memory:');
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Tablet');
  assert.equal(paired.ok, true);
  const token = paired.ok ? paired.deviceToken : '';
  const deviceId = paired.ok ? paired.deviceId : '';
  assert.equal(listPairedCompanionDevices().length, 1);

  assert.equal(revokePersistentDeviceByDeviceId(deviceId), true);
  assert.equal(verifyPersistentDeviceToken(token, activeOwner), false);
  assert.equal(listPairedCompanionDevices().length, 0);
  resetCompanionTokenStore();
});

test('lista de dispositivos nunca expõe o token', () => {
  const db = new DatabaseSync(':memory:');
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Android');
  const token = paired.ok ? paired.deviceToken : '';
  const serialized = JSON.stringify(listPairedCompanionDevices());
  assert.ok(!serialized.includes(token), 'o token não pode aparecer na lista');
  resetCompanionTokenStore();
});

test('schema: owner_user_id é aditivo/idempotente; legado vincula admin e novo par persiste o dono', () => {
  const db = new DatabaseSync(':memory:');
  // Tabela legada sem as colunas novas.
  db.exec(`
    CREATE TABLE assistant_companion_devices (
      device_token TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      paired_at TEXT NOT NULL
    )
  `);
  db.prepare(
    'INSERT INTO assistant_companion_devices (device_token, device_id, device_name, paired_at) VALUES (?, ?, ?, ?)'
  ).run('tok_legado', 'mob_legado', 'Antigo', '2026-01-01T00:00:00.000Z');

  ensureCompanionDevicesSchema(db);
  ensureCompanionDevicesSchema(db); // idempotente
  const columns = db.prepare('PRAGMA table_info(assistant_companion_devices)').all() as Array<{ name: string }>;
  assert.ok(columns.some((column) => column.name === 'owner_user_id'), 'coluna adicionada');
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM assistant_companion_devices').get() as { n: number }).n,
    1,
    'migração preserva linhas existentes'
  );

  const store = createSqliteCompanionTokenStore(db);
  setCompanionTokenStore(store);
  assert.equal(store.get('tok_legado')?.ownerUserId, undefined, 'linha antiga começa sem dono');
  assert.equal(
    verifyPersistentDeviceToken('tok_legado', (owner) => (owner === 'admin' ? 'active' : 'missing')),
    true
  );
  assert.equal(store.get('tok_legado')?.ownerUserId, 'admin', 'política: legado vincula ao admin local');

  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000, 'alice');
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Novo');
  assert.equal(paired.ok, true);
  const deviceId = paired.ok ? paired.deviceId : '';
  const row = db
    .prepare('SELECT owner_user_id FROM assistant_companion_devices WHERE device_id = ?')
    .get(deviceId) as { owner_user_id: string };
  assert.equal(row.owner_user_id, 'alice', 'dono do pareamento persistido no SQLite');
  resetCompanionTokenStore();
});
