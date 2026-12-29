import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request } from 'express';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  getAgentMemoriesForOwner,
  serverState,
} from '../state/serverState.ts';
import { searchBrainMemories } from '../../frontend-antigo/services/brain/secondBrain.ts';
import { canAgentAccessResource } from '../../frontend-antigo/services/store/integrationsCatalog.ts';
import {
  buildAgentRuntimeContext,
  type AgentRouteEntry,
} from './agentRuntime.ts';
import { findAgentRouteForOwner } from './agentOwnerScope.ts';
import { isMasterAgentRole, pickFallbackAgent } from './agentFallback.ts';
import { AGENT_CONTEXT_LIMITS } from './contextBudget.ts';
import { buildTurnContext, resolveTurnAgent } from './turnContext.ts';
import { generateAssistantReply } from '../maestro/assistantLlm.ts';

function createTempStore(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-turn-context-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  t.after(() => {
    try {
      store.close();
    } catch {
      // já fechado
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows pode segurar handles do SQLite por alguns ms.
    }
  });
  return store;
}

const AGENT_ROLE = 'english_tutor';
const PROMPT = 'Me ajude a praticar inglês para uma entrevista.';

function seedAgent(store: ReturnType<typeof createLocalSqliteBrainStore>) {
  store.upsertAgentCore('admin', AGENT_ROLE, {
    soul_markdown: 'SOUL do especialista de inglês.',
    memory_markdown: '## Fatos duráveis\nO aluno prefere aulas curtas.',
    skill_markdown: '# Skill\n\n## When to use\nEntrevistas.\n\n## Decision rules\nCorrija com empatia.',
    primary_model: 'modelo-do-agente',
  });
  store.upsertAgentReference('admin', AGENT_ROLE, {
    path: 'references/entrevista.md',
    title: 'Roteiro de Entrevista',
    when_to_load: 'sempre',
    content_markdown: '# roteiro',
    origin: 'user',
  });
}

test('HUD e chat montam o mesmo pacote e os mesmos limites para o mesmo agente', (t) => {
  const store = createTempStore(t);
  seedAgent(store);
  const historyMessages = [
    { role: 'user', content: 'turno antigo' },
    { role: 'assistant', content: 'resposta antiga' },
  ];

  const hud = buildTurnContext({
    store,
    ownerUserId: 'admin',
    prompt: PROMPT,
    agentRole: AGENT_ROLE,
    historyMessages,
    projectId: 'calmon-ai-hub',
    requestedModel: 'modelo-override',
    systemDefaultModel: 'modelo-padrao',
    geminiReady: false,
  });

  // Exatamente o que o /chat/stream faz hoje com o agente primário.
  const chat = buildAgentRuntimeContext({
    agent: hud.agent,
    agentCore: hud.agentCore,
    skillsList: serverState.skillsList,
    agentMemories: getAgentMemoriesForOwner('admin', AGENT_ROLE),
    brainMemories: searchBrainMemories(serverState.brainMemories, PROMPT, {
      username: 'admin',
      limit: 3,
    }),
    contextSets: serverState.contextSets.filter((contextSet) =>
      canAgentAccessResource(contextSet.allowed_agents, AGENT_ROLE)
    ),
    workspaceProject:
      serverState.workspaceProjects.find((project) => project.id === 'calmon-ai-hub') || null,
    projectMemories: serverState.projectMemories.get('calmon-ai-hub') || [],
    historyMessages,
    agentRoute: findAgentRouteForOwner(
      serverState.agentRoutes,
      'admin',
      AGENT_ROLE
    ) as AgentRouteEntry | null,
    agentPackage: hud.agentPackage,
    explicitChatOverride: 'modelo-override',
    systemDefaultModel: 'modelo-padrao',
    geminiReady: false,
  });

  assert.equal(hud.agent.role, AGENT_ROLE);
  assert.equal(hud.runtime.systemInstruction, chat.systemInstruction);
  assert.deepEqual(hud.runtime.history, chat.history);
  assert.deepEqual(hud.runtime.skillsUsed, chat.skillsUsed);
  assert.deepEqual(hud.runtime.contextBudget, chat.contextBudget);
  // Mesmo teto agregado do chat (AGENT_CONTEXT_LIMITS/contextBudget).
  assert.equal(hud.runtime.contextBudget.maxTurnChars, AGENT_CONTEXT_LIMITS.maxTurnChars);
  assert.equal(hud.runtime.contextBudget.maxTurnTokens, AGENT_CONTEXT_LIMITS.maxTurnTokens);
  // O pacote realmente entrou no prompt.
  assert.match(hud.runtime.systemInstruction, /SOUL do especialista de inglês/);
  assert.match(hud.runtime.systemInstruction, /Fatos duráveis/);
  assert.match(hud.runtime.systemInstruction, /Roteiro de Entrevista/);

  // Sem override, o modelo vem do núcleo do agente (precedência do Chat).
  const fromCore = buildTurnContext({
    store,
    ownerUserId: 'admin',
    prompt: PROMPT,
    agentRole: AGENT_ROLE,
    geminiReady: false,
  });
  assert.equal(fromCore.runtime.resolvedModel.requestedModel, 'modelo-do-agente');
  assert.equal(fromCore.runtime.resolvedModel.source, 'agent_core');
});

