import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Request } from 'express';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { OfflineBrainEngine } from '../brain/offlineBrainEngine.ts';
import { detectIntent } from '../../frontend-antigo/services/assistant/intents/intentDetector.ts';
import { ALL_INTENTS } from '../../frontend-antigo/services/assistant/intents/intentCatalog.ts';
import {
  ASSISTANT_INTENT_HANDLERS,
  tryExecuteAssistantIntent,
} from './assistantIntents/index.ts';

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

function createRealStoreContext(): {
  db: DatabaseSync;
  offlineBrain: OfflineBrainEngine;
  req: Request;
  store: LocalSqliteBrainStore;
} {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-intent-mcp-'));
  const store = createLocalSqliteBrainStore({
    dataDir,
    brainName: 'Intent MCP Brain',
    assistantName: 'Calmon',
  });
  const db = store.getDatabaseHandle();
  return {
    db,
    offlineBrain: new OfflineBrainEngine(db),
    req: {} as Request,
    store,
  };
}

async function runRealStoreIntent(
  prompt: string
): Promise<Awaited<ReturnType<typeof tryExecuteAssistantIntent>>> {
  const { db, offlineBrain, req, store } = createRealStoreContext();
  return tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt,
    routeActionKind: 'chat',
  });
}

async function runIntent(
  prompt: string,
  options: { routeActionKind?: string } = {}
): Promise<Awaited<ReturnType<typeof tryExecuteAssistantIntent>>> {
  const { db, offlineBrain, req, store } = createContext();
  return tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt,
    routeActionKind: options.routeActionKind ?? 'chat',
  });
}

test('cada intenção do catálogo tem handler executável', () => {
  // O contrato completo (catálogo × detector × executor) vive em
  // assistantIntentContract.test.ts; aqui basta garantir o handler real.
  assert.ok(ALL_INTENTS.length >= 90);
  for (const intent of ALL_INTENTS) {
    assert.ok(
      ASSISTANT_INTENT_HANDLERS[intent.name],
      `intenção sem handler: ${intent.name}`
    );
  }
});

test('todos os exemplos do catálogo são detectados com a intenção correta', () => {
  let checked = 0;
  for (const intent of ALL_INTENTS) {
    for (const example of intent.examples) {
      const detected = detectIntent(example);
      assert.equal(
        detected?.name,
        intent.name,
        `exemplo "${example}" detectado como ${detected?.name ?? 'null'}`
      );
      checked += 1;
    }
  }
  assert.ok(checked >= 148, `esperava >= 148 exemplos, obtive ${checked}`);
});

test('log_expense grava a despesa no banco', async () => {
  const { db, offlineBrain, req, store } = createContext();
  const execution = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Gastei 12 euros na farmácia com cartão.',
    routeActionKind: 'chat',
  });
  assert.equal(execution.handled, true);
  const row = db
    .prepare('SELECT amount, currency, category FROM assistant_intent_expenses WHERE user_id = ?')
    .get('tester') as { amount: number; currency: string; category: string } | undefined;
  assert.ok(row, 'despesa deveria estar persistida');
  assert.equal(Number(row.amount), 12);
  assert.equal(row.currency, 'EUR');
  assert.equal(row.category, 'Saúde');
});

test('manage_tasks cria tarefa persistida', async () => {
  const { db, offlineBrain, req, store } = createContext();
  const execution = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Cria uma tarefa para rever o código.',
    routeActionKind: 'chat',
  });
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'manage_tasks');
  const row = db
    .prepare('SELECT title, status FROM assistant_intent_tasks WHERE user_id = ?')
    .get('tester') as { title: string; status: string } | undefined;
  assert.ok(row, 'tarefa deveria estar persistida');
  assert.match(row.title, /rever o c/i);
  assert.equal(row.status, 'pending');
});

test('take_note grava a nota com o conteúdo', async () => {
  const { db, offlineBrain, req, store } = createContext();
  const execution = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Anota a ideia para o próximo projeto: usar webhooks no backend.',
    routeActionKind: 'chat',
  });
  assert.equal(execution.handled, true);
  const row = db
    .prepare('SELECT content FROM assistant_intent_notes WHERE user_id = ?')
    .get('tester') as { content: string } | undefined;
  assert.ok(row, 'nota deveria estar persistida');
  assert.match(row.content, /webhooks/i);
});

test('create_reminder grava lembrete com título', async () => {
  const { db, offlineBrain, req, store } = createContext();
  const execution = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Lembra-me de pagar a fatura amanhã às 10h.',
    routeActionKind: 'chat',
  });
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'create_reminder');
  const row = db
    .prepare('SELECT task, due_at FROM assistant_intent_reminders WHERE user_id = ?')
    .get('tester') as { task: string; due_at: string | null } | undefined;
  assert.ok(row, 'lembrete deveria estar persistido');
  assert.match(row.task, /pagar a fatura/i);
  assert.ok(row.due_at, 'data de vencimento deveria ser resolvida');
});

