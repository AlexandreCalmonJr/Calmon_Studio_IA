import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LiveSessionClient,
  LiveSessionError,
  type LiveServerMessage,
  type LiveSocketLike,
  type LiveStartResult,
} from '../voice/liveSessionClient.ts';

class FakeSocket implements LiveSocketLike {
  readyState = 0;
  sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emit(message: LiveServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  lastType(): string | undefined {
    return this.sent[this.sent.length - 1]?.type;
  }
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'live_test',
    userId: 'user_1',
    status: 'active',
    transport: 'websocket',
    mode: 'live',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    fallbackToText: true,
    toolCalls: 0,
    ...overrides,
  };
}

function createClient() {
  const sockets: FakeSocket[] = [];
  const client = new LiveSessionClient({
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    heartbeatMs: 0,
    requestTimeoutMs: 1_000,
  });
  return { client, sockets };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function openStarted(client: LiveSessionClient, sockets: FakeSocket[]): Promise<LiveStartResult> {
  const startPromise = client.start('live');
  const socket = sockets[0];
  assert.ok(socket, 'socket não foi criado');
  socket.open();
  await flush();
  assert.equal(socket.lastType(), 'live.start');
  socket.emit({ type: 'live.started', payload: { session: session() } });
  return startPromise;
}

test('LiveSessionClient: sessão, texto, mute, modo, áudio e stop', async () => {
  const { client, sockets } = createClient();
  const started = await openStarted(client, sockets);
  const socket = sockets[0];

  assert.equal(started.session.id, 'live_test');
  assert.equal(client.status, 'connected');
  assert.equal(client.sessionId, 'live_test');

  const textPromise = client.sendText('Quais módulos existem?');
  await flush();
  assert.equal(socket.lastType(), 'live.text');
  const textMessage = socket.sent[socket.sent.length - 1];
  assert.equal(textMessage.payload?.session_id, 'live_test');
  assert.equal(textMessage.payload?.prompt, 'Quais módulos existem?');
  socket.emit({ type: 'live.thinking', payload: { session_id: 'live_test' } });
  socket.emit({ type: 'live.reply', payload: { session_id: 'live_test', reply: 'Há 20 módulos.' } });
  const reply = await textPromise;
  assert.equal(reply.reply, 'Há 20 módulos.');

  const mutePromise = client.setMuted(true);
  await flush();
  assert.equal(socket.lastType(), 'live.mute');
  socket.emit({ type: 'live.muted', payload: { session: session({ status: 'muted' }) } });
  await mutePromise;
  assert.equal(client.muted, true);

  const modePromise = client.setMode('discreet');
  await flush();
  assert.equal(socket.lastType(), 'live.mode');
  socket.emit({
    type: 'live.mode_changed',
    payload: { session: session({ status: 'muted', mode: 'discreet' }) },
  });
  await modePromise;
  assert.equal(client.mode, 'discreet');

  const fallbackPromise = client.requestAudioFallback();
  await flush();
  assert.equal(socket.lastType(), 'live.audio');
  socket.emit({
    type: 'live.fallback',
    payload: {
      reason: 'audio_uses_http_transport',
      transcribe_endpoint: '/api/v1/voice/transcribe',
      tts_endpoint: '/api/v1/voice/tts',
    },
  });
  const fallback = await fallbackPromise;
  assert.equal(fallback.reason, 'audio_uses_http_transport');
  assert.equal(fallback.transcribe_endpoint, '/api/v1/voice/transcribe');

  const stopPromise = client.stop();
  await flush();
  assert.equal(socket.lastType(), 'live.stop');
  socket.emit({ type: 'live.stopped', payload: { session: session({ status: 'closed' }) } });
  await stopPromise;
  assert.equal(client.status, 'closed');
});

test('LiveSessionClient: streaming de áudio envia chunks e recebe transcrição', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const beginPromise = client.beginAudioTurn('audio/webm;codecs=opus');
  await flush();
  assert.equal(socket.lastType(), 'live.audio.begin');
  const beginMessage = socket.sent[socket.sent.length - 1];
  assert.equal(beginMessage.payload?.mime_type, 'audio/webm;codecs=opus');
  const proposedTurn = String(beginMessage.payload?.turn_id || '');
  assert.ok(proposedTurn.startsWith('turn_'));
  socket.emit({
    type: 'live.audio.started',
    payload: { session_id: 'live_test', turn_id: 'turn_server' },
  });
  const begun = await beginPromise;
  assert.equal(begun.turnId, 'turn_server');
  assert.equal(client.audioTurnId, 'turn_server');

  client.pushAudioChunk('aGVsbG8=');
  assert.equal(socket.lastType(), 'live.audio.chunk');
  assert.equal(socket.sent[socket.sent.length - 1].payload?.turn_id, 'turn_server');

  const endPromise = client.endAudioTurn();
  await flush();
  assert.equal(socket.lastType(), 'live.audio.end');
  socket.emit({
    type: 'live.audio.transcript',
    payload: { transcript: 'abrir o chat', provider: 'groq', model: 'whisper-large-v3-turbo' },
  });
  const transcript = await endPromise;
  assert.equal(transcript.transcript, 'abrir o chat');
  assert.equal(transcript.provider, 'groq');
  assert.equal(client.audioTurnId, null);
});

