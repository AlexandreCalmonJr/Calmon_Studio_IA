import test from 'node:test';
import assert from 'node:assert/strict';
import { createBargeInController } from '../voice/bargeInController.ts';

function makeFakeMonitor(started = true) {
  const calls = { start: 0, stop: 0 };
  let fire: (() => void) | null = null;
  const monitor = {
    calls,
    async start() {
      calls.start += 1;
      return started;
    },
    stop() {
      calls.stop += 1;
    },
    fire: () => fire?.(),
  };
  const createMonitor = (onBargeIn: () => void) => {
    fire = onBargeIn;
    return monitor;
  };
  return { monitor, createMonitor };
}

function makePorts() {
  const order: string[] = [];
  return {
    order,
    ports: {
      stopAudio: () => order.push('stopAudio'),
      notifyLive: () => order.push('notifyLive'),
      resumeListening: () => order.push('resumeListening'),
    },
  };
}

test('barge-in dispara stopAudio → notifyLive → resumeListening uma única vez', async () => {
  const { monitor, createMonitor } = makeFakeMonitor();
  const { order, ports } = makePorts();
  const controller = createBargeInController(ports, { createMonitor });

  assert.equal(await controller.start(), true);
  assert.equal(controller.isActive, true);

  monitor.fire();
  assert.deepEqual(order, ['stopAudio', 'notifyLive', 'resumeListening']);
  assert.equal(controller.isActive, false);
  assert.equal(monitor.calls.stop, 1);

  // Novo frame do mesmo turno não reabre o microfone de novo.
  monitor.fire();
  assert.deepEqual(order, ['stopAudio', 'notifyLive', 'resumeListening']);
});

test('sem monitor (microfone/AEC indisponível) nada é interrompido', async () => {
  const { monitor, createMonitor } = makeFakeMonitor(false);
  const { order, ports } = makePorts();
  const controller = createBargeInController(ports, { createMonitor });

  assert.equal(await controller.start(), false);
  assert.equal(controller.isActive, false);
  assert.equal(monitor.calls.stop, 1, 'monitor que não ligou é descartado');
  monitor.fire();
  assert.deepEqual(order, []);
});

test('stop() antes do disparo impede a interrupção e desliga o monitor', async () => {
  const { monitor, createMonitor } = makeFakeMonitor();
  const { order, ports } = makePorts();
  const controller = createBargeInController(ports, { createMonitor });

  await controller.start();
  controller.stop();
  assert.equal(monitor.calls.stop, 1);

  monitor.fire();
  assert.deepEqual(order, []);
  assert.equal(controller.isActive, false);
});

test('falha ao ligar o monitor não lança e mantém o barge-in manual', async () => {
  const controller = createBargeInController(
    { stopAudio: () => undefined, resumeListening: () => undefined },
    {
      createMonitor: () => ({
        start: async () => {
          throw new Error('sem permissão');
        },
        stop: () => undefined,
      }),
    }
  );
  assert.equal(await controller.start(), false);
  assert.equal(controller.isActive, false);
});

test('portas que lançam erro não impedem as seguintes', () => {
  const order: string[] = [];
  let fire: (() => void) | null = null;
  const controller = createBargeInController(
    {
      stopAudio: () => {
        order.push('stopAudio');
        throw new Error('audio quebrado');
      },
      notifyLive: () => order.push('notifyLive'),
      resumeListening: () => order.push('resumeListening'),
    },
    {
      createMonitor: (onBargeIn) => {
        fire = onBargeIn;
        return { start: async () => true, stop: () => undefined };
      },
    }
  );

  return controller.start().then(() => {
    fire?.();
    assert.deepEqual(order, ['stopAudio', 'notifyLive', 'resumeListening']);
  });
});
