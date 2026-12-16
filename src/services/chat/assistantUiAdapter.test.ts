import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ChatModelRunResult,
  TextMessagePart,
  ThreadMessage,
} from '@assistant-ui/react';
import {
  createCalmonChatModelAdapter,
  SseParser,
  type CalmonFetch,
} from '../assistantUi';

const encoder = new TextEncoder();

function streamOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function sseResponse(chunks: readonly string[]): Response {
  return new Response(streamOf(chunks), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function userMessage(text: string): ThreadMessage {
  return {
    id: 'msg_user',
    createdAt: new Date(0),
    role: 'user',
    content: [{ type: 'text', text }],
    attachments: [],
    metadata: { custom: {} },
  } as unknown as ThreadMessage;
}

function runOptions(signal: AbortSignal): ChatModelRunOptions {
  return {
    messages: [userMessage('Olá, assistente')],
    runConfig: {},
    abortSignal: signal,
    context: {},
    unstable_getMessage: () => {
      throw new Error('não usado nos testes');
    },
  } as unknown as ChatModelRunOptions;
}

function textOf(update: ChatModelRunResult): string {
  return (update.content ?? [])
    .filter((part): part is TextMessagePart => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

async function collect(
  adapter: ChatModelAdapter,
  signal: AbortSignal
): Promise<ChatModelRunResult[]> {
  const run = adapter.run(runOptions(signal));
  assert.ok(run && typeof (run as AsyncGenerator<ChatModelRunResult>).next === 'function');
  const updates: ChatModelRunResult[] = [];
  for await (const update of run as AsyncGenerator<ChatModelRunResult>) updates.push(update);
  return updates;
}

test('adapter emite texto cumulativo a cada token e conclui no done', async () => {
  const adapter = createCalmonChatModelAdapter({
    sessionId: 'sess_test',
    fetchImpl: async () =>
      sseResponse([
        'data: {"type":"token","chunk":"Olá"}\n\n',
        'data: {"type":"token","chunk":" mundo"}\n\n',
        'data: {"type":"done","final_summary":"Olá mundo"}\n\n',
      ]),
  });

  const updates = await collect(adapter, new AbortController().signal);
  assert.deepEqual(updates.map(textOf), ['Olá', 'Olá mundo', 'Olá mundo']);
  assert.deepEqual(updates.at(-1)?.status, { type: 'complete', reason: 'stop' });
});

test('adapter sobrevive a frame partido entre chunks e CRLF', async () => {
  const adapter = createCalmonChatModelAdapter({
    sessionId: 'sess_test',
    fetchImpl: async () =>
      sseResponse([
        'data: {"type":"tok',
        'en","chunk":"A"}\r',
        '\n\r\n',
        'data: {"type":"token","chunk":"B"}\r\n\r\n',
        'data: [DONE]\r\n\r\n',
      ]),
  });

  const updates = await collect(adapter, new AbortController().signal);
  assert.deepEqual(updates.map(textOf), ['A', 'AB', 'AB']);
});

test('adapter mapeia reasoning para uma part própria', async () => {
  const adapter = createCalmonChatModelAdapter({
    sessionId: 'sess_test',
    fetchImpl: async () =>
      sseResponse([
        'data: {"type":"token","chunk":"analisando","reasoning":true}\n\n',
        'data: {"type":"token","chunk":"resposta"}\n\n',
        'data: {"type":"done","final_summary":"resposta","reasoning":"analisando"}\n\n',
      ]),
  });

  const updates = await collect(adapter, new AbortController().signal);
  const firstParts = updates[0].content ?? [];
  const reasoning = firstParts.find((part) => part.type === 'reasoning');
  assert.ok(reasoning && reasoning.type === 'reasoning');
  assert.equal(reasoning.text, 'analisando');
  assert.equal(textOf(updates.at(-1)!), 'resposta');
});

test('adapter converte evento error do backend em exceção clara', async () => {
  const adapter = createCalmonChatModelAdapter({
    sessionId: 'sess_test',
    fetchImpl: async () =>
      sseResponse([
        'data: {"type":"token","chunk":"parcial"}\n\n',
        'data: {"type":"error","error":"Provedor indisponível","code":"provider_unavailable"}\n\n',
      ]),
  });

  await assert.rejects(
    collect(adapter, new AbortController().signal),
    /Provedor indisponível \(provider_unavailable\)/
  );
});

test('adapter respeita abort do cliente com AbortError', async () => {
  const controller = new AbortController();
  const adapter = createCalmonChatModelAdapter({
    sessionId: 'sess_test',
    fetchImpl: async () =>
      sseResponse([
        'data: {"type":"token","chunk":"primeiro"}\n\n',
        'data: {"type":"token","chunk":" segundo"}\n\n',
      ]),
  });

  const run = adapter.run(runOptions(controller.signal)) as AsyncGenerator<ChatModelRunResult>;
  const first = await run.next();
  assert.equal(first.done, false);
  assert.equal(textOf(first.value), 'primeiro');
  controller.abort();
  await assert.rejects(run.next(), (error: Error) => error.name === 'AbortError');
});

test('adapter expõe erro HTTP do backend com o detalhe da resposta', async () => {
  const fetchImpl: CalmonFetch = async () =>
    new Response(JSON.stringify({ detail: 'Sessão expirada' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  const adapter = createCalmonChatModelAdapter({ sessionId: 'sess_test', fetchImpl });

  await assert.rejects(
    collect(adapter, new AbortController().signal),
    /Erro do backend ao abrir o stream: Sessão expirada/
  );
});

test('SseParser preserva data multi-linha e o sentinela [DONE]', () => {
  const parser = new SseParser();
  const events = [
    ...parser.push('data: linha 1\ndata: linha 2\n\n'),
    ...parser.push('data: [DONE]\n\n'),
  ];
  assert.equal(events.length, 2);
  assert.equal(events[0]?.data, 'linha 1\nlinha 2');
  assert.equal(events[1]?.data, '[DONE]');
});
