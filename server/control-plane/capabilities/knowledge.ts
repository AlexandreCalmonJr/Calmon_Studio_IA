/**
 * Capacidades de Conhecimento.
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
// Conhecimento
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.knowledge.save_memory',
  namespace: 'studio.knowledge',
  title: 'Salvar memória',
  description: 'Salva conhecimento reutilizável com tags e fonte.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    title: z.string().min(1).max(200),
    content: z.string().min(1).max(20_000),
    tags: z.array(z.string().max(60)).max(20).optional(),
    source: z.string().max(240).optional(),
  }),
  tags: ['knowledge'],
  handler: (input, ctx) => {
    const record = {
      id: makeId('mem'),
      title: input.title,
      content: input.content,
      tags: input.tags || [],
      source: input.source || 'assistant',
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    controlPlaneState.knowledge.unshift(record);
    if (controlPlaneState.knowledge.length > 1_000) controlPlaneState.knowledge.length = 1_000;
    ctx.registerUndo?.({
      label: `Esquecer memória ${record.title}`,
      run: () => {
        controlPlaneState.knowledge = controlPlaneState.knowledge.filter((item) => item.id !== record.id);
      },
    });
    return { memory_id: record.id, title: record.title };
  },
});

defineCapability({
  id: 'studio.knowledge.search',
  namespace: 'studio.knowledge',
  title: 'Buscar no conhecimento',
  description: 'Busca por termos no conhecimento salvo, com citação da fonte.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(20).optional() }),
  tags: ['knowledge'],
  handler: (input) => {
    const terms = String(input.query).toLowerCase().split(/\s+/).filter(Boolean);
    const scored = controlPlaneState.knowledge
      .map((item) => {
        const haystack = `${item.title} ${item.content} ${item.tags.join(' ')}`.toLowerCase();
        const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
        return { item, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit || 5);
    return {
      results: scored.map(({ item, score }) => ({
        id: item.id,
        title: item.title,
        excerpt: item.content.slice(0, 500),
        source: item.source,
        score,
      })),
    };
  },
});

defineCapability({
  id: 'studio.knowledge.forget',
  namespace: 'studio.knowledge',
  title: 'Esquecer memória',
  description: 'Remove uma memória (ação destrutiva, exige aprovação).',
  risk: 'destructive',
  undoable: true,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({ memory_id: z.string().min(1).max(120) }),
  tags: ['knowledge'],
  handler: (input, ctx) => {
    const record = controlPlaneState.knowledge.find((item) => item.id === input.memory_id);
    if (!record) throw new Error('Memória não encontrada.');
    controlPlaneState.knowledge = controlPlaneState.knowledge.filter((item) => item.id !== input.memory_id);
    ctx.registerUndo?.({
      label: `Restaurar memória ${record.title}`,
      run: () => {
        controlPlaneState.knowledge.unshift(record);
      },
    });
    return { forgotten: true, memory_id: input.memory_id };
  },
});
