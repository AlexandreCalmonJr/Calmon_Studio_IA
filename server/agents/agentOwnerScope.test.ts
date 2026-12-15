import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_MEMORY_KEY_SEPARATOR,
  LEGACY_OWNER_USER_ID,
  agentMemoryKey,
  agentRouteOwnerUserId,
  findAgentRouteForOwner,
  listAgentRoutesForOwner,
  normalizeOwnerUserId,
  normalizePersistedAgentMemoryEntries,
  normalizePersistedAgentRoutes,
  removeAgentRouteForOwner,
  splitAgentMemoryKey,
  upsertAgentRouteForOwner,
} from './agentOwnerScope.ts';

test('owner scope: chave composta de memória separa donos e papéis iguais', () => {
  const alice = agentMemoryKey('alice', 'english_tutor');
  const bob = agentMemoryKey('bob', 'english_tutor');
  assert.notEqual(alice, bob);
  assert.ok(alice.includes(AGENT_MEMORY_KEY_SEPARATOR));
  assert.deepEqual(splitAgentMemoryKey(alice), { ownerUserId: 'alice', agentRole: 'english_tutor' });
  assert.equal(splitAgentMemoryKey('english_tutor'), null);
  assert.equal(normalizeOwnerUserId(''), LEGACY_OWNER_USER_ID);
});

test('owner scope: memórias persistidas antigas vão para o admin uma única vez', () => {
  const legacy = [
    ['english_tutor', [{ id: 'm1' }]],
    ['software_architect', [{ id: 'm2' }]],
  ];
  const first = normalizePersistedAgentMemoryEntries(legacy);
  assert.deepEqual(first, [
    [agentMemoryKey('admin', 'english_tutor'), [{ id: 'm1' }]],
    [agentMemoryKey('admin', 'software_architect'), [{ id: 'm2' }]],
  ]);
  // Idempotente: reexecutar sobre o resultado não duplica nem muda o dono.
  assert.deepEqual(normalizePersistedAgentMemoryEntries(first), first);
  // Uma entrada já de outro dono nunca é reatribuída ao admin.
  const alice = [[agentMemoryKey('alice', 'english_tutor'), [{ id: 'a1' }]]];
  assert.deepEqual(normalizePersistedAgentMemoryEntries(alice), alice);
});

test('owner scope: rotas de modelo são lidas/gravadas/apagadas por dono', () => {
  const legacy = [{ agent_role: 'english_tutor', model: 'legacy-model' }];
  const normalized = normalizePersistedAgentRoutes(legacy);
  assert.equal(agentRouteOwnerUserId(normalized[0]), LEGACY_OWNER_USER_ID);
  // Idempotente.
  assert.deepEqual(normalizePersistedAgentRoutes(normalized), normalized);

  const aliceEntry = { agent_role: 'english_tutor', model: 'alice-model' };
  const withAlice = upsertAgentRouteForOwner(normalized, 'alice', aliceEntry);
  const bobEntry = { agent_role: 'english_tutor', model: 'bob-model' };
  const withBoth = upsertAgentRouteForOwner(withAlice, 'bob', bobEntry);

  assert.deepEqual(listAgentRoutesForOwner(withBoth, 'alice').map((r) => r.model), ['alice-model']);
  assert.deepEqual(listAgentRoutesForOwner(withBoth, 'bob').map((r) => r.model), ['bob-model']);
  assert.deepEqual(listAgentRoutesForOwner(withBoth, 'admin').map((r) => r.model), ['legacy-model']);
  assert.equal(findAgentRouteForOwner(withBoth, 'alice', 'english_tutor')?.model, 'alice-model');
  assert.equal(findAgentRouteForOwner(withBoth, 'bob', 'english_tutor')?.model, 'bob-model');
  assert.equal(findAgentRouteForOwner(withBoth, 'carol', 'english_tutor'), null);

  const afterAliceDelete = removeAgentRouteForOwner(withBoth, 'alice', 'english_tutor');
  assert.equal(findAgentRouteForOwner(afterAliceDelete, 'alice', 'english_tutor'), null);
  assert.equal(findAgentRouteForOwner(afterAliceDelete, 'bob', 'english_tutor')?.model, 'bob-model');
  assert.equal(findAgentRouteForOwner(afterAliceDelete, 'admin', 'english_tutor')?.model, 'legacy-model');
});
