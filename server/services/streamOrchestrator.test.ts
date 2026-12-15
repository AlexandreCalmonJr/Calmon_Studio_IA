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
