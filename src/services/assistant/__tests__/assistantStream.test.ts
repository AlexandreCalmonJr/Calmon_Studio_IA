import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeAssistantStream, parseAssistantSseFrame } from '../sessions/assistantStream.ts';

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test('parseAssistantSseFrame reconhece token, final e error', () => {
  assert.deepEqual(parseAssistantSseFrame('data: {"type":"token","chunk":"Olá"}'), {
    type: 'token',
    chunk: 'Olá',
  });
  assert.deepEqual(parseAssistantSseFrame('data: {"type":"final","reply":"ok","route":{}}'), {
    type: 'final',
    payload: { reply: 'ok', route: {} },
  });
  assert.deepEqual(parseAssistantSseFrame('data: {"type":"error","detail":"falhou"}'), {
    type: 'error',
    detail: 'falhou',
  });
});

test('parseAssistantSseFrame ignora comentários, pings e JSON inválido', () => {
  assert.equal(parseAssistantSseFrame(': keep-alive'), null);
  assert.equal(parseAssistantSseFrame('event: ping'), null);
  assert.equal(parseAssistantSseFrame('data: {not json'), null);
  assert.equal(parseAssistantSseFrame('data: {"type":"desconhecido"}'), null);
});

test('consumeAssistantStream acumula tokens e prioriza o reply do final', async () => {
  const seen: string[] = [];
  const body = streamFromChunks([
    'data: {"type":"token","chunk":"O "}\n\n',
    'data: {"type":"token","chunk":"Brasil"}',
    '\n\ndata: {"type":"final","reply":"O Brasil","route":{"actionKind":"chat"}}\n\n',
  ]);
  const outcome = await consumeAssistantStream(body, {
    onToken: (accumulated) => seen.push(accumulated),
  });

  assert.deepEqual(seen, ['O ', 'O Brasil']);
  assert.equal(outcome?.reply, 'O Brasil');
  assert.deepEqual(outcome?.payload?.route, { actionKind: 'chat' });
});

test('consumeAssistantStream lida com frames partidos e quebras CRLF', async () => {
  const body = streamFromChunks([
    'data: {"type":"token",\r\n',
    '"chunk":"linha 1"}\r\n\r\n',
    'data: {"type":"final","reply":"linha 1","llm":{"provider":"gemini"}}\r\n\r\n',
  ]);
  const outcome = await consumeAssistantStream(body);
  assert.equal(outcome?.reply, 'linha 1');
  assert.equal((outcome?.payload?.llm as { provider?: string } | undefined)?.provider, 'gemini');
});

test('consumeAssistantStream retorna payload determinístico sem tokens', async () => {
  const body = streamFromChunks([
    'data: {"type":"final","reply":"Resultado: 20.","route":{"actionKind":"alexa_calculo"}}\n\n',
  ]);
  const outcome = await consumeAssistantStream(body);
  assert.equal(outcome?.reply, 'Resultado: 20.');
  assert.deepEqual(outcome?.payload?.route, { actionKind: 'alexa_calculo' });
});

test('consumeAssistantStream lança erro quando o backend envia evento error', async () => {
  const body = streamFromChunks(['data: {"type":"error","detail":"provedor offline"}\n\n']);
  await assert.rejects(() => consumeAssistantStream(body), /provedor offline/);
});

test('consumeAssistantStream devolve null para corpo ausente ou vazio', async () => {
  assert.equal(await consumeAssistantStream(null), null);
  assert.equal(await consumeAssistantStream(streamFromChunks([])), null);
  assert.equal(await consumeAssistantStream(streamFromChunks([': keep-alive\n\n'])), null);
});
