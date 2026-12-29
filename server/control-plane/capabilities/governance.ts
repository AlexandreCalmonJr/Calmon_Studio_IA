/**
 * Capacidades de Governança.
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
import { capabilities, deepClone, defineCapability, makeId } from '../capabilityRegistry.ts';

// ---------------------------------------------------------------------------
// Governança
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.governance.pending_approvals',
  namespace: 'studio.governance',
  title: 'Aprovações pendentes',
  description: 'Lista solicitações aguardando decisão humana.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['governance'],
  handler: () => ({
    approvals: serverState.approvals.filter((item) => item.status === 'pending'),
  }),
});

defineCapability({
  id: 'studio.governance.audit_query',
  namespace: 'studio.governance',
  title: 'Consultar auditoria',
  description: 'Retorna as entradas de auditoria mais recentes.',
  risk: 'read',
  undoable: false,
  scopes: ['audit:read'],
  inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional() }),
  tags: ['governance', 'audit'],
  handler: (input) => ({ entries: serverState.auditLogs.slice(0, input.limit || 30) }),
});

defineCapability({
  id: 'studio.governance.autonomy_status',
  namespace: 'studio.governance',
  title: 'Status de autonomia',
  description: 'Mostra recomendações de promoção de autonomia por evidência.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['governance', 'autonomy'],
  handler: () => ({
    overrides: listAutonomyOverrides(),
    recommendations: recommendAutonomy(),
    loops: detectLoops(),
  }),
});

defineCapability({
  id: 'studio.governance.set_autonomy',
  namespace: 'studio.governance',
  title: 'Ajustar autonomia',
  description: 'Define autonomia explícita de uma capacidade (com evidência).',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    capability_id: z.string().min(1).max(160),
    override: z.enum(['autonomous', 'ask_approval']),
  }),
  tags: ['governance', 'autonomy'],
  handler: (input, ctx) => {
    const capability = capabilities.get(input.capability_id);
    if (!capability) throw new Error('Capacidade não encontrada.');
    const before = listAutonomyOverrides();
    const previous = before.find((item) => item.capabilityId === input.capability_id)?.override;
    setAutonomyOverride(input.capability_id, input.override);
    ctx.registerUndo?.({
      label: `Restaurar autonomia de ${input.capability_id}`,
      run: () => {
        if (previous) setAutonomyOverride(input.capability_id, previous);
      },
    });
    return { capability_id: input.capability_id, override: input.override };
  },
});
