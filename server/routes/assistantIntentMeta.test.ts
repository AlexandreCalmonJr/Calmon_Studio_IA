import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Request } from 'express';
import { OfflineBrainEngine } from '../brain/offlineBrainEngine.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { tryExecuteAssistantIntent } from './assistantIntents/index.ts';

function run(
  prompt: string,
  options: { privacyMode?: 'air_gapped' | 'hybrid_redacted' } = {}
) {
  const db = new DatabaseSync(':memory:');
  return tryExecuteAssistantIntent({
    db,
    req: {} as Request,
    store: {} as LocalSqliteBrainStore,
    offlineBrain: new OfflineBrainEngine(db),
    userId: 'tester',
    prompt,
    routeActionKind: 'chat',
    privacyMode: options.privacyMode ?? 'hybrid_redacted',
  });
}

test('greeting responde de forma determinística, sem LLM', async () => {
  const execution = await run('Bom dia!');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'greeting');
  assert.match(execution.result?.reply ?? '', /(bom dia|boa tarde|boa noite)/i);
  assert.match(execution.result?.reply ?? '', /posso ajudar/i);
});

test('farewell responde de forma determinística', async () => {
  const execution = await run('Tchau');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'farewell');
  assert.match(execution.result?.reply ?? '', /at[ée] mais|at[ée] logo/i);
});

test('saudação funciona em air-gapped (nenhuma chamada externa)', async () => {
  const execution = await run('bom dia', { privacyMode: 'air_gapped' });
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'greeting');
  assert.ok(execution.result?.reply);
});

test('control_media devolve electronAction de volume', async () => {
  const execution = await run('aumenta o volume');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'control_media');
  assert.deepEqual(execution.result?.electronAction, { type: 'volume', direction: 'up' });
  assert.match(execution.result?.reply ?? '', /volume/i);
});

test('control_media devolve electronAction de tecla de mídia', async () => {
  const execution = await run('pausa a música');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'control_media');
  assert.equal(execution.result?.electronAction?.type, 'mediaKey');
  assert.equal(execution.result?.electronAction?.key, 'playpause');
});
