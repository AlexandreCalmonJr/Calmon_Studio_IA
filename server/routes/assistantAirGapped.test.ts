import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Request } from 'express';
import { OfflineBrainEngine } from '../brain/offlineBrainEngine.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { tryExecuteAssistantIntent } from './assistantIntents/index.ts';

function run(prompt: string, privacyMode: 'air_gapped' | 'hybrid_redacted' = 'air_gapped') {
  const db = new DatabaseSync(':memory:');
  const offlineBrain = new OfflineBrainEngine(db);
  // O executor e os handlers leem a governança do mesmo lugar.
  offlineBrain.setGovernancePrefs('tester', 'semi_autonomous', privacyMode);
  return tryExecuteAssistantIntent({
    db,
    req: {} as Request,
    store: {} as LocalSqliteBrainStore,
    offlineBrain,
    userId: 'tester',
    prompt,
    routeActionKind: 'chat',
    privacyMode,
  });
}

test('air-gapped bloqueia intenção que precisa de rede', async () => {
  const result = await run('qual a previsão do tempo hoje?');
  assert.equal(result.handled, false);
});

test('air-gapped permite intenção local de finanças', async () => {
  const result = await run('gastei 20 reais no mercado');
  assert.equal(result.handled, true);
  assert.equal(result.detected?.name, 'log_expense');
});

test('ação local sensível não roda direto: fica pendente de confirmação', async () => {
  const result = await run('executa o comando git status no terminal');
  assert.equal(result.handled, true);
  assert.equal(result.detected?.name, 'execute_command');
  assert.match(result.result?.reply || '', /confirmo a execução/i);
});

test('desligar o air-gapped por voz é recusado e aponta a governança', async () => {
  const result = await run('desativar o modo de privacidade');
  assert.equal(result.handled, true);
  assert.equal(result.detected?.name, 'toggle_privacy_mode');
  assert.match(result.result?.reply || '', /painel de governança/i);
});

test('saudação e despedida respondem sem LLM (air-gapped)', async () => {
  const hello = await run('bom dia');
  assert.equal(hello.handled, true);
  assert.equal(hello.detected?.name, 'greeting');
  assert.match(hello.result?.reply || '', /(Bom dia|Boa tarde|Boa noite)! Em que posso ajudar\?/);

  const bye = await run('tchau');
  assert.equal(bye.handled, true);
  assert.equal(bye.detected?.name, 'farewell');
});

test('saudação com pedido junto não é interceptada', async () => {
  const result = await run('oi, me lembra de pagar a fatura amanhã às 10h');
  assert.notEqual(result.detected?.name, 'greeting');
});

test('confirmação não executa duas vezes e respeita o dono da ação', async () => {
  const db = new DatabaseSync(':memory:');
  const offlineBrain = new OfflineBrainEngine(db);
  offlineBrain.setGovernancePrefs('tester', 'semi_autonomous', 'air_gapped');
  offlineBrain.setGovernancePrefs('outro', 'semi_autonomous', 'air_gapped');
  const base = {
    db,
    req: {} as Request,
    store: {} as LocalSqliteBrainStore,
    routeActionKind: 'chat',
    privacyMode: 'air_gapped' as const,
  };

  const queued = await tryExecuteAssistantIntent({
    ...base,
    offlineBrain,
    userId: 'tester',
    prompt: 'esqueça que eu prefiro reuniões pela manhã',
  });
  assert.equal(queued.detected?.name, 'manage_memory');

  // Outro usuário não vê nem confirma a ação pendente do dono.
  const otherUser = await tryExecuteAssistantIntent({
    ...base,
    offlineBrain,
    userId: 'outro',
    prompt: 'confirmo a execução',
  });
  assert.match(otherUser.result?.reply || '', /não há nenhuma ação/i);

  const first = await tryExecuteAssistantIntent({
    ...base,
    offlineBrain,
    userId: 'tester',
    prompt: 'confirmo a execução',
  });
  assert.match(first.result?.reply || '', /memória/i);

  // Segunda confirmação não repete a exclusão.
  const second = await tryExecuteAssistantIntent({
    ...base,
    offlineBrain,
    userId: 'tester',
    prompt: 'confirmo a execução',
  });
  assert.match(second.result?.reply || '', /não há nenhuma ação/i);
});

test('apagar memória exige confirmação e só então apaga', async () => {
  const db = new DatabaseSync(':memory:');
  const offlineBrain = new OfflineBrainEngine(db);
  offlineBrain.setGovernancePrefs('tester', 'semi_autonomous', 'air_gapped');
  const deps = {
    db,
    req: {} as Request,
    store: {} as LocalSqliteBrainStore,
    offlineBrain,
    userId: 'tester',
    routeActionKind: 'chat',
    privacyMode: 'air_gapped' as const,
  };
  const queued = await tryExecuteAssistantIntent({
    ...deps,
    prompt: 'esqueça que eu prefiro reuniões pela manhã',
  });
  assert.equal(queued.detected?.name, 'manage_memory');
  assert.match(queued.result?.reply || '', /confirmo a execução/i);

  const confirmed = await tryExecuteAssistantIntent({
    ...deps,
    prompt: 'confirmo a execução',
  });
  assert.equal(confirmed.detected?.name, 'confirm_action');
  assert.match(confirmed.result?.reply || '', /memória/i);
});
