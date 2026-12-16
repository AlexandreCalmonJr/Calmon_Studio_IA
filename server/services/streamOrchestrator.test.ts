import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { runChatStream } from './streamOrchestrator.ts';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { detectInvokedAgent, serverState } from '../state/serverState.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeResponse(): { res: Response; captured: { status: number; body: any } } {
  const captured = { status: 0, body: null as any };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  } as unknown as Response;
  return { res, captured };
}

const baseInput = {
  prompt: 'Explique o plano de testes.',
  sessionId: 'sess_kill_switch',
  parentMessageId: null,
  rawSessionSettings: {},
  enableNativeTools: false,
  validatedAttachments: [],
};

test('runChatStream é contido pelo kill switch antes de abrir stream ou gravar histórico', async () => {
  const tempDir = makeTempDir('calmon-stream-killswitch-');
  const store = createLocalSqliteBrainStore({ dataDir: tempDir });
  const previous = serverState.killSwitchActive;
  serverState.killSwitchActive = true;
  try {
    const { res, captured } = fakeResponse();
    await runChatStream({
      req: {} as any,
      res,
      store,
      infra: {} as any,
      durableRuns: {} as any,
      ownerUserId: 'admin',
      input: baseInput,
    });

    assert.equal(captured.status, 423);
    assert.equal(captured.body.code, 'kill_switch_active');
    assert.match(captured.body.detail, /Kill Switch Global ativo/);
    // Nenhum histórico de chat ou de agente foi gravado.
    const role = detectInvokedAgent(baseInput.prompt, baseInput.sessionId).role;
    assert.equal(store.listChatSessionsForUser('admin').length, 0);
    assert.equal(store.listAgentHistoryMessages(role, baseInput.sessionId).length, 0);
  } finally {
    serverState.killSwitchActive = previous;
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('runChatStream reutiliza o pacote SOUL/MEMORY/SKILL na inferência final', async () => {
  const tempDir = makeTempDir('calmon-stream-package-');
  const store = createLocalSqliteBrainStore({ dataDir: tempDir });
  const prompt = 'Olá, tudo bem?';
  const sessionId = `sess_pkg_${Date.now()}`;
  const role = detectInvokedAgent(prompt, sessionId).role;

  store.upsertAgentCore('admin', role, {
    soul_markdown: 'SOUL do especialista.',
    memory_markdown: 'MEMORY do especialista.',
    skill_markdown: '# Skill\n\nProcedimento do especialista.',
  });
  store.upsertAgentReference('admin', role, {
    path: 'references/marcador_contexto.md',
    title: 'Marcador Único de Contexto',
    when_to_load: 'sempre',
    content_markdown: '# referência',
    origin: 'user',
  });

  const chatBodies: Array<Record<string, any>> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'test-local:1b' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/chat')) {
      chatBodies.push(JSON.parse(String(init?.body || '{}')));
      return new Response(`${JSON.stringify({ message: { role: 'assistant', content: 'Resposta local.' } })}\n`, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const previousOllama = serverState.providerConnectivity.ollama_connected;
  const previousKillSwitch = serverState.killSwitchActive;
  serverState.providerConnectivity.ollama_connected = true;
  serverState.killSwitchActive = false;

  const res = {
    writableEnded: false,
    setHeader() {},
    flushHeaders() {},
    write() {
      return true;
    },
    end() {
      this.writableEnded = true;
    },
    on() {
      return this;
    },
  } as unknown as Response;
  const durableRuns = {
    startRun: () => ({ id: 'run_ctx_1' }),
    recordStep: (input: Record<string, unknown>) => ({ id: `step_${String(input.stepIndex)}`, ...input }),
    completeRun: () => null,
    failRun: () => null,
    saveArtifact: async () => {
      throw new Error('sem artefatos neste teste');
    },
  } as any;

  try {
    await runChatStream({
      req: { headers: {} } as any,
      res,
      store,
      infra: {} as any,
      durableRuns,
      ownerUserId: 'admin',
      input: { ...baseInput, prompt, sessionId, requestedModel: 'test-local:1b' },
    });

    assert.ok(chatBodies.length >= 1, 'Ollama local deveria ter sido chamado.');
    const systemInstruction = String(chatBodies[0].messages?.[0]?.content || '');
    // A referência só entra no prompt pelo pacote montado; o contexto antigo a descartava.
    assert.match(systemInstruction, /Marcador Único de Contexto/);
  } finally {
    globalThis.fetch = originalFetch;
    serverState.providerConnectivity.ollama_connected = previousOllama;
    serverState.killSwitchActive = previousKillSwitch;
    serverState.chatSessions.delete(sessionId);
    serverState.chatSessionOwners.delete(sessionId);
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('runChatStream é contido quando o agente resolvido está pausado', async () => {
  const tempDir = makeTempDir('calmon-stream-paused-');
  const store = createLocalSqliteBrainStore({ dataDir: tempDir });
  const previous = serverState.killSwitchActive;
  serverState.killSwitchActive = false;
  try {
    const role = detectInvokedAgent(baseInput.prompt, baseInput.sessionId).role;
    store.upsertAgentCore('admin', role, { status: 'paused' });

    const { res, captured } = fakeResponse();
    await runChatStream({
      req: {} as any,
      res,
      store,
      infra: {} as any,
      durableRuns: {} as any,
      ownerUserId: 'admin',
      input: baseInput,
    });

    assert.equal(captured.status, 423);
    assert.equal(captured.body.code, 'agent_paused');
    assert.match(captured.body.detail, new RegExp(role));
    assert.equal(store.listChatSessionsForUser('admin').length, 0);
  } finally {
    serverState.killSwitchActive = previous;
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
