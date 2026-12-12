import test from 'node:test';
import assert from 'node:assert/strict';
import { runOllamaChat } from './hybridAiEngine.ts';
import type { ExternalToolRunner } from './providerEngine.ts';

/**
 * Caminho local: `tools` no `/api/chat` e laço de chamadas.
 * `fetch` é substituído por um roteiro; nenhum byte sai da máquina.
 */

function stubFetch(script: unknown[]) {
  const original = globalThis.fetch;
  const bodies: Array<Record<string, any>> = [];
  let index = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body || '{}')));
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    return new Response(JSON.stringify(step), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { bodies, restore: () => (globalThis.fetch = original) };
}

const runner: ExternalToolRunner = {
  declarations: [
    {
      name: 'read_agent_reference',
      description: 'Lê uma referência do pacote do agente.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  ],
  execute: async (name: string, args: Record<string, unknown>) => ({
    summary: `Leu ${name} ${String(args.path || '')}`,
    data: {
      path: 'references/grammar_coach.md',
      content: 'Esta referência pertence ao pacote de Clara.',
    },
  }),
};

test('Ollama local: envia tools, executa tool_calls e pede o texto final', async () => {
  const stub = stubFetch([
    {
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          { function: { name: 'read_agent_reference', arguments: { path: 'references/grammar_coach.md' } } },
        ],
      },
    },
    { message: { role: 'assistant', content: 'Esta referência pertence ao pacote de Clara.' } },
  ]);

  const tokens: string[] = [];

  try {
    const result = await runOllamaChat(
      'http://127.0.0.1:11434',
      'gemma4:12b',
      'Você é a Clara.',
      'Leia a referência.',
      undefined,
      (chunk) => tokens.push(chunk),
      null,
      undefined,
      runner
    );

    assert.equal(result.text, 'Esta referência pertence ao pacote de Clara.');
    // O texto final sai uma vez só; o chamador não deve reenviar o mesmo trecho.
    assert.deepEqual(tokens, ['Esta referência pertence ao pacote de Clara.']);
    assert.deepEqual(result.toolCallsExecuted, [
      { tool: 'read_agent_reference', summary: 'Leu read_agent_reference references/grammar_coach.md' },
    ]);

    // Rodada 1 declara a ferramenta.
    assert.equal(stub.bodies[0].stream, false);
    assert.equal(stub.bodies[0].tools[0].function.name, 'read_agent_reference');
    assert.equal(stub.bodies[0].tools[0].type, 'function');

    // Rodada 2 leva o histórico com o resultado da ferramenta.
    const messages = stub.bodies[1].messages as Array<Record<string, any>>;
    assert.equal(messages[0].role, 'system');
    const assistant = messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
    assert.ok(assistant);
    const toolMessage = messages.find((m) => m.role === 'tool');
    assert.ok(toolMessage);
    assert.equal(toolMessage.tool_name, 'read_agent_reference');
    assert.match(String(toolMessage.content), /Esta referência pertence ao pacote de Clara/);
  } finally {
    stub.restore();
  }
});

test('Ollama local: resposta direta sem tool_calls não entra no laço', async () => {
  const stub = stubFetch([{ message: { role: 'assistant', content: 'Olá.' } }]);

  try {
    const result = await runOllamaChat(
      'http://127.0.0.1:11434',
      'gemma4:12b',
      'sys',
      'oi',
      undefined,
      undefined,
      null,
      undefined,
      runner
    );
    assert.equal(result.text, 'Olá.');
    assert.deepEqual(result.toolCallsExecuted, []);
    assert.equal(stub.bodies.length, 1);
  } finally {
    stub.restore();
  }
});

test('Ollama local: erro HTTP vira mensagem com status e detalhe', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('model not found', { status: 404 })) as typeof fetch;
  try {
    await assert.rejects(
      () => runOllamaChat('http://127.0.0.1:11434', 'x', 'sys', 'oi', undefined, undefined, null, undefined, runner),
      /HTTP 404: model not found/
    );
  } finally {
    globalThis.fetch = original;
  }
});
