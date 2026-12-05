import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiveAudioStream,
  blobToBase64,
  pickRecorderMimeType,
  type LiveAudioStreamPort,
} from '../voice/liveAudioStream';
import type { LiveAudioTranscript } from '../voice/liveSessionClient';

function fakePort(overrides: Partial<LiveAudioStreamPort> = {}) {
  const chunks: string[] = [];
  const calls: string[] = [];
  let transcripts: LiveAudioTranscript | null = { transcript: 'abrir o chat', provider: 'groq' };
  const port: LiveAudioStreamPort = {
    connected: true,
    async beginAudioTurn() {
      calls.push('begin');
      return { turnId: 'turn_1' };
    },
    pushAudioChunk(chunk) {
      chunks.push(chunk);
    },
    async endAudioTurn() {
      calls.push('end');
      if (!transcripts) throw new Error('sem transcrição');
      return transcripts;
    },
    cancelAudioTurn() {
      calls.push('cancel');
    },
    ...overrides,
  };
  return { port, chunks, calls, setTranscripts: (t: LiveAudioTranscript | null) => (transcripts = t) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('liveAudioStream: envia chunks em ordem e devolve a transcrição', async () => {
  const { port, chunks, calls } = fakePort();
  const stream = new LiveAudioStream({ live: port, mimeType: 'audio/webm;codecs=opus' });
  assert.equal(await stream.begin(), true);
  assert.equal(stream.isActive, true);

  stream.push(new Blob([new Uint8Array([1, 2, 3])]));
  stream.push(new Blob([new Uint8Array([4, 5])]));
  const result = await stream.finish();

  assert.equal(result?.transcript, 'abrir o chat');
  assert.equal(Buffer.from(chunks[0], 'base64').toString('hex'), '010203');
  assert.equal(Buffer.from(chunks[1], 'base64').toString('hex'), '0405');
  assert.deepEqual(calls, ['begin', 'end']);
  assert.equal(stream.isActive, false);
});

test('liveAudioStream: sem conexão ou com begin falhando não envia nada', async () => {
  const offline = fakePort({ connected: false });
  const withoutConnection = new LiveAudioStream({ live: offline.port, mimeType: 'audio/webm' });
  assert.equal(await withoutConnection.begin(), false);
  assert.equal(await withoutConnection.finish(), null);
  assert.deepEqual(offline.calls, ['cancel']);

  const failing = fakePort({
    async beginAudioTurn() {
      throw new Error('socket fechou');
    },
  });
  const logs: string[] = [];
  const broken = new LiveAudioStream({
    live: failing.port,
    mimeType: 'audio/webm',
    onLog: (line) => logs.push(line),
  });
  assert.equal(await broken.begin(), false);
  broken.push(new Blob([new Uint8Array([9])]));
  await flush();
  assert.equal(failing.chunks.length, 0);
  assert.equal(await broken.finish(), null);
  assert.ok(logs.some((line) => line.includes('usando /voice/transcribe')));
});

test('liveAudioStream: sem transcrição no servidor libera o fallback HTTP', async () => {
  const { port, setTranscripts } = fakePort();
  setTranscripts(null as unknown as LiveAudioTranscript);
  const stream = new LiveAudioStream({ live: port, mimeType: 'audio/webm' });
  await stream.begin();
  stream.push(new Blob([new Uint8Array([1])]));

  // endAudioTurn lança quando não há transcrição; o helper devolve null.
  assert.equal(await stream.finish(), null);
  assert.equal(stream.isActive, false);
});

test('liveAudioStream: cancel descarta o turno e ignora chunks posteriores', async () => {
  const { port, chunks, calls } = fakePort();
  const stream = new LiveAudioStream({ live: port, mimeType: 'audio/webm' });
  await stream.begin();
  stream.push(new Blob([new Uint8Array([1])]));
  stream.cancel();
  assert.equal(stream.isActive, false);
  stream.push(new Blob([new Uint8Array([2])]));
  await flush();
  assert.deepEqual(calls, ['begin', 'cancel']);
  // O chunk que ainda estava na fila é descartado junto com o turno.
  assert.equal(chunks.length, 0);
});

test('liveAudioStream: pushBytes envia frames PCM em ordem e base64 correto', async () => {
  const { port, chunks } = fakePort();
  const stream = new LiveAudioStream({ live: port, mimeType: 'audio/pcm;rate=16000' });
  await stream.begin();
  stream.pushBytes(new Uint8Array([1, 2]));
  stream.pushBytes(new Uint8Array([3, 4]));
  assert.equal(Buffer.from(chunks[0], 'base64').toString('hex'), '0102');
  assert.equal(Buffer.from(chunks[1], 'base64').toString('hex'), '0304');
  await stream.finish();
});

test('liveAudioStream: pushBytes é ignorado depois do cancelamento', async () => {
  const { port, chunks } = fakePort();
  const stream = new LiveAudioStream({ live: port, mimeType: 'audio/pcm;rate=16000' });
  await stream.begin();
  stream.cancel();
  stream.pushBytes(new Uint8Array([9]));
  assert.equal(chunks.length, 0);
});

test('liveAudioStream: escolhe o mime suportado e converte blob em base64', async () => {
  assert.equal(pickRecorderMimeType((candidate) => candidate === 'audio/webm'), 'audio/webm');
  assert.equal(
    pickRecorderMimeType((candidate) => candidate.startsWith('audio/ogg')),
    'audio/ogg;codecs=opus'
  );
  assert.equal(
    pickRecorderMimeType(() => {
      throw new Error('boom');
    }),
    'audio/webm'
  );
  const base64 = await blobToBase64(new Blob([new TextEncoder().encode('hello')]));
  assert.equal(Buffer.from(base64, 'base64').toString(), 'hello');
});
