import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ChatModelRunResult,
  ThreadMessage,
} from '@assistant-ui/react';
import {
  CalmonThreadApiError,
  createCalmonChatModelAdapter,
  createCalmonThreadHistoryAdapter,
  createCalmonThreadsClient,
  extractLatestUserAttachments,
  extractLatestUserTurn,
  mapSessionMessagesToThreadMessages,
  mapSessionToThreadSummary,
  sortThreadSummaries,
} from '../../services/assistantUi';

const encoder = new TextEncoder();

function sseResponse(chunks: readonly string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
}

function userMessageWithAttachments(): ThreadMessage[] {
  return [
    {
      id: 'msg_user',
      createdAt: new Date(0),
      role: 'user',
      content: [{ type: 'text', text: 'veja os arquivos' }],
      attachments: [
        {
          id: 'a1',
          type: 'document',
          name: 'nota.txt',
          contentType: 'text/plain',
          status: { type: 'complete' },
          content: [{ type: 'text', text: 'conteúdo da nota' }],
        },
        {
          id: 'a2',
          type: 'image',
          name: 'grafico.png',
          contentType: 'image/png',
          status: { type: 'complete' },
          content: [{ type: 'image', image: 'data:image/png;base64,QUJD' }],
        },
        {
          id: 'a3',
          type: 'file',
          name: 'doc.pdf',
          contentType: 'application/pdf',
          status: { type: 'complete' },
          content: [
            { type: 'file', data: 'UERG', mimeType: 'application/pdf', filename: 'doc.pdf' },
          ],
        },
      ],
      metadata: { custom: {} },
    } as unknown as ThreadMessage,
  ];
}

function runOptions(messages: ThreadMessage[], signal: AbortSignal): ChatModelRunOptions {
  return {
    messages,
    runConfig: {},
    abortSignal: signal,
    context: {},
    unstable_getMessage: () => {
      throw new Error('não usado nos testes');
    },
  } as unknown as ChatModelRunOptions;
}

test('mapSessionToThreadSummary usa título, fallback e contagem', () => {
  const withTitle = mapSessionToThreadSummary({
    session_id: 's1',
    title: ' Revisão de código ',
    task_count: 2,
    last_activity: '2026-12-01T10:00:00Z',
    pinned: true,
  });
  assert.equal(withTitle.id, 's1');
  assert.equal(withTitle.title, 'Revisão de código');
  assert.equal(withTitle.messageCount, 4);
  assert.equal(withTitle.pinned, true);

  const fallback = mapSessionToThreadSummary({
    session_id: 's2',
    title: '',
    first_prompt: 'Primeira pergunta',
    task_count: 0,
    last_activity: '',
  });
  assert.equal(fallback.title, 'Primeira pergunta');
  assert.equal(fallback.messageCount, 0);
});

test('sortThreadSummaries coloca fixadas primeiro e depois atividade recente', () => {
  const sorted = sortThreadSummaries([
    { id: 'antiga', title: 'Antiga', updatedAt: '2025-01-01T00:00:00Z', messageCount: 0, pinned: false },
    { id: 'nova', title: 'Nova', updatedAt: '2026-01-01T00:00:00Z', messageCount: 0, pinned: false },
    { id: 'fixa', title: 'Fixa', updatedAt: '2024-01-01T00:00:00Z', messageCount: 0, pinned: true },
  ]);
  assert.deepEqual(sorted.map((thread) => thread.id), ['fixa', 'nova', 'antiga']);
});

test('mapSessionMessagesToThreadMessages mapeia papéis e descarta desconhecidos', () => {
  const mapped = mapSessionMessagesToThreadMessages([
    { id: 'm1', role: 'user', content: 'oi', created_at: '2026-01-01T00:00:00Z' },
    { id: 'm2', role: 'assistant', content: 'olá' },
    { id: 'm3', role: 'tool', content: 'resultado' },
    { id: 'm4', role: 'assistant', content: '   ' },
  ]);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0]?.role, 'user');
  assert.equal(mapped[1]?.role, 'assistant');
  assert.ok(mapped[0]?.createdAt instanceof Date);
});

test('createCalmonThreadsClient lista sessões ordenadas pela API injetada', async () => {
  const calls: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
    calls.push(String(input));
    return new Response(
      JSON.stringify([
        { session_id: 's1', title: 'Antiga', last_activity: '2025-01-01T00:00:00Z', task_count: 1 },
        { session_id: 's2', title: 'Fixada', pinned: true, last_activity: '2024-01-01T00:00:00Z', task_count: 0 },
      ]),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  const client = createCalmonThreadsClient({ apiBase: '/api/v1', fetchImpl });
  const threads = await client.listThreads();
  assert.deepEqual(calls, ['/api/v1/chat/sessions']);
  assert.deepEqual(threads.map((thread) => thread.id), ['s2', 's1']);
});

test('createCalmonThreadsClient expõe o detalhe de erro do backend', async () => {
  const client = createCalmonThreadsClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ detail: 'Sessão expirada' }), { status: 401 }),
  });
  await assert.rejects(client.listThreads(), /Sessão expirada/);
});

