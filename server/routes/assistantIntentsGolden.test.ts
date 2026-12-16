import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Request } from 'express';
import { OfflineBrainEngine } from '../brain/offlineBrainEngine.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { resolveAssistantIntent } from './assistantIntents/intentResolution.ts';
import { isMaestroOwnedIntent } from './assistantIntents/maestroOwnedIntents.ts';
import { tryExecuteAssistantIntent } from './assistantIntents/index.ts';

/**
 * Golden set das intenções pessoais.
 *
 * O detector compartilhado é uma lista ordenada; estes casos travam a
 * prioridade determinística aplicada pelo executor (CPU ≠ clima, lista
 * nomeada ≠ gerenciador genérico) e a alcançabilidade dos handlers
 * conversacionais no modo local.
 */
const GOLDEN_CASES: Array<{ text: string; expected: string }> = [
  // Hardware/sistema nunca vira clima.
  { text: 'qual a temperatura da CPU?', expected: 'system_monitoring' },
  { text: 'temperatura do processador agora', expected: 'system_monitoring' },
  { text: 'como está a memória RAM?', expected: 'system_monitoring' },
  { text: 'saúde do servidor', expected: 'system_monitoring' },
  // Clima continua clima.
  { text: 'qual a previsão do tempo?', expected: 'get_weather' },
  { text: 'vai chover amanhã?', expected: 'get_weather' },
  // Dispositivo da casa continua dispositivo.
  { text: 'qual a temperatura do ar condicionado?', expected: 'check_device_status' },
  // Lista nomeada é todo_list; ciclo de vida é manage_tasks.
  { text: 'lista de compras', expected: 'todo_list' },
  { text: 'adiciona leite à lista de compras', expected: 'todo_list' },
  { text: 'mostra a lista de tarefas', expected: 'todo_list' },
  { text: 'conclui a tarefa de revisar o relatório', expected: 'manage_tasks' },
  { text: 'minhas tarefas pendentes', expected: 'manage_tasks' },
  // Resumo de mensagens vence a listagem.
  { text: 'resume minhas mensagens não lidas', expected: 'summarize_messages' },
  // Sem sobreposição: o resultado do detector é preservado.
  { text: 'gastei 30 reais no mercado', expected: 'log_expense' },
  { text: 'pausa a música', expected: 'control_media' },
];

test('golden set: prioridade determinística entre intenções sobrepostas', () => {
  for (const item of GOLDEN_CASES) {
    assert.equal(
      resolveAssistantIntent(item.text)?.name,
      item.expected,
      `"${item.text}" resolveu como ${resolveAssistantIntent(item.text)?.name ?? 'null'}`
    );
    // Determinístico: repetir não muda o resultado.
    assert.equal(resolveAssistantIntent(item.text)?.name, resolveAssistantIntent(item.text)?.name);
  }
});

function createContext(): {
  db: DatabaseSync;
  offlineBrain: OfflineBrainEngine;
  req: Request;
  store: LocalSqliteBrainStore;
} {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    offlineBrain: new OfflineBrainEngine(db),
    req: {} as Request,
    store: {} as LocalSqliteBrainStore,
  };
}

function run(
  prompt: string,
  context: ReturnType<typeof createContext>,
  privacyMode: 'hybrid_redacted' | 'air_gapped' = 'hybrid_redacted'
) {
  return tryExecuteAssistantIntent({
    ...context,
    userId: 'tester',
    prompt,
    routeActionKind: 'chat',
    privacyMode,
  });
}

test('CPU não vira clima no executor', async () => {
  const context = createContext();
  const execution = await run('qual a temperatura da CPU?', context);
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'system_monitoring');
  assert.match(execution.result?.reply ?? '', /CPU|Memória RAM/i);
  // O Maestro também não deve tratar hardware como clima.
  assert.equal(isMaestroOwnedIntent('qual a temperatura da CPU?'), false);
  assert.equal(isMaestroOwnedIntent('qual a previsão do tempo?'), true);
});

test('todo_list usa a mesma tabela para listar, inserir e remover', async () => {
  const context = createContext();
  const added = await run('adiciona leite à lista de compras', context);
  assert.equal(added.handled, true);
  assert.equal(added.detected?.name, 'todo_list');

  const inserted = context.db
    .prepare("SELECT title, list_name FROM assistant_intent_tasks WHERE user_id = 'tester'")
    .all() as Array<{ title: string; list_name: string }>;
  assert.equal(inserted.length, 1);
  assert.match(inserted[0].title, /leite/i);
  assert.equal(inserted[0].list_name, 'Compras');

  const listed = await run('mostra a lista de compras', context);
  assert.match(listed.result?.reply ?? '', /leite/i);

  const removed = await run('tira leite da lista de compras', context);
  assert.equal(removed.handled, true);
  const remaining = context.db
    .prepare("SELECT COUNT(*) AS total FROM assistant_intent_tasks WHERE user_id = 'tester'")
    .get() as { total: number };
  assert.equal(Number(remaining.total), 0);

  const empty = await run('mostra a lista de compras', context);
  assert.match(empty.result?.reply ?? '', /vazia/i);
});

test('handlers conversacionais são alcançáveis no modo local', async () => {
  const context = createContext();

  const smallTalk = await run('tudo bem com você?', context, 'air_gapped');
  assert.equal(smallTalk.handled, true);
  assert.equal(smallTalk.detected?.name, 'small_talk');
  assert.ok(smallTalk.result?.reply);

  const fallback = await run('xyzzy plugh', context, 'air_gapped');
  assert.equal(fallback.handled, true);
  assert.equal(fallback.detected?.name, 'fallback');
  assert.match(fallback.result?.reply ?? '', /não entendi/i);

  const unknown = await run('qual a capital da Austrália?', context, 'air_gapped');
  assert.equal(unknown.handled, true);
  assert.equal(unknown.detected?.name, 'unknown');
  assert.match(unknown.result?.reply ?? '', /não entendi/i);
});

test('conversa livre no modo híbrido continua do LLM', async () => {
  const context = createContext();
  for (const prompt of ['Obrigado, valeu!', 'Tudo bem com você?']) {
    const execution = await run(prompt, context);
    assert.equal(execution.handled, false, `"${prompt}" não deveria ser interceptado`);
  }
});