test('LiveSessionClient: barge-in cancela o turno de áudio ativo', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const beginPromise = client.beginAudioTurn();
  await flush();
  socket.emit({ type: 'live.audio.started', payload: { session_id: 'live_test', turn_id: 'turn_cancel' } });
  await beginPromise;

  const bargePromise = client.bargeIn();
  await flush();
  assert.ok(socket.sent.some((event) => event.type === 'live.audio.cancel'));
  assert.equal(socket.lastType(), 'live.barge_in');
  socket.emit({ type: 'live.interrupted', payload: { session_id: 'live_test' } });
  await bargePromise;
  assert.equal(client.audioTurnId, null);
  assert.throws(() => client.pushAudioChunk('aGVsbG8='), LiveSessionError);
});

test('LiveSessionClient: barge-in interrompe o turno em andamento', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const textPromise = client.sendText('faça algo demorado');
  const textRejection = assert.rejects(textPromise, (err: unknown) => {
    assert.ok(err instanceof LiveSessionError);
    assert.equal(err.code, 'barge_in');
    return true;
  });
  await flush();
  assert.equal(socket.lastType(), 'live.text');

  const bargePromise = client.bargeIn();
  await flush();
  assert.equal(socket.lastType(), 'live.barge_in');
  socket.emit({ type: 'live.interrupted', payload: { session_id: 'live_test' } });

  await bargePromise;
  await textRejection;
});

test('LiveSessionClient: queda do socket no meio do turno não permite fallback HTTP', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const textPromise = client.sendText('turno perdido');
  const textRejection = assert.rejects(textPromise, (err: unknown) => {
    assert.ok(err instanceof LiveSessionError);
    assert.equal(err.code, 'unavailable');
    assert.equal(err.canFallbackToHttp, false);
    return true;
  });
  await flush();
  socket.close();

  await textRejection;
  assert.equal(client.status, 'error');
});

test('LiveSessionClient: falha ao abrir o socket permite fallback HTTP', async () => {
  const client = new LiveSessionClient({
    createSocket: () => {
      throw new Error('socket bloqueado');
    },
    heartbeatMs: 0,
    requestTimeoutMs: 1_000,
  });

  await assert.rejects(client.start('live'), (err: unknown) => {
    assert.ok(err instanceof LiveSessionError);
    assert.equal(err.code, 'unavailable');
    assert.equal(err.canFallbackToHttp, true);
    assert.match(err.message, /socket bloqueado/);
    return true;
  });
  assert.equal(client.status, 'error');
});

test('LiveSessionClient: erro de sessão desconhecida reabre e repete uma vez', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const textPromise = client.sendText('turno após restart');
  await flush();
  assert.equal(socket.lastType(), 'live.text');
  socket.emit({ type: 'live.error', payload: { error: 'session_not_found' } });

  await flush();
  // O cliente reabre a sessão com live.start e aguarda a nova confirmação.
  assert.equal(socket.lastType(), 'live.start');
  socket.emit({ type: 'live.started', payload: { session: session({ id: 'live_retry' }) } });
  await flush();
  assert.equal(socket.lastType(), 'live.text');
  socket.emit({ type: 'live.reply', payload: { session_id: 'live_retry', reply: 'ok' } });

  const reply = await textPromise;
  assert.equal(reply.reply, 'ok');
  assert.equal(client.sessionId, 'live_retry');
});

test('LiveSessionClient: live.error sem detalhe vira erro de servidor sem fallback', async () => {
  const { client, sockets } = createClient();
  await openStarted(client, sockets);
  const socket = sockets[0];

  const textPromise = client.sendText('turno com erro');
  await flush();
  socket.emit({ type: 'live.error', payload: { error: 'assistant_failed', detail: 'boom' } });

  await assert.rejects(textPromise, (err: unknown) => {
    assert.ok(err instanceof LiveSessionError);
    assert.equal(err.code, 'server');
    assert.match(err.message, /boom/);
    assert.equal(err.canFallbackToHttp, false);
    return true;
  });
});

test('LiveSessionClient: dispose durante a conexão encerra o start pendente', async () => {
  const { client, sockets } = createClient();
  const startPromise = client.start('live');
  await flush();
  assert.ok(sockets[0], 'socket não foi criado');
  client.dispose();

  await assert.rejects(
    Promise.race([
      startPromise,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('start ficou pendente após dispose')), 500)
      ),
    ]),
    (err: unknown) => {
      assert.ok(err instanceof LiveSessionError);
      assert.equal(err.code, 'unavailable');
      return true;
    }
  );
});
