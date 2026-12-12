import test from 'node:test';
import assert from 'node:assert/strict';
import { runExternalProviderChat, type ResolvedExternalCredential } from './providerEngine.ts';

/**
 * F6-B: loop de ferramentas nos provedores externos.
 *
 * `fetch` é substituído por um roteiro, então nenhum byte sai da máquina. O
 * endpoint é HTTPS público apenas para passar na validação de SSRF.
 */

const credential: ResolvedExternalCredential = {
  provider: 'openai',
  apiKey: 'sk-test-123',
  baseUrl: 'https://gateway.example.test/v1',
  model: 'gpt-4o-mini',
};

const anthropicCredential: ResolvedExternalCredential = {
  provider: 'anthropic',
  apiKey: 'sk-ant-test',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-3-5-sonnet-latest',
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubFetch(script: Array<(url: string, init: RequestInit) => unknown>): {
  bodies: Array<Record<string, unknown>>;
  restore: () => void;
} {
  const original = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  let index = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    bodies.push(body);
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    return jsonResponse(step(String(url), init));
  }) as typeof fetch;
  return { bodies, restore: () => (globalThis.fetch = original) };
}

const toolRunner = {
  declarations: [
    {
      name: 'studio_agents_list',
      description: 'Lista agentes do Studio.',
      parameters: { type: 'object', properties: {} },
    },
  ],
  execute: async (name: string, args: Record<string, unknown>) => ({
    summary: `Executou ${name} com ${JSON.stringify(args)}`,
    data: { status: 'executed', capabilityId: 'studio.agents.list' },
  }),
};

test('OpenAI-compatible: tool_calls executa, devolve resultado e pede texto final', async () => {
  const stub = stubFetch([
    () => ({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'studio_agents_list', arguments: '{"limit":3}' },
              },
            ],
          },
        },
      ],
    }),
    () => ({ choices: [{ message: { content: 'Pronto: 3 agentes listados.' } }] }),
  ]);
  const steps: string[] = [];
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'lista os agentes',
      tools: {
        ...toolRunner,
        maxRounds: 2,
        onToolStep: (event) => steps.push(`${event.phase}:${event.tool}`),
      },
    });
    assert.equal(result.text, 'Pronto: 3 agentes listados.');
    assert.deepEqual(result.toolCallsExecuted, [
      { tool: 'studio_agents_list', summary: 'Executou studio_agents_list com {"limit":3}' },
    ]);
    assert.deepEqual(steps, ['start:studio_agents_list', 'done:studio_agents_list']);
    // 1ª chamada oferece tools; 2ª (última) força texto.
    assert.ok(Array.isArray(stub.bodies[0].tools));
    assert.equal(stub.bodies[0].tool_choice, 'auto');
    assert.equal(stub.bodies[1].tools, undefined);
    const toolMessage = (
      stub.bodies[1].messages as Array<Record<string, unknown>>
    ).find((message) => message.role === 'tool');
    assert.equal(toolMessage?.tool_call_id, 'call_1');
    assert.match(String(toolMessage?.content), /executed/);
  } finally {
    stub.restore();
  }
});

test('OpenAI-compatible: JSON de argumentos inválido não derruba o turno', async () => {
  const stub = stubFetch([
    () => ({
      choices: [
        {
          message: {
            tool_calls: [
              {
                id: 'call_bad',
                function: { name: 'studio_agents_list', arguments: '{quebrado' },
              },
            ],
          },
        },
      ],
    }),
    () => ({ choices: [{ message: { content: 'Sem argumentos, usei o padrão.' } }] }),
  ]);
  let receivedArgs: Record<string, unknown> | null = null;
  try {
    const result = await runExternalProviderChat({
      credential,
      systemInstruction: 'sys',
      prompt: 'lista agentes',
      tools: {
        ...toolRunner,
        maxRounds: 2,
        execute: async (_name, args) => {
          receivedArgs = args;
          return { summary: 'ok', data: { status: 'executed' } };
        },
      },
    });
    assert.equal(result.text, 'Sem argumentos, usei o padrão.');
    assert.deepEqual(receivedArgs, {});
  } finally {
    stub.restore();
  }
});

test('OpenAI-compatible: sem tools no pedido não envia tool_choice', async () => {
  const stub = stubFetch([() => ({ choices: [{ message: { content: 'oi' } }] })]);
  try {
    await runExternalProviderChat({ credential, systemInstruction: 'sys', prompt: 'oi' });
    assert.equal(stub.bodies[0].tools, undefined);
    assert.equal(stub.bodies[0].tool_choice, undefined);
  } finally {
    stub.restore();
  }
});

test('loop de tools: timeout no meio do loop aborta o turno', async () => {
  // Provedor isolado para não compartilhar o circuit breaker dos outros testes.
  const timeoutCredential: ResolvedExternalCredential = {
    provider: 'groq',
    apiKey: 'gsk-test',
    baseUrl: 'https://api.groq.example.test/v1',
    model: 'llama-3.3-70b-versatile',
  };
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    calls += 1;
    if (calls === 1) {
      return Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: 'call_t1',
                    function: { name: 'studio_agents_list', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        })
      );
    }
    // Segunda rodada nunca responde: só termina quando o sinal é abortado.
    return new Promise<Response>((_resolve, reject) => {
      const signal = (init as RequestInit)?.signal;
      const fail = () => reject(new DOMException('Tempo limite excedido', 'TimeoutError'));
      if (signal?.aborted) {
        fail();
        return;
      }
      signal?.addEventListener('abort', fail);
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        runExternalProviderChat({
          credential: timeoutCredential,
          systemInstruction: 'sys',
          prompt: 'lista agentes',
          timeoutMs: 120,
          maxRetries: 0,
          tools: { ...toolRunner, maxRounds: 3 },
        }),
      (error: unknown) => error instanceof Error
    );
    assert.equal(calls, 2, 'a segunda rodada foi iniciada e abortada');
  } finally {
    globalThis.fetch = original;
  }
});

test('Anthropic: tool_use vira tool_result e o texto final é devolvido', async () => {
  const stub = stubFetch([
    () => ({
      content: [
        { type: 'text', text: 'Vou listar.' },
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'studio_agents_list',
          input: { limit: 2 },
        },
      ],
    }),
    () => ({ content: [{ type: 'text', text: 'Listei 2 agentes.' }] }),
  ]);
  try {
    const result = await runExternalProviderChat({
      credential: anthropicCredential,
      systemInstruction: 'sys',
      prompt: 'lista agentes',
      tools: { ...toolRunner, maxRounds: 2 },
    });
    assert.equal(result.text, 'Listei 2 agentes.');
    assert.equal(result.toolCallsExecuted.length, 1);
    assert.equal(result.toolCallsExecuted[0].tool, 'studio_agents_list');
    assert.ok(Array.isArray(stub.bodies[0].tools));
    assert.equal(stub.bodies[1].tools, undefined);
    const messages = stub.bodies[1].messages as Array<Record<string, unknown>>;
    const toolResultTurn = messages[messages.length - 1];
    const blocks = toolResultTurn.content as Array<Record<string, unknown>>;
    assert.equal(blocks[0].type, 'tool_result');
    assert.equal(blocks[0].tool_use_id, 'toolu_1');
  } finally {
    stub.restore();
  }
});
