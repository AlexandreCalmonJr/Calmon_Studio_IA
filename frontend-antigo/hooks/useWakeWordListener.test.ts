import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWakeWordSession,
  type SpeechRecognitionCtor,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionInstance,
  type SpeechRecognitionResultEventLike,
  type WakeWordTimers,
} from './useWakeWordListener';
import {
  subscribeDocumentVisibility,
  type WindowVisibilityBridge,
} from './usePageVisibility';

interface FakeRecognition extends SpeechRecognitionInstance {
  started: boolean;
  stopped: boolean;
  emitStart: () => void;
  emitResult: (event: SpeechRecognitionResultEventLike) => void;
  emitError: (event: SpeechRecognitionErrorEventLike) => void;
  emitEnd: () => void;
}

interface FakeRecognitionFactory {
  ctor: SpeechRecognitionCtor;
  instances: FakeRecognition[];
}

function createFakeSpeechRecognition(): FakeRecognitionFactory {
  const instances: FakeRecognition[] = [];

  class FakeSpeechRecognition implements SpeechRecognitionInstance {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 0;
    onstart: (() => void) | null = null;
    onresult: ((event: SpeechRecognitionResultEventLike) => void) | null = null;
    onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
    onend: (() => void) | null = null;
    started = false;
    stopped = false;

    constructor() {
      instances.push(this as unknown as FakeRecognition);
    }

    start(): void {
      this.started = true;
    }

    stop(): void {
      this.stopped = true;
    }
  }

  return { ctor: FakeSpeechRecognition, instances: instances };
}

function asFake(instance: SpeechRecognitionInstance): FakeRecognition {
  const fake = instance as FakeRecognition;
  fake.emitStart = () => fake.onstart?.();
  fake.emitResult = (event) => fake.onresult?.(event);
  fake.emitError = (event) => fake.onerror?.(event);
  fake.emitEnd = () => fake.onend?.();
  return fake;
}

interface FakeTimers {
  timers: WakeWordTimers;
  pendingDelays: () => number[];
  pendingCount: () => number;
  runNext: () => void;
}

function createFakeTimers(): FakeTimers {
  let nextId = 1;
  const pending = new Map<number, { handler: () => void; ms: number }>();

  return {
    timers: {
      setTimeout(handler, ms) {
        const id = nextId++;
        pending.set(id, { handler, ms });
        return id;
      },
      clearTimeout(id) {
        pending.delete(id);
      },
    },
    pendingDelays: () => [...pending.values()].map((entry) => entry.ms),
    pendingCount: () => pending.size,
    runNext() {
      const next = pending.entries().next();
      if (next.done) return;
      const [id, entry] = next.value;
      pending.delete(id);
      entry.handler();
    },
  };
}

interface FakeDocument {
  visibilityState: 'visible' | 'hidden';
  documentElement: { classList: { toggle: () => boolean } };
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  setVisibility: (next: 'visible' | 'hidden') => void;
}

function createFakeDocument(): FakeDocument {
  const listeners = new Set<() => void>();
  const fake: FakeDocument = {
    visibilityState: 'visible',
    documentElement: { classList: { toggle: () => false } },
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
    setVisibility(next) {
      fake.visibilityState = next;
      listeners.forEach((listener) => listener());
    },
  };
  return fake;
}

const noopBridge: WindowVisibilityBridge = {
  onMainWindowVisibilityChange: () => () => {},
};

function createClock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
}

test('inicia uma única sessão e configura o reconhecedor', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
  });

  session.start();
  session.start(); // idempotente: não cria uma segunda sessão

  assert.equal(fake.instances.length, 1);
  assert.equal(fake.instances[0].started, true);
  assert.equal(fake.instances[0].lang, 'pt-BR');
  assert.equal(fake.instances[0].continuous, true);
  assert.equal(session.isActive(), true);
});

