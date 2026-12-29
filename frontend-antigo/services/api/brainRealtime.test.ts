import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Contrato do WebSocket compartilhado do Calmon Realtime:
 * uma conexão por origem, contagem de assinantes, distribuição sem duplicatas
 * e reconexão única com backoff.
 */

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  url: string;
  readyState = FakeWebSocket.CONNECTING;
  closeCalls = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(event: unknown): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  serverClose(code = 1006): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
  }

  static reset(): void {
    FakeWebSocket.instances = [];
  }
}

const documentListeners = new Set<unknown>();

(globalThis as unknown as { window: unknown }).window = {
  location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000' },
  fetch: async () => ({ ok: true, json: async () => ({}) }),
  setTimeout: (handler: (...args: never[]) => void, timeout?: number, ...args: never[]) =>
    globalThis.setTimeout(handler, timeout, ...args),
  clearTimeout: (handle?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(handle),
};
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
(globalThis as unknown as { document: unknown }).document = {
  hidden: false,
  addEventListener: (type: string, callback: unknown) => {
    if (type === 'visibilitychange') documentListeners.add(callback);
  },
  removeEventListener: (type: string, callback: unknown) => {
    if (type === 'visibilitychange') documentListeners.delete(callback);
  },
};
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;

const { subscribecalmonRealtime } = await import('./brain');

test('usa um único WebSocket para N assinantes e entrega cada evento uma vez por callback', () => {
  FakeWebSocket.reset();
  const receivedA: string[] = [];
  const receivedB: string[] = [];
  const callbackA = (event: { type: string }) => receivedA.push(event.type);
  const callbackB = (event: { type: string }) => receivedB.push(event.type);

  const unsubA = subscribecalmonRealtime(callbackA);
  const unsubB = subscribecalmonRealtime(callbackB);
  const unsubADuplicate = subscribecalmonRealtime(callbackA);

  assert.equal(FakeWebSocket.instances.length, 1);
  const ws = FakeWebSocket.instances[0];
  ws.open();
  ws.emit({ type: 'brain_memory_updated', payload: { id: 'mem-1' } });

  assert.deepEqual(receivedA, ['brain_memory_updated']);
  assert.deepEqual(receivedB, ['brain_memory_updated']);

  unsubADuplicate();
  unsubA();
  unsubB();
});

test('unsubscribe parcial mantém a conexão e o cleanup é idempotente', () => {
  FakeWebSocket.reset();
  const receivedB: string[] = [];

  const unsubA = subscribecalmonRealtime(() => {});
  const unsubB = subscribecalmonRealtime((event) => receivedB.push(event.type));

  assert.equal(FakeWebSocket.instances.length, 1);
  const ws = FakeWebSocket.instances[0];
  ws.open();

  unsubA();
  assert.equal(ws.closeCalls, 0);

  ws.emit({ type: 'connected' });
  assert.deepEqual(receivedB, ['connected']);

  unsubB();
  assert.equal(ws.closeCalls, 1);
  assert.equal(documentListeners.size, 0);

  // Segunda chamada do mesmo unsubscribe não deve fechar de novo nem estourar.
  unsubB();
  unsubA();
  assert.equal(ws.closeCalls, 1);
});

test('fecha no último assinante e uma nova assinatura reabre a conexão', () => {
  FakeWebSocket.reset();
  const unsub = subscribecalmonRealtime(() => {});
  const first = FakeWebSocket.instances[0];
  unsub();
  assert.equal(first.closeCalls, 1);

  const unsubAgain = subscribecalmonRealtime(() => {});
  assert.equal(FakeWebSocket.instances.length, 2);
  unsubAgain();
  assert.equal(FakeWebSocket.instances[1].closeCalls, 1);
});

test('reconecta uma única vez com backoff e volta a distribuir aos assinantes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  FakeWebSocket.reset();
  const receivedA: string[] = [];
  const receivedB: string[] = [];

  const unsubA = subscribecalmonRealtime((event) => receivedA.push(event.type));
  const unsubB = subscribecalmonRealtime((event) => receivedB.push(event.type));

  const first = FakeWebSocket.instances[0];
  first.open();
  first.serverClose(1006);

  // Queda com N assinantes agenda apenas uma reconexão.
  assert.equal(FakeWebSocket.instances.length, 1);
  t.mock.timers.tick(2000);
  assert.equal(FakeWebSocket.instances.length, 2);

  const second = FakeWebSocket.instances[1];
  second.open();
  second.emit({ type: 'companion_update' });
  assert.deepEqual(receivedA, ['companion_update']);
  assert.deepEqual(receivedB, ['companion_update']);

  unsubA();
  unsubB();
});

test('rejeição de autenticação (1008) não entra em loop de reconexão', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  FakeWebSocket.reset();
  const unsub = subscribecalmonRealtime(() => {});

  const first = FakeWebSocket.instances[0];
  first.open();
  first.serverClose(1008);

  t.mock.timers.tick(30_000);
  assert.equal(FakeWebSocket.instances.length, 1);
  unsub();
});
