/**
 * Capacidades de Sistema.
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
// Sistema
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.system.status',
  namespace: 'studio.system',
  title: 'Status do sistema',
  description: 'Retorna uptime, modo, kill switch e contagens do catálogo.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['system'],
  handler: () => ({
    uptime_seconds: Math.floor(process.uptime()),
    kill_switch_active: serverState.killSwitchActive,
    network_isolated: serverState.networkIsolated,
    performance_mode: serverState.performanceModeState.mode,
    agents: serverState.agentsList.length,
    workflows: serverState.savedWorkflows.length,
    pending_approvals: serverState.approvals.filter((item) => item.status === 'pending').length,
  }),
});

defineCapability({
  id: 'studio.system.kill_switch',
  namespace: 'studio.system',
  title: 'Kill switch',
  description: 'Liga/desliga a contenção global. Ligar exige aprovação.',
  risk: 'destructive',
  undoable: true,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({ active: z.boolean(), reason: z.string().max(500).optional() }),
  tags: ['system', 'security'],
  handler: (input, ctx) => {
    const previous = serverState.killSwitchActive;
    serverState.killSwitchActive = Boolean(input.active);
    ctx.registerUndo?.({
      label: `Restaurar kill switch (${previous ? 'ativo' : 'inativo'})`,
      run: () => {
        serverState.killSwitchActive = previous;
      },
    });
    return { kill_switch_active: serverState.killSwitchActive, reason: input.reason || null };
  },
});

defineCapability({
  id: 'studio.system.undo',
  namespace: 'studio.system',
  title: 'Desfazer última ação',
  description: 'Executa a operação inversa da última escrita reversível.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({ undo_id: z.string().max(120).optional() }),
  tags: ['system', 'undo'],
  handler: async (input) => {
    if (input.undo_id) {
      const { performUndo } = await import('../undoLedger.ts');
      return performUndo(input.undo_id);
    }
    return undoLatest();
  },
});

defineCapability({
  id: 'studio.system.set_mode',
  namespace: 'studio.system',
  title: 'Definir modo de performance',
  description: 'Alterna entre balanced, performance e eco.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ mode: z.enum(['balanced', 'performance', 'eco']) }),
  tags: ['system'],
  handler: (input, ctx) => {
    const previous = serverState.performanceModeState.mode;
    serverState.performanceModeState.mode = input.mode;
    ctx.registerUndo?.({
      label: `Restaurar modo ${previous}`,
      run: () => {
        serverState.performanceModeState.mode = previous;
      },
    });
    return { mode: serverState.performanceModeState.mode };
  },
});
