import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisibilityPolling, type PollingTimers } from './usePollingWhileVisible';

interface FakeTimers {
  timers: PollingTimers;
  activeCount: () => number;
  intervals: () => number[];
  tick: () => void;
  clearCalls: () => number;
}

function createFakeTimers(): FakeTimers {
  let nextId = 1;
  let clearCalls = 0;
  const active = new Map<number, { handler: () => void; ms: number }>();

  const timers: PollingTimers = {
    setInterval(handler, ms) {
      const id = nextId++;
      active.set(id, { handler, ms });
      return id;
    },
    clearInterval(id) {
      clearCalls += 1;
      active.delete(id);
    },
  };

  return {
    timers,
    activeCount: () => active.size,
    intervals: () => [...active.values()].map((entry) => entry.ms),
    tick: () => active.forEach((entry) => entry.handler()),
    clearCalls: () => clearCalls,
  };
}

test('createVisibilityPolling agenda um único intervalo e limpa ao parar', () => {
  const fake = createFakeTimers();
  let calls = 0;
  const polling = createVisibilityPolling(() => {
    calls += 1;
  }, 4000, fake.timers);

  assert.equal(polling.isRunning(), false);
  polling.start();
  polling.start(); // idempotente: não duplica o timer
  assert.equal(polling.isRunning(), true);
  assert.equal(fake.activeCount(), 1);
  assert.deepEqual(fake.intervals(), [4000]);

  fake.tick();
  assert.equal(calls, 1);

  polling.stop();
  polling.stop(); // idempotente: não limpa duas vezes
  assert.equal(polling.isRunning(), false);
  assert.equal(fake.activeCount(), 0);
  assert.equal(fake.clearCalls(), 1);
});

test('createVisibilityPolling ignora intervalo inválido', () => {
  const fake = createFakeTimers();
  const polling = createVisibilityPolling(() => {}, 0, fake.timers);
  polling.start();
  assert.equal(polling.isRunning(), false);
  assert.equal(fake.activeCount(), 0);
});

test('callback usa sempre a versão mais recente passada ao agendador', () => {
  const fake = createFakeTimers();
  const seen: string[] = [];
  let current = () => seen.push('antigo');
  const polling = createVisibilityPolling(() => current(), 1000, fake.timers);

  polling.start();
  fake.tick();
  current = () => seen.push('novo');
  fake.tick();

  assert.deepEqual(seen, ['antigo', 'novo']);
  polling.stop();
});
