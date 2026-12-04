import test from 'node:test';
import assert from 'node:assert/strict';
import { resetControlPlaneState } from './state.ts';
import { handleLiveMessage, resetLiveTransport } from './liveTransport.ts';

function socket() {
  const sent: Array<{ type: string; payload: any }> = [];
  return {
    readyState: 1,
    send: (data: string) => sent.push(JSON.parse(data)),
    sent,
  };
}

test('live.start cria sessão e live.text executa o pipeline do assistente', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();

  await handleLiveMessage(
    ws,
    { type: 'live.start', payload: { mode: 'live' } },
    { userId: 'u1' }
  );
  const started = ws.sent.find((event) => event.type === 'live.started');
  assert.ok(started);
  const sessionId = started?.payload.session.id as string;
  assert.match(sessionId, /^live_/);

  const calls: Array<{ prompt: string; sessionId: string }> = [];
  await handleLiveMessage(
    ws,
    { type: 'live.text', payload: { session_id: sessionId, prompt: 'abre o design studio' } },
    {
      userId: 'u1',
      fetchAssistant: async (input) => {
        calls.push({ prompt: input.prompt, sessionId: input.sessionId });
        return { reply: 'Abrindo o Design Studio.' };
      },
    }
  );

  assert.deepEqual(calls, [{ prompt: 'abre o design studio', sessionId }]);
  assert.ok(ws.sent.some((event) => event.type === 'live.thinking'));
  const reply = ws.sent.find((event) => event.type === 'live.reply');
  assert.equal(reply?.payload.reply, 'Abrindo o Design Studio.');
  assert.equal(reply?.payload.action, null);
});

test('live.reply entrega a navegação com a mesma forma de /voice/converse', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'u3' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;

  await handleLiveMessage(
    ws,
    { type: 'live.text', payload: { session_id: sessionId, prompt: 'abre o chat' } },
    { userId: 'u3', fetchAssistant: async () => ({ reply: 'Abrindo o Chat.' }) }
  );

  const reply = ws.sent.find((event) => event.type === 'live.reply');
  assert.deepEqual(reply?.payload.action, { type: 'navigate', tab: 'chat' });
});

test('barge-in interrompe, mute/mode mudam o estado e stop encerra', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'u2' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;

  await handleLiveMessage(ws, { type: 'live.barge_in', payload: { session_id: sessionId } }, { userId: 'u2' });
  assert.ok(ws.sent.some((event) => event.type === 'live.interrupted'));

  await handleLiveMessage(ws, { type: 'live.mute', payload: { session_id: sessionId, muted: true } }, { userId: 'u2' });
  const muted = ws.sent.find((event) => event.type === 'live.muted');
  assert.equal(muted?.payload.session.status, 'muted');

  await handleLiveMessage(
    ws,
    { type: 'live.mode', payload: { session_id: sessionId, mode: 'discreet' } },
    { userId: 'u2' }
  );
  const mode = ws.sent.find((event) => event.type === 'live.mode_changed');
  assert.equal(mode?.payload.session.mode, 'discreet');

  await handleLiveMessage(ws, { type: 'live.stop', payload: { session_id: sessionId } }, { userId: 'u2' });
  const stopped = ws.sent.find((event) => event.type === 'live.stopped');
  assert.equal(stopped?.payload.session.status, 'closed');
});

test('live.audio.begin/chunk/end transcreve o buffer e devolve o texto', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'audio-user' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;

  const calls: Array<{ audioBase64: string; mimeType: string; language: string }> = [];
  const ctx = {
    userId: 'audio-user',
    transcribeAudio: async (input: { audioBase64: string; mimeType: string; language: string }) => {
      calls.push(input);
      return { transcript: 'abrir o chat', provider: 'test' };
    },
  };

  const begin = handleLiveMessage(
    ws,
    {
      type: 'live.audio.begin',
      payload: { session_id: sessionId, turn_id: 'turn_test', mime_type: 'audio/webm;codecs=opus' },
    },
    ctx
  );
  await begin;
  const started = ws.sent.find((event) => event.type === 'live.audio.started');
  assert.equal(started?.payload.turn_id, 'turn_test');

  await handleLiveMessage(
    ws,
    {
      type: 'live.audio.chunk',
      payload: {
        session_id: sessionId,
        turn_id: 'turn_test',
        audio_base64: Buffer.from('hello ').toString('base64'),
      },
    },
    ctx
  );
  await handleLiveMessage(
    ws,
    {
      type: 'live.audio.chunk',
      payload: {
        session_id: sessionId,
        turn_id: 'turn_test',
        chunk: Buffer.from('world').toString('base64'),
      },
    },
    ctx
  );

  await handleLiveMessage(
    ws,
    { type: 'live.audio.end', payload: { session_id: sessionId, turn_id: 'turn_test' } },
    ctx
  );

  assert.equal(calls.length, 1);
  assert.equal(Buffer.from(calls[0].audioBase64, 'base64').toString(), 'hello world');
  assert.equal(calls[0].mimeType, 'audio/webm');
  assert.equal(calls[0].language, 'pt');
  const processing = ws.sent.find((event) => event.type === 'live.audio.processing');
  assert.equal(processing?.payload.bytes, 11);
  const transcript = ws.sent.find((event) => event.type === 'live.audio.transcript');
  assert.equal(transcript?.payload.transcript, 'abrir o chat');
  assert.equal(transcript?.payload.provider, 'test');
});

