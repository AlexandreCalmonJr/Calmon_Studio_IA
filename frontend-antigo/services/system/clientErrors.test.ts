import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClientErrorPayload, createClientErrorGate } from './clientErrors';

test('buildClientErrorPayload trunca campos dentro do schema do servidor', () => {
  const payload = buildClientErrorPayload({
    source: 's'.repeat(120),
    message: 'm'.repeat(700),
    stack: 't'.repeat(2500),
  });
  assert.equal(payload.source.length, 64);
  assert.equal(payload.message.length, 500);
  assert.equal(payload.stack?.length, 2000);
});

test('buildClientErrorPayload sempre devolve mensagem útil', () => {
  assert.equal(buildClientErrorPayload({ message: '   ' }).message, 'Erro desconhecido no cliente');
  assert.equal(buildClientErrorPayload({ message: undefined }).message, 'Erro desconhecido no cliente');
});

test('createClientErrorGate deduplica o mesmo erro e libera após a janela', () => {
  let now = 1_000;
  const gate = createClientErrorGate({ windowMs: 30_000, now: () => now });
  assert.equal(gate.accept('boom'), true);
  assert.equal(gate.accept('boom'), false);
  now += 29_999;
  assert.equal(gate.accept('boom'), false);
  now += 2;
  assert.equal(gate.accept('boom'), true);
  assert.equal(gate.accept('outro'), true);
});
