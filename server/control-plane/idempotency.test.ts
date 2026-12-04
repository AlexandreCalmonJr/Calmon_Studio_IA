import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimIdempotencyKey,
  releaseIdempotencyKey,
  resetIdempotency,
  stableIdempotencyKey,
} from './idempotency.ts';

test('bloqueia repetição dentro da janela e libera após expirar', () => {
  resetIdempotency();
  const now = 1_000_000;
  assert.equal(claimIdempotencyKey('k', 2_000, now), true);
  assert.equal(claimIdempotencyKey('k', 2_000, now + 500), false);
  assert.equal(claimIdempotencyKey('k', 2_000, now + 2_500), true);
});

test('release permite nova tentativa imediata', () => {
  resetIdempotency();
  const now = 2_000_000;
  assert.equal(claimIdempotencyKey('k2', 2_000, now), true);
  assert.equal(claimIdempotencyKey('k2', 2_000, now + 10), false);
  releaseIdempotencyKey('k2');
  assert.equal(claimIdempotencyKey('k2', 2_000, now + 20), true);
});

test('chave estável ignora a ordem dos argumentos', () => {
  const a = stableIdempotencyKey({
    userId: 'u',
    sessionId: 's',
    commandId: 'studio.media.play',
    args: { query: 'lofi', volume: 70 },
  });
  const b = stableIdempotencyKey({
    userId: 'u',
    sessionId: 's',
    commandId: 'studio.media.play',
    args: { volume: 70, query: 'lofi' },
  });
  assert.equal(a, b);
  const c = stableIdempotencyKey({
    userId: 'u',
    sessionId: 's',
    commandId: 'studio.media.play',
    args: { query: 'rock' },
  });
  assert.notEqual(a, c);
});

test('chaves diferentes não interferem entre si', () => {
  resetIdempotency();
  const now = 3_000_000;
  assert.equal(claimIdempotencyKey('a', 2_000, now), true);
  assert.equal(claimIdempotencyKey('b', 2_000, now), true);
  assert.equal(claimIdempotencyKey('a', 2_000, now + 10), false);
});