test('live.audio valida mime, ordem do turno e barge-in descarta o buffer', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'u4' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;
  const ctx = { userId: 'u4', transcribeAudio: async () => ({ transcript: 'não deveria', provider: 'test' }) };

  await handleLiveMessage(
    ws,
    { type: 'live.audio.begin', payload: { session_id: sessionId, mime_type: 'video/mp4' } },
    ctx
  );
  assert.ok(ws.sent.some((event) => event.type === 'live.error' && event.payload.error === 'unsupported_audio_mime'));

  await handleLiveMessage(
    ws,
    { type: 'live.audio.begin', payload: { session_id: sessionId, turn_id: 'a', mime_type: 'audio/webm' } },
    ctx
  );
  await handleLiveMessage(
    ws,
    { type: 'live.audio.chunk', payload: { session_id: sessionId, turn_id: 'b', audio_base64: 'aGVsbG8=' } },
    ctx
  );
  assert.ok(ws.sent.some((event) => event.type === 'live.error' && event.payload.error === 'audio_turn_mismatch'));

  await handleLiveMessage(ws, { type: 'live.barge_in', payload: { session_id: sessionId } }, ctx);
  await handleLiveMessage(
    ws,
    { type: 'live.audio.end', payload: { session_id: sessionId, turn_id: 'a' } },
    ctx
  );
  assert.ok(ws.sent.some((event) => event.type === 'live.error' && event.payload.error === 'audio_turn_not_started'));
  assert.equal(ws.sent.some((event) => event.type === 'live.audio.transcript'), false);
});

test('live.audio.chunk sem begin e áudio vazio viram erro claro', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'u5' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;

  await handleLiveMessage(
    ws,
    { type: 'live.audio.chunk', payload: { session_id: sessionId, audio_base64: 'aGVsbG8=' } },
    { userId: 'u5' }
  );
  assert.ok(ws.sent.some((event) => event.type === 'live.error' && event.payload.error === 'audio_turn_not_started'));

  await handleLiveMessage(
    ws,
    { type: 'live.audio.begin', payload: { session_id: sessionId, turn_id: 'vazio' } },
    { userId: 'u5' }
  );
  await handleLiveMessage(
    ws,
    { type: 'live.audio.end', payload: { session_id: sessionId, turn_id: 'vazio' } },
    { userId: 'u5' }
  );
  assert.ok(ws.sent.some((event) => event.type === 'live.error' && event.payload.error === 'empty_audio'));
});

test('sessão de outro usuário é rejeitada e áudio legado cai no fallback HTTP', async () => {
  resetControlPlaneState();
  resetLiveTransport();
  const ws = socket();
  await handleLiveMessage(ws, { type: 'live.start', payload: {} }, { userId: 'dono' });
  const sessionId = ws.sent.find((event) => event.type === 'live.started')?.payload.session.id as string;

  await handleLiveMessage(
    ws,
    { type: 'live.text', payload: { session_id: sessionId, prompt: 'oi' } },
    { userId: 'intruso', fetchAssistant: async () => ({ reply: 'não deveria' }) }
  );
  const error = ws.sent.find((event) => event.type === 'live.error');
  assert.equal(error?.payload.error, 'session_not_found');

  await handleLiveMessage(
    ws,
    { type: 'live.audio', payload: { session_id: sessionId } },
    { userId: 'dono' }
  );
  const fallback = ws.sent.find((event) => event.type === 'live.fallback');
  assert.equal(fallback?.payload.reason, 'audio_uses_http_transport');
});
