import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearPendingIntent,
  getPendingIntent,
  matchPendingOption,
  pendingIntentExpired,
  resetPendingIntents,
  resolvePendingValue,
  setPendingIntent,
  touchPendingIntent,
} from './pendingIntentStore.ts';

function seed(overrides: Record<string, unknown> = {}) {
  return setPendingIntent({
    userId: 'u1',
    sessionId: 's1',
    commandId: 'nav.open',
    capabilityId: 'studio.navigation.open',
    title: 'Abrir módulo',
    slot: 'module',
    args: {},
    questionPt: 'Qual módulo você quer abrir?',
    options: ['Design Studio', 'Creative Studio', 'Agentes'],
    ...overrides,
  });
}

test('guarda, lê e limpa a intenção pendente por sessão', () => {
  resetPendingIntents();
  seed();
  const found = getPendingIntent('u1', 's1');
  assert.ok(found);
  assert.equal(found?.commandId, 'nav.open');
  assert.equal(getPendingIntent('u1', 'outra'), null);
  assert.equal(clearPendingIntent('u1', 's1'), true);
  assert.equal(getPendingIntent('u1', 's1'), null);
});

test('expira após o TTL', () => {
  resetPendingIntents();
  const record = seed();
  const later = record.updatedAt + 3 * 60_000;
  assert.equal(getPendingIntent('u1', 's1', later), null);
});

test('matchPendingOption aceita opção exata e parcial única', () => {
  assert.equal(matchPendingOption(['Design Studio', 'Agentes'], 'design studio'), 'Design Studio');
  assert.equal(matchPendingOption(['Design Studio', 'Agentes'], 'agentes'), 'Agentes');
  assert.equal(matchPendingOption(['Design Studio', 'Creative Studio'], 'studio'), null);
  assert.equal(matchPendingOption(['Design Studio'], 'inexistente'), null);
});

test('resolvePendingValue traduz aliases PT-BR para o módulo canônico', () => {
  const record = seed();
  assert.equal(resolvePendingValue(record, 'design'), 'design');
  assert.equal(resolvePendingValue(record, 'estúdio criativo'), 'creative_studio');
  assert.equal(resolvePendingValue(record, 'Creative Studio'), 'creative_studio');
  assert.equal(resolvePendingValue(record, '???'), null);
});

test('pendingIntentExpired respeita tentativas e TTL', () => {
  resetPendingIntents();
  const record = seed();
  assert.equal(pendingIntentExpired(record), false);
  touchPendingIntent(record);
  assert.equal(pendingIntentExpired(record), false);
  touchPendingIntent(record);
  assert.equal(pendingIntentExpired(record), true);
});
