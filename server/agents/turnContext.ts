/**
 * Montagem única do contexto de turno por agente.
 *
 * O Chat (`/chat` e `/chat/stream`), o HUD (`/assistant/command`) e o
 * Playground de agentes precisam enxergar o MESMO pacote para o mesmo agente:
 * persona/missão, SOUL/MEMORY/SKILL, referências, skills ativas, memórias do
 * agente e do Segundo Cérebro, context sets, projeto e histórico.
 *
 * A fonte de verdade do orçamento continua sendo `AGENT_CONTEXT_LIMITS`
 * (`contextBudget.ts`) aplicada por `buildAgentRuntimeContext`. Este módulo só
 * reúne as entradas a partir do estado do servidor/store para que nenhuma
 * superfície precise reimplementar a coleta (e acabe com um pacote mais pobre).
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { serverState, getAgentMemoriesForOwner } from '../state/serverState.ts';
import type { AgentServerRecord } from '../state/types.ts';
import { searchBrainMemories } from '../../frontend-antigo/services/brain/secondBrain.ts';
import { canAgentAccessResource } from '../../frontend-antigo/services/store/integrationsCatalog.ts';
import type { AgentCoreConfig } from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import {
  buildAgentRuntimeContext,
  type AgentRouteEntry,
  type BuiltAgentRuntimeContext,
} from './agentRuntime.ts';
import { buildAgentPackagePrompt, type AgentPackagePromptResult } from './agentPackagePrompt.ts';
import { findAgentRouteForOwner } from './agentOwnerScope.ts';
import { pickFallbackAgent } from './agentFallback.ts';

export interface BuildTurnContextInput {
  store: LocalSqliteBrainStore;
  ownerUserId: string;
  prompt: string;
  /**
   * Papel do agente ativo resolvido pelo plano/rota. Ausente, vazio ou
   * desconhecido cai no Maestro (mesmo contexto, sem especialista).
   */
  agentRole?: string | null;
  historyMessages?: Array<{ role?: string; content?: string }>;
  projectId?: string | null;
  /** Sobrescrita manual do modelo (ex.: seletor do Chat). */
  requestedModel?: string | null;
  /** Modelo padrão do sistema quando nada mais resolve. */
  systemDefaultModel?: string | null;
  geminiReady?: boolean;
  /** `off`/`project_only` desligam a busca no Segundo Cérebro, como no chat. */
  memoryScope?: string;
  executionModeHint?: 'plan' | 'ask' | 'auto' | string;
  extraNotes?: string[];
}

export interface BuiltTurnContext {
  agent: AgentServerRecord;
  agentCore: AgentCoreConfig;
  agentPackage: AgentPackagePromptResult;
  runtime: BuiltAgentRuntimeContext;
}

/**
 * Agente dono do turno: o papel pedido quando existe no catálogo; senão o
 * Maestro (nunca um especialista operacional arbitrário).
 */
export function resolveTurnAgent(agentRole?: string | null): AgentServerRecord {
  const role = String(agentRole || '').trim();
  const requested = role ? serverState.agentsList.find((agent) => agent.role === role) : undefined;
  if (requested) return requested;
  return (
    pickFallbackAgent(serverState.agentsList) ??
    serverState.agentsList[0] ?? {
      role: 'calmon_master',
      name: 'Maestro Orquestrador',
      proper_name: 'Maestro',
      handle: '@maestro',
      category: 'orchestration',
      mission: 'Orquestra especialistas e sintetiza resultados.',
      preferred_model: 'auto',
      routing_policy: 'auto_hybrid',
      autonomy_level: 'ask_approval',
      is_read_only: false,
      strict_focus: false,
      strict_topic: '',
      delegation_targets: [],
      allowed_tools: [],
      system_prompt: 'Você é o Maestro Orquestrador.',
      mascot: { id: 'maestro_slime', color: '#f97316', accessory: 'headphones', mood: 'idle' },
      version: 1,
      updated_at: new Date().toISOString(),
    }
  );
}

export function buildTurnContext(input: BuildTurnContextInput): BuiltTurnContext {
  const agent = resolveTurnAgent(input.agentRole);
  const agentCore = input.store.getAgentCore(input.ownerUserId, agent.role, {
    name: agent.name,
    proper_name: agent.proper_name,
    handle: agent.handle,
    mission: agent.mission,
    preferred_model: agent.preferred_model,
  });

  const references = input.store.listAgentReferences(input.ownerUserId, agent.role).map((reference) => ({
    path: reference.path,
    title: reference.title,
    when_to_load: reference.when_to_load,
  }));
  const agentPackage = buildAgentPackagePrompt({
    prompt: input.prompt,
    soul_markdown: agentCore.soul_markdown,
    memory_markdown: agentCore.memory_markdown,
    skill_markdown: agentCore.skill_markdown,
    references,
  });

  const memoryScope = String(input.memoryScope || 'auto');
  const brainMemories =
    memoryScope === 'off' || memoryScope === 'project_only'
      ? []
      : searchBrainMemories(serverState.brainMemories, input.prompt, {
          username: input.ownerUserId,
          limit: 3,
        });
  const contextSets = serverState.contextSets.filter((contextSet) =>
    canAgentAccessResource(contextSet.allowed_agents, agent.role)
  );

  const projectId = input.projectId ? String(input.projectId) : '';
  const workspaceProject = projectId
    ? serverState.workspaceProjects.find((project) => project.id === projectId) || null
    : null;
  const projectMemories = projectId ? serverState.projectMemories.get(projectId) || [] : [];

  const runtime = buildAgentRuntimeContext({
    agent,
    agentCore,
    skillsList: serverState.skillsList,
    agentMemories: getAgentMemoriesForOwner(input.ownerUserId, agent.role),
    brainMemories,
    contextSets,
    workspaceProject,
    projectMemories,
    historyMessages: input.historyMessages || [],
    agentRoute: findAgentRouteForOwner(
      serverState.agentRoutes,
      input.ownerUserId,
      agent.role
    ) as AgentRouteEntry | null,
    agentPackage,
    explicitChatOverride: input.requestedModel,
    systemDefaultModel: input.systemDefaultModel,
    geminiReady: input.geminiReady,
    extraNotes: input.extraNotes,
    executionModeHint: input.executionModeHint,
  });

  return { agent, agentCore, agentPackage, runtime };
}
