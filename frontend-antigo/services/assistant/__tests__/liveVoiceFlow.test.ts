import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startLiveVoiceFlow,
  type LiveVoiceCaptureHandlers,
  type LiveVoiceCaptureLike,
  type LiveVoiceClientLike,
} from '../voice/liveVoiceFlow.ts';

function makeCapture(result: boolean) {
  const state = { start: 0, stop: 0, cancel: 0, handlers: null as LiveVoiceCaptureHandlers | null };
  const capture: LiveVoiceCaptureLike = {
    async start() {
      state.start += 1;
      return result;
    },
    stop() {
      state.stop += 1;
    },
    cancel() {
      state.cancel += 1;
    },
  };
  return { capture, state };
}

function makeClient(overrides: Partial<LiveVoiceClientLike> = {}) {
  const calls = { start: 0 };
  const client = {
    connected: false,
    async start() {
      calls.start += 1;
      return {};
    },
    ...overrides,
  } as LiveVoiceClientLike & { connected: boolean };
  return { client, calls };
}

function makeHandlers() {
  const log: string[] = [];
  const handlers: LiveVoiceCaptureHandlers = {
    onTranscript: (text) => log.push(`transcript:${text}`),
    onFallback: () => log.push('fallback'),
    onError: (message) => log.push(`error:${message}`),
    onListeningChange: (listening) => log.push(`listening:${listening}`),
  };
  return { handlers, log };
}

test('fluxo Live: capacidade indisponível mantém o Web Speech', async () => {
  const { handlers } = makeHandlers();
  let created = false;
  const result = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: false }),
      getClient: () => makeClient().client,
      createCapture: () => {
        created = true;
        return makeCapture(true).capture;
      },
    },
    handlers
  );
  assert.equal(result.status, 'unavailable');
  assert.equal(created, false);
});

test('fluxo Live: conecta o cliente e inicia a captura', async () => {
  const { client, calls } = makeClient({ connected: false });
  const { capture, state } = makeCapture(true);
  const { handlers } = makeHandlers();

  const result = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () => client,
      createCapture: (_client, givenHandlers) => {
        state.handlers = givenHandlers;
        return capture;
      },
    },
    handlers
  );

  assert.equal(result.status, 'started');
  assert.equal(result.capture, capture);
  assert.equal(calls.start, 1, 'sessão Live é aberta quando ainda não há conexão');
  assert.equal(state.start, 1);
});

test('fluxo Live: cliente já conectado não abre nova sessão', async () => {
  const { client, calls } = makeClient({ connected: true });
  const { capture } = makeCapture(true);
  const result = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () => client,
      createCapture: () => capture,
    },
    makeHandlers().handlers
  );
  assert.equal(result.status, 'started');
  assert.equal(calls.start, 0);
});

test('fluxo Live: captura que não inicia cai no fallback e é descartada', async () => {
  const { capture, state } = makeCapture(false);
  const result = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () => makeClient({ connected: true }).client,
      createCapture: () => capture,
    },
    makeHandlers().handlers
  );
  assert.equal(result.status, 'failed');
  assert.equal(result.capture, undefined);
  // Quem desmonta recursos parciais é o start() da própria captura.
  assert.equal(state.cancel, 0);
});

test('fluxo Live: erro ao abrir o WebSocket cai no fallback sem lançar', async () => {
  const result = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () => makeClient().client,
      createCapture: () => makeCapture(true).capture,
    },
    makeHandlers().handlers
  );
  // O fake conecta; agora forçamos falha no start do cliente.
  const failing = await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () =>
        ({
          connected: false,
          start: async () => {
            throw new Error('ws caiu');
          },
        }) as LiveVoiceClientLike,
      createCapture: () => makeCapture(true).capture,
    },
    makeHandlers().handlers
  );
  assert.equal(result.status, 'started');
  assert.equal(failing.status, 'failed');
});

test('fluxo Live: repassa transcrição, fallback e estado de escuta ao HUD', async () => {
  const { client } = makeClient({ connected: true });
  const { capture, state } = makeCapture(true);
  const { handlers, log } = makeHandlers();

  await startLiveVoiceFlow(
    {
      capabilityCheck: () => ({ available: true }),
      getClient: () => client,
      createCapture: (_client, givenHandlers) => {
        state.handlers = givenHandlers;
        return capture;
      },
    },
    handlers
  );

  state.handlers?.onListeningChange(true);
  state.handlers?.onTranscript('bom dia');
  state.handlers?.onFallback(new Blob(['wav'], { type: 'audio/wav' }), 'audio/wav');
  state.handlers?.onError('mic negado');

  assert.deepEqual(log, [
    'listening:true',
    'transcript:bom dia',
    'fallback',
    'error:mic negado',
  ]);
});