test('HUD sem especialista usa o Maestro com o mesmo contexto', (t) => {
  const store = createTempStore(t);
  const expectedMaster = pickFallbackAgent(serverState.agentsList);

  for (const agentRole of [undefined, null, '', 'agente_inexistente']) {
    const hud = buildTurnContext({ store, ownerUserId: 'admin', prompt: 'Bom dia!', agentRole });
    assert.equal(hud.agent.role, expectedMaster?.role);
    assert.ok(isMasterAgentRole(hud.agent.role), `esperava Maestro, recebi ${hud.agent.role}`);
    assert.equal(hud.runtime.contextBudget.maxTurnChars, AGENT_CONTEXT_LIMITS.maxTurnChars);
  }
  assert.equal(resolveTurnAgent('agente_inexistente').role, expectedMaster?.role);
});

test('HUD respeita o orçamento de histórico do chat', (t) => {
  const store = createTempStore(t);
  const historyMessages = Array.from({ length: 40 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `turno ${index} ${'x'.repeat(600)}`,
  }));

  const hud = buildTurnContext({
    store,
    ownerUserId: 'admin',
    prompt: PROMPT,
    agentRole: AGENT_ROLE,
    historyMessages,
  });

  assert.ok(hud.runtime.history.length <= AGENT_CONTEXT_LIMITS.historyMaxTurns);
  const historyChars = hud.runtime.history.reduce((total, turn) => total + turn.content.length, 0);
  assert.ok(historyChars <= AGENT_CONTEXT_LIMITS.historyMaxChars);
  assert.ok(hud.runtime.contextBudget.totalChars <= AGENT_CONTEXT_LIMITS.maxTurnChars);
});

test('resposta LLM do HUD recebe o pacote SOUL/MEMORY/SKILL do agente ativo', async (t) => {
  const store = createTempStore(t);
  seedAgent(store);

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
      return new Response(
        `${JSON.stringify({ message: { role: 'assistant', content: 'Resposta local.' } })}\n`,
        { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const previousOllama = serverState.providerConnectivity.ollama_connected;
  const previousGemini = serverState.providerConnectivity.gemini_connected;
  serverState.providerConnectivity.ollama_connected = true;
  serverState.providerConnectivity.gemini_connected = false;
  t.after(() => {
    globalThis.fetch = originalFetch;
    serverState.providerConnectivity.ollama_connected = previousOllama;
    serverState.providerConnectivity.gemini_connected = previousGemini;
  });

  const reply = await generateAssistantReply({
    req: { headers: {} } as Request,
    store,
    userId: 'admin',
    prompt: PROMPT,
    orchestration: {
      mode: 'single',
      invoked_agents: [{ role: AGENT_ROLE, name: 'Professor de Inglês' }],
      steps: ['Responder diretamente'],
      summary: 'Execução direta · Professor de Inglês',
    },
  });

  assert.ok(reply, 'O provedor local deveria ter respondido.');
  assert.ok(chatBodies.length >= 1, 'Ollama local deveria ter sido chamado.');
  const systemInstruction = String(chatBodies[0].messages?.[0]?.content || '');
  assert.match(systemInstruction, /SOUL do especialista de inglês/);
  assert.match(systemInstruction, /Fatos duráveis/);
  assert.match(systemInstruction, /Roteiro de Entrevista/);
  // O HUD mantém a identidade própria e anexa o pacote unificado.
  assert.match(systemInstruction, /assistente pessoal do ecossistema Calmon Studio/);
});
