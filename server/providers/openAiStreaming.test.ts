import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consumeOpenAiSseStream,
  runExternalProviderChat,
  type ResolvedExternalCredential,
} from './providerEngine.ts';
import { ProviderRequestError, providerCircuits } from '../security/resilience.ts';

/**
 * Streaming upstream OpenAI-compatible.
 *
 * Nenhum byte sai da máquina: `fetch` é substituído por um roteiro e os
 * streams SSE são ReadableStreams sintéticos (inclusive com chunks partidos).
 */

const credential: ResolvedExternalCredential = {
  provider: 'openai',
  apiKey: 'sk-test-stream',
  baseUrl: 'https://gateway.example.test/v1',
  model: 'gpt-4o-mini',
};

const encoder = new TextEncoder();

function sseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function chunk(delta: Record<string, unknown>, finishReason?: string): string {
  return sseData({
    choices: [{ index: 0, delta, ...(finishReason ? { finish_reason: finishReason } : {}) }],
  });
}

function streamResponse(frames: string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
}

/** Stream que envia alguns frames e nunca fecha (para abort/timeout). */
function hangingStreamResponse(frames: string[] = []): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
      },
      cancel() {
        // cliente cancelou o body
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubFetch(script: Array<(url: string, init: RequestInit) => Response>): {
  bodies: Array<Record<string, unknown>>;
  restore: () => void;
} {
  providerCircuits.resetAll();
  const original = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  let index = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    bodies.push(body);
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    return step(String(url), init);
  }) as typeof fetch;
  return {
    bodies,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test('SSE: tokens incrementais com chunk de rede partido, reasoning e [DONE]', async () => {
  const tokens: string[] = [];
  const frames = [
    chunk({ reasoning_content: 'Vou pensar' }),
    'data: {"choices":[{"delta":{"content":"Olá"', // linha cortada ao meio
    '}}]}\n\n',
    chunk({ content: ', mundo' }),
    'data: [DONE]\n\n',
  ];
  const result = await consumeOpenAiSseStream(streamResponse(frames), {
    onToken: (piece) => tokens.push(piece),
  });

  assert.deepEqual(tokens, ['Olá', ', mundo']);
  assert.equal(result.content, 'Olá, mundo');
  assert.equal(result.reasoning, 'Vou pensar');
  assert.equal(result.reasoningEvents, 1);
  assert.equal(result.done, true);
});

test('SSE: CRLF, comentários keep-alive e tool_calls fragmentados por index', async () => {
  const frames = [
    ': keep-alive\r\n\r\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"studio_agents_list","arguments":"{\\"lim"}}]}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"it\\":3}"}}]}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\r\n\r\n',
  ];
  const result = await consumeOpenAiSseStream(streamResponse(frames), {});

  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].id, 'call_1');
  assert.equal(result.toolCalls[0].function?.name, 'studio_agents_list');
  assert.equal(result.toolCalls[0].function?.arguments, '{"limit":3}');
  assert.equal(result.done, true);
});

test('SSE: erro no meio do stream vira ProviderRequestError(stream_error)', async () => {
  const frames = [chunk({ content: 'parcial' }), sseData({ error: { message: 'upstream caiu' } })];
  await assert.rejects(
    () => consumeOpenAiSseStream(streamResponse(frames), {}),
    (err: unknown) =>
      err instanceof ProviderRequestError && err.code === 'stream_error' && /upstream caiu/.test(err.message)
  );
});

test('SSE: frame `event: error` também interrompe o stream', async () => {
  const frames = ['event: error\n', 'data: {"message":"gateway explodiu"}\n\n'];
  await assert.rejects(
    () => consumeOpenAiSseStream(streamResponse(frames), {}),
    (err: unknown) =>
      err instanceof ProviderRequestError && err.code === 'stream_error' && /gateway explodiu/.test(err.message)
  );
});

test('SSE: stream interrompido sem [DONE] nem conteúdo falha em vez de pendurar', async () => {
  await assert.rejects(
    () => consumeOpenAiSseStream(streamResponse([]), {}),
    (err: unknown) => err instanceof ProviderRequestError && err.code === 'stream_interrupted'
  );
});

test('SSE: abort do cliente durante o stream', async () => {
  const controller = new AbortController();
  const response = hangingStreamResponse([chunk({ content: 'primeiro' })]);
  await assert.rejects(
    () =>
      consumeOpenAiSseStream(response, {
        signal: controller.signal,
        onToken: () => controller.abort(),
      }),
    (err: unknown) => err instanceof ProviderRequestError && err.code === 'client_aborted'
  );
});

test('SSE: inatividade após os headers estoura stream_timeout', async () => {
  const response = hangingStreamResponse([chunk({ content: 'primeiro' })]);
  await assert.rejects(
    () => consumeOpenAiSseStream(response, { idleTimeoutMs: 80 }),
    (err: unknown) => err instanceof ProviderRequestError && err.code === 'stream_timeout'
  );
});