test('onend agenda o reinício pelo timer (nunca em loop imediato)', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const clock = createClock();
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
    now: clock.now,
  });

  session.start();
  asFake(fake.instances[0]).emitStart();
  clock.advance(10_000); // sessão saudável
  asFake(fake.instances[0]).emitEnd();

  assert.equal(fake.instances.length, 1);
  assert.deepEqual(timers.pendingDelays(), [900]);

  timers.runNext();
  assert.equal(fake.instances.length, 2);
  assert.equal(timers.pendingCount(), 0);
});

test('sessões que morrem logo após iniciar entram em backoff até o teto', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const clock = createClock();
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
    now: clock.now,
    baseRestartDelayMs: 900,
    maxRestartDelayMs: 3_000,
    minHealthySessionMs: 8_000,
  });

  session.start();
  const delays: number[] = [];
  for (let round = 0; round < 4; round += 1) {
    // Curta demais: encerra sem avançar o relógio.
    asFake(fake.instances[fake.instances.length - 1]).emitEnd();
    delays.push(timers.pendingDelays()[0]);
    timers.runNext();
  }

  assert.deepEqual(delays, [900, 1_800, 3_000, 3_000]);
});

test('resultado válido zera o backoff e reinício pós-sessão saudável volta ao atraso base', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const clock = createClock();
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
    now: clock.now,
    baseRestartDelayMs: 900,
    maxRestartDelayMs: 3_000,
    minHealthySessionMs: 8_000,
  });

  session.start();
  asFake(fake.instances[0]).emitEnd(); // curta → agenda 900, próximo atraso 1800
  timers.runNext();
  asFake(fake.instances[1]).emitResult({ resultIndex: 0, results: [] }); // saudável
  asFake(fake.instances[1]).emitEnd();
  assert.deepEqual(timers.pendingDelays(), [900]);
});

test('stop libera o microfone, limpa handlers e cancela o reinício pendente', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const clock = createClock();
  const listening: boolean[] = [];
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
    now: clock.now,
    onListeningChange: (next) => listening.push(next),
  });

  // Ativo: stop encerra o reconhecedor e solta o microfone.
  session.start();
  const rec = asFake(fake.instances[0]);
  rec.emitStart();
  session.stop();
  assert.equal(rec.stopped, true);
  assert.equal(rec.onend, null);
  assert.equal(rec.onresult, null);
  assert.equal(rec.onerror, null);
  assert.equal(session.isActive(), false);
  assert.deepEqual(listening, [true, false]);

  // Depois de um onend, stop apenas cancela o reinício agendado.
  session.start();
  const next = asFake(fake.instances[1]);
  next.emitStart();
  next.emitEnd();
  assert.equal(timers.pendingCount(), 1);

  session.stop();
  assert.equal(timers.pendingCount(), 0);
  assert.equal(next.onend, null);

  // onend do reconhecedor antigo não agenda nada após o stop.
  next.emitEnd();
  assert.equal(timers.pendingCount(), 0);
  assert.equal(fake.instances.length, 2);
});

test('documento oculto derruba a sessão e ao voltar uma nova sessão é iniciada', () => {
  const fake = createFakeSpeechRecognition();
  const timers = createFakeTimers();
  const doc = createFakeDocument();
  const session = createWakeWordSession({
    ctor: fake.ctor,
    timers: timers.timers,
    lang: 'pt-BR',
  });

  session.start();
  assert.equal(fake.instances.length, 1);

  // Mesmo fio que o hook usa: visibilidade controla start/stop da sessão.
  const unsubscribe = subscribeDocumentVisibility(
    doc as unknown as Document,
    (visible) => {
      if (visible) session.start();
      else session.stop();
    },
    noopBridge
  );

  doc.setVisibility('hidden');
  assert.equal(asFake(fake.instances[0]).stopped, true);
  assert.equal(session.isActive(), false);

  // Oculto: nenhum reinício é agendado.
  asFake(fake.instances[0]).emitEnd();
  assert.equal(timers.pendingCount(), 0);

  doc.setVisibility('visible');
  assert.equal(session.isActive(), true);
  assert.equal(fake.instances.length, 2);
  assert.equal(fake.instances[1].started, true);

  unsubscribe();
});
