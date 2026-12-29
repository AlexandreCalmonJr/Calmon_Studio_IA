/**
 * Capacidades de Agentes.
 *
 * Importado por `../capabilities.ts`; a ordem dos defines compõe o manifesto.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  serverState,
  nowIso,
  recordAgentVersion,
} from '../../state/serverState.ts';
import type { AgentServerRecord } from '../../state/types.ts';
import { STUDIO_MODULES, VALID_STUDIO_MODULE_IDS } from '../studioModules.ts';
import { generateAppBlueprint, packageProjectToZipBuffer } from '../../studios/appBuilderServer.ts';
import { parseWorkflowPromptToGraph } from '../../../frontend-antigo/services/agents/multiOrchestrator.ts';
import {
  controlPlaneState,
  getSessionMemory,
  getProactivityPreferences,
  pushArtifact,
  pushCreativeJob,
} from '../state.ts';
import {
  closeLiveSession,
  getLiveSession,
  interruptLiveSession,
  listLiveSessions,
  openLiveSession,
  setLiveMode,
  setLiveMuted,
} from '../liveSessionManager.ts';
import { describeContext, captureContext, redactPii } from '../contextService.ts';
import { configure as configureProactivity, snooze, status as proactivityStatus, suggest } from '../proactivityService.ts';
import {
  deleteSessionSummary,
  getSessionSummary,
  saveSessionSummary,
  summarizeSession,
} from '../memorySummarizer.ts';
import {
  detectLoops,
  readCostSummary,
  readTrace,
  summarizeMetrics,
} from '../observability.ts';
import {
  listAutonomyOverrides,
  recommendAutonomy,
  setAutonomyOverride,
} from '../autonomyGovernor.ts';
import { evaluatePolicy } from '../policyEngine.ts';
import { undoLatest } from '../undoLedger.ts';
import type { CapabilityDefinition, RiskLevel, ToolContext } from '../types.ts';
import { deepClone, defineCapability, makeId } from '../capabilityRegistry.ts';

// ---------------------------------------------------------------------------
// Agentes
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.agents.list',
  namespace: 'studio.agents',
  title: 'Listar agentes',
  description: 'Lista o catálogo instalado com autonomia e ferramentas.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['agents'],
  handler: () => ({
    total: serverState.agentsList.length,
    agents: serverState.agentsList.map((agent) => ({
      role: agent.role,
      name: agent.name,
      proper_name: agent.proper_name,
      handle: agent.handle,
      category: agent.category,
      autonomy_level: agent.autonomy_level,
      allowed_tools: agent.allowed_tools,
      version: agent.version,
    })),
  }),
});

defineCapability({
  id: 'studio.agents.create',
  namespace: 'studio.agents',
  title: 'Criar agente',
  description: 'Cria um agente pausado (somente leitura) no catálogo.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    role: z.string().min(2).max(80),
    name: z.string().min(1).max(120),
    proper_name: z.string().min(1).max(80),
    handle: z.string().min(2).max(80),
    mission: z.string().max(1_000).optional(),
    category: z.string().max(80).optional(),
    allowed_tools: z.array(z.string().max(120)).max(50).optional(),
  }),
  tags: ['agents'],
  handler: (input, ctx) => {
    const role = String(input.role).trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (serverState.agentsList.some((agent) => agent.role === role)) {
      throw new Error(`Já existe um agente com o role ${role}.`);
    }
    const record: AgentServerRecord = {
      role,
      name: input.name,
      proper_name: input.proper_name,
      handle: input.handle.startsWith('@') ? input.handle : `@${input.handle}`,
      category: input.category || 'custom',
      mission: input.mission || 'Agente criado pelo assistente.',
      preferred_model: 'gemini-4-hydrogen',
      routing_policy: 'auto_hybrid',
      autonomy_level: 'read_only',
      is_read_only: true,
      strict_focus: true,
      strict_topic: input.mission || 'Escopo definido pelo usuário',
      delegation_targets: [],
      allowed_tools: [],
      system_prompt: `Você é ${input.proper_name}. ${input.mission || ''}`.trim(),
      mascot: { id: 'assistant_orb', color: '#38bdf8', accessory: 'none', mood: 'idle' },
      is_custom: true,
      version: 1,
      updated_at: nowIso(),
    };
    serverState.agentsList.push(record);
    recordAgentVersion(record, 'Criação via Control Plane');
    ctx.registerUndo?.({
      label: `Excluir agente ${record.proper_name}`,
      run: () => {
        serverState.agentsList = serverState.agentsList.filter((agent) => agent.role !== role);
      },
    });
    return { agent: record, paused: true, note: 'Agente criado em modo somente leitura.' };
  },
});

defineCapability({
  id: 'studio.agents.update_tools',
  namespace: 'studio.agents',
  title: 'Atualizar ferramentas do agente',
  description: 'Substitui allowed_tools do agente com snapshot para rollback.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ role: z.string().min(1).max(80), allowed_tools: z.array(z.string().max(120)).max(50) }),
  tags: ['agents'],
  handler: (input, ctx) => {
    const agent = serverState.agentsList.find((item) => item.role === input.role);
    if (!agent) throw new Error('Agente não encontrado.');
    const previous = [...agent.allowed_tools];
    agent.allowed_tools = [...input.allowed_tools];
    agent.version += 1;
    agent.updated_at = nowIso();
    recordAgentVersion(agent, 'allowed_tools atualizadas via Control Plane');
    ctx.registerUndo?.({
      label: `Restaurar ferramentas de ${agent.proper_name}`,
      run: () => {
        agent.allowed_tools = previous;
        agent.version += 1;
        agent.updated_at = nowIso();
      },
    });
    return { role: agent.role, allowed_tools: agent.allowed_tools, version: agent.version };
  },
});

defineCapability({
  id: 'studio.agents.pause',
  namespace: 'studio.agents',
  title: 'Pausar agente',
  description: 'Remove as ferramentas do agente (pausa efetiva) mantendo snapshot.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ role: z.string().min(1).max(80) }),
  tags: ['agents'],
  handler: (input, ctx) => {
    const agent = serverState.agentsList.find((item) => item.role === input.role);
    if (!agent) throw new Error('Agente não encontrado.');
    const previous = { tools: [...agent.allowed_tools], autonomy: agent.autonomy_level, readOnly: agent.is_read_only };
    agent.allowed_tools = [];
    agent.autonomy_level = 'read_only';
    agent.is_read_only = true;
    agent.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Retomar agente ${agent.proper_name}`,
      run: () => {
        agent.allowed_tools = previous.tools;
        agent.autonomy_level = previous.autonomy;
        agent.is_read_only = previous.readOnly;
        agent.updated_at = nowIso();
      },
    });
    return { role: agent.role, paused: true };
  },
});

defineCapability({
  id: 'studio.agents.resume',
  namespace: 'studio.agents',
  title: 'Retomar agente',
  description: 'Restaura a última versão de ferramentas do agente.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ role: z.string().min(1).max(80) }),
  tags: ['agents'],
  handler: (input, ctx) => {
    const agent = serverState.agentsList.find((item) => item.role === input.role);
    if (!agent) throw new Error('Agente não encontrado.');
    const versions = serverState.agentVersions.get(agent.role) || [];
    const snapshot: any = versions[0]?.snapshot;
    if (!snapshot) throw new Error('Sem versão para restaurar.');
    const previous = { tools: [...agent.allowed_tools], autonomy: agent.autonomy_level, readOnly: agent.is_read_only };
    agent.allowed_tools = [...(snapshot.allowed_tools || [])];
    agent.autonomy_level = snapshot.autonomy_level || 'read_only';
    agent.is_read_only = Boolean(snapshot.is_read_only);
    agent.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Repausar agente ${agent.proper_name}`,
      run: () => {
        agent.allowed_tools = previous.tools;
        agent.autonomy_level = previous.autonomy;
        agent.is_read_only = previous.readOnly;
      },
    });
    return { role: agent.role, resumed: true, allowed_tools: agent.allowed_tools };
  },
});

defineCapability({
  id: 'studio.agents.rollback',
  namespace: 'studio.agents',
  title: 'Rollback de agente',
  description: 'Restaura uma versão anterior do agente.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ role: z.string().min(1).max(80), version: z.number().int().min(1).optional() }),
  tags: ['agents'],
  handler: (input, ctx) => {
    const agent = serverState.agentsList.find((item) => item.role === input.role);
    if (!agent) throw new Error('Agente não encontrado.');
    const versions = serverState.agentVersions.get(agent.role) || [];
    const target: any = input.version
      ? versions.find((entry) => entry.version === input.version)
      : versions[0];
    if (!target?.snapshot) throw new Error('Versão não encontrada.');
    const snapshot = deepClone(target.snapshot);
    const current = deepClone(agent);
    Object.assign(agent, snapshot);
    agent.version += 1;
    agent.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Reverter rollback de ${agent.proper_name}`,
      run: () => {
        Object.assign(agent, current);
      },
    });
    return { role: agent.role, restored_version: target.version, version: agent.version };
  },
});

defineCapability({
  id: 'studio.agents.versions',
  namespace: 'studio.agents',
  title: 'Listar versões do agente',
  description: 'Lista o histórico de versões de um agente.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ role: z.string().min(1).max(80) }),
  tags: ['agents'],
  handler: (input) => {
    const versions = serverState.agentVersions.get(input.role) || [];
    return {
      role: input.role,
      versions: versions.map((entry) => ({ version: entry.version, saved_at: entry.saved_at, summary: entry.summary })),
    };
  },
});