test('runExternalProviderChat: envia stream:true, repassa tokens e preserva reasoning', async () => {
  const infos: string[] = [];
  const originalInfo = console.info;
  console.info = (value?: unknown) => infos.push(String(value));
  const stub = stubFetch([
    () =>
      streamResponse([
        chunk({ reasoning_content: 'Raciocínio interno' }),
        chunk({ content: 'Olá' }),
        chunk({ content: ', mundo' }),
        'data: [DONE]\n\n',
      ]),
  ]);
  const tokens: string[] = [];
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'oi',
      onToken: (piece) => tokens.push(piece),
    });

    assert.equal(stub.bodies[0].stream, true);
    assert.deepEqual(tokens, ['Olá', ', mundo']);
    assert.equal(result.text, 'Olá, mundo');
    assert.equal(result.reasoning, 'Raciocínio interno');
    assert.equal(typeof result.ttftMs, 'number');

    const reasoningLog = infos
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .find((entry) => entry?.event === 'gen_ai.provider_reasoning');
    assert.ok(reasoningLog, 'atividade de raciocínio registrada em log');
    assert.equal(reasoningLog?.reasoning_chars, 'Raciocínio interno'.length);
    assert.ok(!JSON.stringify(reasoningLog).includes('Raciocínio interno'));
  } finally {
    stub.restore();
    console.info = originalInfo;
  }
});

test('runExternalProviderChat: provedor que ignora stream:true devolve JSON completo', async () => {
  const stub = stubFetch([
    () => jsonResponse({ choices: [{ message: { content: 'Resposta inteira' } }] }),
  ]);
  const tokens: string[] = [];
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'oi',
      onToken: (piece) => tokens.push(piece),
    });
    assert.equal(stub.bodies[0].stream, true);
    assert.deepEqual(tokens, ['Resposta inteira']);
    assert.equal(result.text, 'Resposta inteira');
  } finally {
    stub.restore();
  }
});

test('runExternalProviderChat: provedor que rejeita stream faz fallback não-streaming', async () => {
  const stub = stubFetch([
    () => jsonResponse({ error: { message: 'stream is not supported for this model' } }, 400),
    () => jsonResponse({ choices: [{ message: { content: 'Fallback ok' } }] }),
  ]);
  const tokens: string[] = [];
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'oi',
      maxRetries: 0,
      onToken: (piece) => tokens.push(piece),
    });
    assert.equal(stub.bodies.length, 2);
    assert.equal(stub.bodies[0].stream, true);
    assert.equal(stub.bodies[1].stream, undefined);
    assert.equal(result.text, 'Fallback ok');
    assert.deepEqual(tokens, ['Fallback ok']);
  } finally {
    stub.restore();
  }
});

test('runExternalProviderChat: erro HTTP não-streaming propaga sem pendurar', async () => {
  const stub = stubFetch([() => jsonResponse({ error: { message: 'chave inválida' } }, 401)]);
  try {
    await assert.rejects(
      () =>
        runExternalProviderChat({
          credential,
          systemInstruction: 'sys',
          prompt: 'oi',
          maxRetries: 0,
          onToken: () => {},
        }),
      (err: unknown) => err instanceof ProviderRequestError && err.status === 401
    );
  } finally {
    stub.restore();
  }
});

test('runExternalProviderChat: tool_calls streamados executam e o texto final flui', async () => {
  const stub = stubFetch([
    () =>
      streamResponse([
        chunk({ content: 'Vou listar.' }),
        chunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'studio_agents_list', arguments: '{"lim' },
            },
          ],
        }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: 'it":3}' } }] }),
        'data: [DONE]\n\n',
      ]),
    () =>
      streamResponse([
        chunk({ reasoning_content: 'já listei' }),
        chunk({ content: 'Pronto: 3 agentes.' }),
        'data: [DONE]\n\n',
      ]),
  ]);
  const tokens: string[] = [];
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'lista agentes',
      onToken: (piece) => tokens.push(piece),
      tools: {
        declarations: [
          {
            name: 'studio_agents_list',
            description: 'Lista agentes.',
            parameters: { type: 'object', properties: {} },
          },
        ],
        maxRounds: 2,
        execute: async (name) => ({ summary: `Executou ${name}`, data: { status: 'executed' } }),
      },
    });

    assert.equal(stub.bodies[0].stream, true);
    assert.ok(Array.isArray(stub.bodies[0].tools));
    assert.equal(stub.bodies[1].stream, true);
    assert.equal(stub.bodies[1].tools, undefined);
    // "Vou listar." pertence à rodada com tool_calls: não vaza para a UI.
    assert.deepEqual(tokens, ['Pronto: 3 agentes.']);
    assert.equal(result.text, 'Pronto: 3 agentes.');
    assert.deepEqual(result.toolCallsExecuted, [
      { tool: 'studio_agents_list', summary: 'Executou studio_agents_list' },
    ]);
  } finally {
    stub.restore();
  }
});
