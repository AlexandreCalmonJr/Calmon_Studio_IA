import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAttemptGuard,
  planFallbackTarget,
  runHybridInference,
} from './hybridAiEngine.ts';
import type { ResolvedExternalCredential } from './providerEngine.ts';

/**
 * Fallback seguro: uma única execução/stream. Depois de emitir token ou
 * executar ferramenta, repetir a inferência duplicaria texto e efeitos.
 */

function stubFetch(handler: (url: string) => Response) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { urls, restore: () => (globalThis.fetch = original) };
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(frames: unknown[]): Response {
  const body = frames.map((frame) => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

const openAiCredential: ResolvedExternalCredential = {
  provider: 'openai',
  apiKey: 'sk-test',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  source: 'env',
};

test('guarda de tentativa bloqueia fallback depois de token ou ferramenta', async () => {
  const tokens: string[] = [];
  const withToken = createAttemptGuard({
    prompt: 'oi',
    systemInstruction: 'sys',
    onToken: (chunk) => tokens.push(chunk),
  });
  assert.equal(withToken.canFallback(), true);
  withToken.request.onToken?.('parcial');
  assert.equal(withToken.canFallback(), false);
  assert.deepEqual(tokens, ['parcial']);

  let executed = 0;
  const withTool = createAttemptGuard({
    prompt: 'oi',
    systemInstruction: 'sys',
    executeTool: async () => {
      executed += 1;
      return { summary: 'ok', data: {} };
    },
  });
  assert.equal(withTool.canFallback(), true);
  await withTool.request.executeTool?.('read_file', {});
  assert.equal(withTool.canFallback(), false);
  assert.equal(executed, 1);
});

test('plano de fallback respeita provedor/modelo reais e documenta degradação', () => {
  const external = planFallbackTarget({
    attemptedProvider: 'gemini',
    attemptedModel: 'gemini-4-hydrogen',
    fallbackProvider: 'openai',
    fallbackModel: 'gpt-4.1-mini',
    fallbackExternalProvider: openAiCredential,
    geminiEnabled: true,
    ollamaEnabled: true,
  });
  assert.equal(external?.kind, 'external');
  assert.equal(external?.kind === 'external' ? external.model : '', 'gpt-4.1-mini');

  const gemini = planFallbackTarget({
    attemptedProvider: 'ollama',
    attemptedModel: 'llama3.2:3b',
    fallbackProvider: 'gemini',
    fallbackModel: 'gemini-3.1-flash-lite',
    geminiEnabled: true,
    ollamaEnabled: true,
  });
  assert.equal(gemini?.kind, 'gemini');

  const ollama = planFallbackTarget({
    attemptedProvider: 'gemini',
    attemptedModel: 'gemini-4-hydrogen',
    fallbackProvider: 'ollama',
    fallbackModel: 'qwen2.5:7b',
    geminiEnabled: true,
    ollamaEnabled: true,
  });
  assert.equal(ollama?.kind, 'ollama');
  assert.equal(ollama?.kind === 'ollama' ? ollama.model : '', 'qwen2.5:7b');

  const degraded = planFallbackTarget({
    attemptedProvider: 'gemini',
    attemptedModel: 'gemini-4-hydrogen',
    fallbackProvider: 'openai',
    fallbackModel: 'gpt-4.1-mini',
    geminiEnabled: true,
    ollamaEnabled: true,
  });
  assert.equal(degraded?.kind, 'gemini');
  assert.match(degraded?.note || '', /sem credencial/);

  const noRepeat = planFallbackTarget({
    attemptedProvider: 'gemini',
    attemptedModel: 'gemini-4-hydrogen',
    fallbackProvider: 'gemini',
    fallbackModel: 'gemini-4-hydrogen',
    geminiEnabled: true,
    ollamaEnabled: false,
  });
  assert.equal(noRepeat, null);
});

test('provedor externo cai no meio do stream: não repete token nem tenta Ollama', async () => {
  const stub = stubFetch((url) => {
    if (url.includes('/chat/completions')) {
      return sseResponse([
        { choices: [{ delta: { content: 'parcial' } }] },
        { error: { message: 'upstream caiu' } },
      ]);
    }
    if (url.includes('/api/tags')) return jsonResponse({ models: [{ name: 'test-local:1b' }] });
    if (url.includes('/api/chat')) return jsonResponse({ message: { content: 'segundo stream' } });
    return new Response('not found', { status: 404 });
  });
  const tokens: string[] = [];
  try {
    await assert.rejects(
      () =>
        runHybridInference({
          prompt: 'oi',
          systemInstruction: 'sys',
          requestedModel: 'gpt-4o-mini',
          routingPolicy: 'auto_hybrid',
          geminiConnected: false,
          ollamaConnected: true,
          ollamaBaseUrl: 'http://127.0.0.1:11434',
          externalProvider: openAiCredential,
          onToken: (chunk) => tokens.push(chunk),
        }),
      /fallback cancelado/
    );
    assert.deepEqual(tokens, ['parcial']);
    assert.equal(stub.urls.filter((url) => url.includes('/api/tags')).length, 0);
    assert.equal(stub.urls.filter((url) => url.includes('/api/chat')).length, 0);
  } finally {
    stub.restore();
  }
});

test('ferramenta já executada não roda de novo quando o provedor cai no stream seguinte', async () => {
  let chatCalls = 0;
  const stub = stubFetch((url) => {
    if (url.includes('/chat/completions')) {
      chatCalls += 1;
      if (chatCalls === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'read_agent_reference', arguments: '{"path":"x.md"}' },
                    },
                  ],
                },
              },
            ],
          },
          '[DONE]',
        ]);
      }
      return sseResponse([
        { choices: [{ delta: { content: 'parcial' } }] },
        { error: { message: 'upstream caiu' } },
      ]);
    }
    if (url.includes('/api/tags')) return jsonResponse({ models: [{ name: 'test-local:1b' }] });
    if (url.includes('/api/chat')) return jsonResponse({ message: { content: 'segundo stream' } });
    return new Response('not found', { status: 404 });
  });
  let toolExecutions = 0;
  try {
    await assert.rejects(
      () =>
        runHybridInference({
          prompt: 'leia x.md',
          systemInstruction: 'sys',
          requestedModel: 'gpt-4o-mini',
          routingPolicy: 'auto_hybrid',
          geminiConnected: false,
          ollamaConnected: true,
          ollamaBaseUrl: 'http://127.0.0.1:11434',
          externalProvider: openAiCredential,
          // Streaming ligado: é o caminho em que o provedor pode cair no meio.
          onToken: () => {},
          neutralToolDeclarations: [
            {
              name: 'read_agent_reference',
              description: 'Lê uma referência.',
              parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
            },
          ],
          executeTool: async () => {
            toolExecutions += 1;
            return { summary: 'leu', data: { content: 'ok' } };
          },
        }),
      /fallback cancelado.*ferramenta/
    );
    assert.equal(toolExecutions, 1);
    assert.equal(stub.urls.filter((url) => url.includes('/api/tags')).length, 0);
  } finally {
    stub.restore();
  }
});