test('createCalmonThreadsClient carrega e sanitiza o histórico da sessão', async () => {
  const calls: string[] = [];
  const client = createCalmonThreadsClient({
    apiBase: '/api/v1',
    fetchImpl: async (input) => {
      calls.push(String(input));
      return new Response(
        JSON.stringify({
          session_id: 's 1',
          title: 'Histórico',
          messages: [
            { id: 'm1', role: 'user', content: 'pergunta' },
            { id: 'm2', role: 'tool', content: 'ignorada no runtime' },
            { role: 'assistant', content: '' },
          ],
        }),
        { status: 200 }
      );
    },
  });

  const details = await client.loadThread('s 1');
  assert.deepEqual(calls, ['/api/v1/chat/sessions/s%201']);
  assert.equal(details.title, 'Histórico');
  assert.equal(details.messages.length, 2);
  assert.equal(mapSessionMessagesToThreadMessages(details.messages).length, 1);
});

test('history adapter carrega o repositório e mantém append como no-op', async () => {
  const adapter = createCalmonThreadHistoryAdapter({
    sessionId: 's1',
    client: {
      listThreads: async () => [],
      loadThread: async () => ({
        sessionId: 's1',
        messages: [
          { id: 'm1', role: 'user', content: 'oi' },
          { id: 'm2', role: 'assistant', content: 'olá' },
        ],
      }),
    },
  });

  assert.equal(adapter.scopeId, 'calmon-chat:s1');
  const repository = await adapter.load();
  assert.equal(repository.messages.length, 2);
  assert.equal(repository.messages[0]?.message.role, 'user');
  await adapter.append(undefined as never);
});

test('history adapter tolera sessão nova ainda ausente no backend', async () => {
  const errors: string[] = [];
  const adapter = createCalmonThreadHistoryAdapter({
    sessionId: 'nova',
    client: {
      listThreads: async () => [],
      loadThread: async () => {
        throw new CalmonThreadApiError('Sessão não encontrada', 404);
      },
    },
    onError: (message) => errors.push(message),
  });
  const repository = await adapter.load();
  assert.equal(repository.messages.length, 0);
  assert.deepEqual(errors, []);
});

test('history adapter reporta falhas que não sejam 404', async () => {
  const errors: string[] = [];
  const adapter = createCalmonThreadHistoryAdapter({
    sessionId: 's1',
    client: {
      listThreads: async () => [],
      loadThread: async () => {
        throw new CalmonThreadApiError('Banco indisponível', 500);
      },
    },
    onError: (message) => errors.push(message),
  });
  await adapter.load();
  assert.deepEqual(errors, ['Banco indisponível']);
});

test('extractLatestUserAttachments converte texto, imagem e PDF', () => {  const payloads = extractLatestUserAttachments(userMessageWithAttachments());
  assert.equal(payloads.length, 3);
  assert.equal(payloads[0]?.kind, 'text');
  assert.equal(payloads[0]?.textContent, 'conteúdo da nota');
  assert.equal(payloads[1]?.kind, 'image');
  assert.equal(payloads[1]?.dataBase64, 'QUJD');
  assert.equal(payloads[1]?.mimeType, 'image/png');
  assert.equal(payloads[2]?.kind, 'pdf');
  assert.equal(payloads[2]?.dataBase64, 'UERG');
});

test('extractLatestUserTurn usa fallback quando o turno só tem anexos', () => {
  const messages = [
    {
      role: 'user',
      content: [],
      attachments: [
        {
          id: 'a1',
          type: 'document',
          name: 'nota.txt',
          contentType: 'text/plain',
          status: { type: 'complete' },
          content: [{ type: 'text', text: 'conteúdo' }],
        },
      ],
    } as unknown as ThreadMessage,
  ];
  const turn = extractLatestUserTurn(messages);
  assert.equal(turn.prompt, 'Analise os anexos enviados.');
  assert.equal(turn.attachments.length, 1);
});

test('adapter envia anexos junto do último prompt do usuário', async () => {
  let body: Record<string, unknown> | null = null;
  const adapter = createCalmonChatModelAdapter({
    sessionId: 's1',
    fetchImpl: async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse(['data: {"type":"token","chunk":"ok"}\n\n']);
    },
  });

  const run = adapter.run(
    runOptions(userMessageWithAttachments(), new AbortController().signal)
  ) as AsyncGenerator<ChatModelRunResult>;
  await run.next();
  await run.return(undefined);

  assert.ok(body);
  const sent = body as Record<string, unknown>;
  assert.equal(sent.prompt, 'veja os arquivos');
  const attachments = sent.attachments as Array<{ kind: string }>;
  assert.deepEqual(attachments.map((attachment) => attachment.kind), ['text', 'image', 'pdf']);
});

test('adapter sem anexos não envia a chave attachments', async () => {
  let body: Record<string, unknown> | null = null;
  const adapter: ChatModelAdapter = createCalmonChatModelAdapter({
    sessionId: 's1',
    fetchImpl: async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse(['data: [DONE]\n\n']);
    },
  });

  for await (const update of adapter.run(
    runOptions(
      [
        {
          id: 'u1',
          role: 'user',
          content: [{ type: 'text', text: 'só texto' }],
          attachments: [],
          metadata: { custom: {} },
        } as unknown as ThreadMessage,
      ],
      new AbortController().signal
    )
  ) as AsyncGenerator<ChatModelRunResult>) {
    void update;
  }

  assert.ok(body);
  assert.equal((body as Record<string, unknown>).attachments, undefined);
});