test('send_message sem canal configurado é honesto e registra rascunho', async () => {
  const previous = {
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  };
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  try {
    const { db, offlineBrain, req, store } = createContext();
    const execution = await tryExecuteAssistantIntent({
      db,
      req,
      store,
      offlineBrain,
      userId: 'tester',
      prompt: 'Envia no WhatsApp para o João: já cheguei.',
      routeActionKind: 'chat',
    });
    assert.equal(execution.handled, true);
    assert.equal(execution.detected?.name, 'send_message');
    assert.match(execution.result?.reply ?? '', /WHATSAPP_ACCESS_TOKEN/);
    const row = db
      .prepare('SELECT status FROM assistant_intent_messages_log WHERE user_id = ?')
      .get('tester') as { status: string } | undefined;
    assert.equal(row?.status, 'pending_configuration');
  } finally {
    process.env.WHATSAPP_ACCESS_TOKEN = previous.WHATSAPP_ACCESS_TOKEN;
    process.env.WHATSAPP_PHONE_NUMBER_ID = previous.WHATSAPP_PHONE_NUMBER_ID;
    if (previous.WHATSAPP_ACCESS_TOKEN === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    if (previous.WHATSAPP_PHONE_NUMBER_ID === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  }
});

test('intenções de rota do Maestro não sequestram o turno (clima)', async () => {
  const execution = await runIntent('Como fica o tempo amanhã em São Paulo?', {
    routeActionKind: 'clima',
  });
  if (execution.detected?.name === 'get_weather') {
    assert.equal(execution.handled, false);
  }
});

test('modo air-gapped só executa intenções estritamente locais', async () => {
  const { db, offlineBrain, req, store } = createContext();
  const local = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Anota que preciso revisar o PR amanhã.',
    routeActionKind: 'chat',
    privacyMode: 'air_gapped',
  });
  assert.equal(local.handled, true);
  assert.equal(local.detected?.name, 'take_note');

  const external = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Pesquisa na web sobre energia solar.',
    routeActionKind: 'chat',
    privacyMode: 'air_gapped',
  });
  assert.equal(external.handled, false);
});

test('mcp_status mostra servidores nativos e estado real', async () => {
  const execution = await runRealStoreIntent('Qual o status dos servidores MCP?');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'mcp_status');
  assert.match(execution.result?.reply ?? '', /Memory MCP/);
  assert.match(execution.result?.reply ?? '', /Workspace Ops MCP/);
  assert.match(execution.result?.reply ?? '', /control-plane\/mcp/);
});

test('mcp_list_tools lista ferramentas nativas reais', async () => {
  const execution = await runRealStoreIntent('Lista as ferramentas MCP disponíveis.');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'mcp_list_tools');
  assert.match(execution.result?.reply ?? '', /memory\.search_hybrid/);
  assert.match(execution.result?.reply ?? '', /workspace\.health_report/);
});

test('mcp_call_tool executa ferramenta nativa com dados reais', async () => {
  const execution = await runRealStoreIntent(
    'usa a ferramenta workspace.health_report no servidor calmon Workspace Ops MCP'
  );
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'mcp_call_tool');
  assert.match(execution.result?.reply ?? '', /SQLite/);
});

test('mcp_add_server cadastra sem auto-aprovar e mcp_approve libera', async () => {
  const { db, offlineBrain, req, store } = createRealStoreContext();
  const added = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'Adiciona o servidor MCP Clima em https://mcp.example.com/mcp',
    routeActionKind: 'chat',
  });
  assert.equal(added.handled, true);
  assert.equal(added.detected?.name, 'mcp_add_server');
  const created = store.listMcpServers().find((server) => server.name === 'Clima');
  assert.ok(created, 'servidor MCP deveria estar cadastrado');
  assert.equal(created.is_approved, false);

  const approved = await tryExecuteAssistantIntent({
    db,
    req,
    store,
    offlineBrain,
    userId: 'tester',
    prompt: 'aprova o servidor MCP Clima',
    routeActionKind: 'chat',
  });
  assert.equal(approved.handled, true);
  assert.equal(approved.detected?.name, 'mcp_approve');
  assert.equal(
    store.listMcpServers().find((server) => server.name === 'Clima')?.is_approved,
    true
  );
});

test('studio_status confirma módulos e comandos do Calmon Studio', async () => {
  const execution = await runIntent('Qual o status do Calmon Studio?');
  assert.equal(execution.handled, true);
  assert.equal(execution.detected?.name, 'studio_status');
  assert.match(execution.result?.reply ?? '', /Calmon Studio conectado/);
  assert.match(execution.result?.reply ?? '', /comandos executáveis/);
});

test('conversa livre não é interceptada pelo executor', async () => {
  // Saudações e despedidas são determinísticas (ver assistantIntentMeta.test.ts).
  for (const prompt of ['Obrigado, valeu!', 'Tudo bem com você?']) {
    const execution = await runIntent(prompt);
    assert.equal(execution.handled, false, `"${prompt}" não deveria ser interceptado`);
  }
});
