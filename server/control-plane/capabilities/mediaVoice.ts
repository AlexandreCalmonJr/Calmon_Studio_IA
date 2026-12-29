/**
 * Capacidades de Mídia e voz.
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
// Mídia e voz
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.media.play',
  namespace: 'studio.media',
  title: 'Tocar mídia',
  description: 'Inicia a reprodução de uma faixa ou playlist.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ query: z.string().min(1).max(200) }),
  tags: ['media'],
  handler: (input, ctx) => {
    const previous = { ...controlPlaneState.media };
    controlPlaneState.media.playing = true;
    controlPlaneState.media.track = input.query;
    controlPlaneState.media.updated_at = nowIso();
    ctx.registerUndo?.({
      label: 'Pausar mídia',
      run: () => {
        controlPlaneState.media = previous;
      },
    });
    return { ...controlPlaneState.media };
  },
});

defineCapability({
  id: 'studio.media.pause',
  namespace: 'studio.media',
  title: 'Pausar mídia',
  description: 'Pausa a reprodução atual.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({}),
  tags: ['media'],
  handler: (_input, ctx) => {
    const previous = controlPlaneState.media.playing;
    controlPlaneState.media.playing = false;
    controlPlaneState.media.updated_at = nowIso();
    ctx.registerUndo?.({
      label: 'Retomar mídia',
      run: () => {
        controlPlaneState.media.playing = previous;
      },
    });
    return { ...controlPlaneState.media };
  },
});

defineCapability({
  id: 'studio.media.next',
  namespace: 'studio.media',
  title: 'Próxima faixa',
  description: 'Avança para a próxima faixa da fila.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({}),
  tags: ['media'],
  handler: () => ({ ...controlPlaneState.media, advanced: true }),
});

defineCapability({
  id: 'studio.media.set_voice',
  namespace: 'studio.media',
  title: 'Definir voz do assistente',
  description: 'Troca a voz de saída do assistente.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ voice: z.string().min(1).max(80) }),
  tags: ['media', 'voice'],
  handler: (input, ctx) => {
    const previous = controlPlaneState.media.voice;
    controlPlaneState.media.voice = input.voice;
    controlPlaneState.media.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Restaurar voz ${previous}`,
      run: () => {
        controlPlaneState.media.voice = previous;
      },
    });
    return { voice: controlPlaneState.media.voice };
  },
});

defineCapability({
  id: 'studio.media.read_cards',
  namespace: 'studio.media',
  title: 'Ler cartões em voz alta',
  description: 'Prepara o texto falado dos cartões visíveis.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ cards: z.array(z.string().max(2_000)).max(20).optional() }),
  tags: ['media', 'voice'],
  handler: (input) => {
    const cards = input.cards || [];
    return {
      card_count: cards.length,
      spoken_text: cards.length ? cards.join('. ') : 'Nenhum cartão visível para ler.',
      voice: controlPlaneState.media.voice,
    };
  },
});

defineCapability({
  id: 'studio.media.status',
  namespace: 'studio.media',
  title: 'Status da mídia',
  description: 'Retorna reprodução, volume e voz atuais.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['media'],
  handler: () => ({ ...controlPlaneState.media }),
});
