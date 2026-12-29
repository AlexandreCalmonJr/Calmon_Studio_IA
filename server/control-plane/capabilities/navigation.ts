/**
 * Capacidades de Navegação.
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
// Navegação
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.navigation.list',
  namespace: 'studio.navigation',
  title: 'Listar módulos do Studio',
  description: 'Lista todos os módulos navegáveis e o módulo ativo.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['navigation'],
  handler: () => ({
    active_module: controlPlaneState.navigation.active_module,
    modules: STUDIO_MODULES.map((module) => ({
      id: module.id,
      label: module.label,
      groupId: module.groupId,
    })),
  }),
});

function openModule(input: { module_id: string; focus?: boolean }, ctx: ToolContext) {
  const moduleId = String(input.module_id || '').trim();
  if (!VALID_STUDIO_MODULE_IDS.has(moduleId)) {
    throw new Error(`Módulo inválido: ${moduleId}`);
  }
  const previous = controlPlaneState.navigation.active_module;
  controlPlaneState.navigation = {
    active_module: moduleId,
    history: previous ? [...controlPlaneState.navigation.history, previous].slice(-30) : controlPlaneState.navigation.history,
    updated_at: nowIso(),
  };
  const module = STUDIO_MODULES.find((item) => item.id === moduleId);
  ctx.registerUndo?.({
    label: `Fechar ${module?.label || moduleId}`,
    run: () => {
      controlPlaneState.navigation.active_module = previous;
      controlPlaneState.navigation.updated_at = nowIso();
    },
  });
  return { active_module: moduleId, label: module?.label || moduleId, focused: input.focus !== false };
}

defineCapability({
  id: 'studio.navigation.open',
  namespace: 'studio.navigation',
  title: 'Abrir módulo do Studio',
  description: 'Abre um módulo do Studio por id e opcionalmente o foca.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ module_id: z.string().min(1).max(80), focus: z.boolean().optional() }),
  tags: ['navigation'],
  handler: openModule,
});

defineCapability({
  id: 'studio.navigation.focus',
  namespace: 'studio.navigation',
  title: 'Focar módulo do Studio',
  description: 'Traz um módulo já aberto para o primeiro plano.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ module_id: z.string().min(1).max(80) }),
  tags: ['navigation'],
  handler: (input, ctx) => openModule({ ...input, focus: true }, ctx),
});

defineCapability({
  id: 'studio.navigation.close',
  namespace: 'studio.navigation',
  title: 'Fechar módulo do Studio',
  description: 'Fecha o módulo ativo, preservando o histórico de navegação.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({}),
  tags: ['navigation'],
  handler: (_input, ctx) => {
    const previous = controlPlaneState.navigation.active_module;
    controlPlaneState.navigation.active_module = null;
    controlPlaneState.navigation.updated_at = nowIso();
    ctx.registerUndo?.({
      label: 'Reabrir módulo fechado',
      run: () => {
        controlPlaneState.navigation.active_module = previous;
        controlPlaneState.navigation.updated_at = nowIso();
      },
    });
    return { closed: previous };
  },
});

defineCapability({
  id: 'studio.navigation.back',
  namespace: 'studio.navigation',
  title: 'Voltar no Studio',
  description: 'Volta para o módulo anterior do histórico.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({}),
  tags: ['navigation'],
  handler: (_input, ctx) => {
    const previous = controlPlaneState.navigation.active_module;
    const history = [...controlPlaneState.navigation.history];
    const next = history.pop() || null;
    controlPlaneState.navigation = { active_module: next, history, updated_at: nowIso() };
    ctx.registerUndo?.({
      label: 'Refazer navegação',
      run: () => {
        controlPlaneState.navigation.active_module = previous;
        if (previous) controlPlaneState.navigation.history = [...history, previous];
        controlPlaneState.navigation.updated_at = nowIso();
      },
    });
    return { active_module: next };
  },
});

defineCapability({
  id: 'studio.navigation.deep_link',
  namespace: 'studio.navigation',
  title: 'Deep link do Studio',
  description: 'Abre um módulo com parâmetros de deep link.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    module_id: z.string().min(1).max(80),
    params: z.record(z.string(), z.string()).optional(),
  }),
  tags: ['navigation'],
  handler: (input, ctx) => ({
    ...openModule({ module_id: input.module_id, focus: true }, ctx),
    params: input.params || {},
  }),
});
