import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { tryHandleAssistantControlCommand } from './assistantBridge.ts';
import { resetPendingIntents, getPendingIntent } from './pendingIntentStore.ts';
import { resetIdempotency } from './idempotency.ts';
import { controlPlaneState, resetControlPlaneState } from './state.ts';
import { nowIso } from '../state/serverState.ts';
import type { ToolContext } from './types.ts';

const req = {} as Request;

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    requestId: 'req_test',
    actor: 'tester',
    userId: 'u1',
    role: 'admin',
    source: 'chat',
    autonomy: 'autonomous',
    scopes: ['*'],
    sessionId: 's1',
    ...overrides,
  };
}

test('desambiguação de módulo continua na próxima fala', async () => {
  resetControlPlaneState();
  resetPendingIntents();
  resetIdempotency();
  controlPlaneState.navigation = { active_module: null, history: [], updated_at: nowIso() };

  const first = await tryHandleAssistantControlCommand({
    req,
    prompt: 'Abre o módulo secreto',
    ctx: ctx(),
    sessionId: 's1',
  });
  assert.equal(first.handled, true);
  assert.equal(first.status, 'disambiguation');
  assert.ok(first.reply?.includes('módulo'));
  assert.ok(getPendingIntent('u1', 's1'));

  const second = await tryHandleAssistantControlCommand({
    req,
    prompt: 'design',
    ctx: ctx(),
    sessionId: 's1',
  });
  assert.equal(second.handled, true);
  assert.equal(second.commandId, 'nav.open');
  assert.equal(second.status, 'executed');
  assert.match(second.reply || '', /Design Studio/);
  assert.equal(controlPlaneState.navigation.active_module, 'design');
  assert.equal(getPendingIntent('u1', 's1'), null);
});

test('"cancela" encerra a intenção pendente', async () => {
  resetPendingIntents();
  await tryHandleAssistantControlCommand({
    req,
    prompt: 'Abre o módulo secreto',
    ctx: ctx({ sessionId: 's-cancel' }),
    sessionId: 's-cancel',
  });
  const cancel = await tryHandleAssistantControlCommand({
    req,
    prompt: 'cancela',
    ctx: ctx({ sessionId: 's-cancel' }),
    sessionId: 's-cancel',
  });
  assert.equal(cancel.handled, true);
  assert.match(cancel.reply || '', /Cancelei/);
  assert.equal(getPendingIntent('u1', 's-cancel'), null);
});

test('um novo comando confiável abandona a intenção pendente', async () => {
  resetControlPlaneState();
  resetPendingIntents();
  resetIdempotency();

  await tryHandleAssistantControlCommand({
    req,
    prompt: 'Abre o módulo secreto',
    ctx: ctx({ sessionId: 's-switch' }),
    sessionId: 's-switch',
  });

  const switched = await tryHandleAssistantControlCommand({
    req,
    prompt: 'pausa a música',
    ctx: ctx({ sessionId: 's-switch' }),
    sessionId: 's-switch',
  });
  assert.equal(switched.commandId, 'media.pause');
  assert.equal(getPendingIntent('u1', 's-switch'), null);
});

test('escrita duplicada em sequência é bloqueada pela idempotência', async () => {
  resetPendingIntents();
  resetIdempotency();
  const first = await tryHandleAssistantControlCommand({
    req,
    prompt: 'pausa a música',
    ctx: ctx({ sessionId: 's-dup' }),
    sessionId: 's-dup',
  });
  const second = await tryHandleAssistantControlCommand({
    req,
    prompt: 'pausa a música',
    ctx: ctx({ sessionId: 's-dup' }),
    sessionId: 's-dup',
  });
  assert.equal(first.status, 'executed');
  assert.equal(second.status, 'executed');
  assert.match(second.reply || '', /já foi executado/);
});

test('sem contexto explícito a ponte aplica menor privilégio', async () => {
  resetPendingIntents();
  resetIdempotency();
  const outcome = await tryHandleAssistantControlCommand({
    req,
    prompt: 'pausa a música',
    sessionId: 's-default',
  });
  assert.equal(outcome.status, 'denied');
  assert.match(outcome.reply || '', /permissão|somente leitura/i);
});

test('só navegação: "abre o Design Studio" chega ao Control Plane', async () => {
  resetControlPlaneState();
  resetPendingIntents();
  resetIdempotency();
  controlPlaneState.navigation = { active_module: null, history: [], updated_at: nowIso() };

  const outcome = await tryHandleAssistantControlCommand({
    req,
    prompt: 'Abre o Design Studio',
    ctx: ctx({ sessionId: 's-nav-only' }),
    sessionId: 's-nav-only',
    onlyStudioNavigation: true,
  });
  assert.equal(outcome.handled, true);
  assert.equal(outcome.commandId, 'nav.open');
  assert.equal(outcome.status, 'executed');
  assert.equal(controlPlaneState.navigation.active_module, 'design');
});

test('só navegação: abrir app do desktop não é sequestrado pelo Studio', async () => {
  resetPendingIntents();
  resetIdempotency();
  const outcome = await tryHandleAssistantControlCommand({
    req,
    prompt: 'Abre o Spotify',
    ctx: ctx({ sessionId: 's-nav-app' }),
    sessionId: 's-nav-app',
    onlyStudioNavigation: true,
  });
  assert.equal(outcome.handled, false);
});

test('negação explica o motivo em linguagem amigável', async () => {
  resetPendingIntents();
  resetIdempotency();
  const outcome = await tryHandleAssistantControlCommand({
    req,
    prompt: 'pausa a música',
    ctx: ctx({ sessionId: 's-deny', role: 'auditor', autonomy: 'read_only', scopes: ['studio:read', 'studio:write'] }),
    sessionId: 's-deny',
  });
  assert.equal(outcome.status, 'denied');
  assert.match(outcome.reply || '', /somente leitura/i);
  assert.match(outcome.reply || '', /administrador/i);
});
