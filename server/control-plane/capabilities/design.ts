/**
 * Capacidades de Design.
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
// Design
// ---------------------------------------------------------------------------

function relativeLuminance(hex: string): number {
  const clean = String(hex || '').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  const channels = [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

defineCapability({
  id: 'studio.design.get_tokens',
  namespace: 'studio.design',
  title: 'Ler tokens de design',
  description: 'Retorna os token sets de marca disponíveis.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ token_set_id: z.string().max(120).optional() }),
  tags: ['design'],
  handler: (input) => ({
    tokens: input.token_set_id
      ? controlPlaneState.designTokens.filter((set) => set.id === input.token_set_id)
      : controlPlaneState.designTokens,
  }),
});

defineCapability({
  id: 'studio.design.apply_tokens',
  namespace: 'studio.design',
  title: 'Aplicar tokens de design',
  description: 'Aplica cores/tipografia a um token set com snapshot para undo.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    token_set_id: z.string().min(1).max(120),
    colors: z.record(z.string(), z.string()).optional(),
    typography: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
  tags: ['design', 'tokens'],
  handler: (input, ctx) => {
    const set = controlPlaneState.designTokens.find((item) => item.id === input.token_set_id);
    if (!set) throw new Error('Token set não encontrado.');
    const snapshot = deepClone(set);
    if (input.colors) set.colors = { ...set.colors, ...input.colors };
    if (input.typography) set.typography = { ...set.typography, ...input.typography };
    set.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Restaurar tokens de ${set.name}`,
      run: () => {
        const index = controlPlaneState.designTokens.findIndex((item) => item.id === snapshot.id);
        if (index >= 0) controlPlaneState.designTokens[index] = snapshot;
      },
    });
    return { token_set_id: set.id, colors: set.colors, typography: set.typography };
  },
});

defineCapability({
  id: 'studio.design.check_contrast',
  namespace: 'studio.design',
  title: 'Verificar contraste WCAG',
  description: 'Calcula o contraste entre duas cores e informa conformidade AA/AAA.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ foreground: z.string().min(3).max(20), background: z.string().min(3).max(20) }),
  tags: ['design', 'a11y'],
  handler: (input) => {
    const ratio = contrastRatio(input.foreground, input.background);
    return {
      ratio,
      aa_normal: ratio >= 4.5,
      aa_large: ratio >= 3,
      aaa_normal: ratio >= 7,
      foreground: input.foreground,
      background: input.background,
    };
  },
});

defineCapability({
  id: 'studio.design.create_variant',
  namespace: 'studio.design',
  title: 'Criar variante de tokens',
  description: 'Cria uma variante de token set com overrides.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    base_id: z.string().min(1).max(120),
    name: z.string().min(1).max(120),
    overrides: z.record(z.string(), z.string()).optional(),
  }),
  tags: ['design', 'tokens'],
  handler: (input, ctx) => {
    const base = controlPlaneState.designTokens.find((item) => item.id === input.base_id);
    if (!base) throw new Error('Token set base não encontrado.');
    const variant = {
      ...deepClone(base),
      id: makeId('tokens'),
      name: input.name,
      colors: { ...base.colors, ...(input.overrides || {}) },
      updated_at: nowIso(),
    };
    controlPlaneState.designTokens.push(variant);
    ctx.registerUndo?.({
      label: `Remover variante ${variant.name}`,
      run: () => {
        controlPlaneState.designTokens = controlPlaneState.designTokens.filter((item) => item.id !== variant.id);
      },
    });
    return { token_set_id: variant.id, name: variant.name, colors: variant.colors };
  },
});

defineCapability({
  id: 'studio.design.export_spec',
  namespace: 'studio.design',
  title: 'Exportar spec de design',
  description: 'Gera um artefato markdown com o token set atual.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ token_set_id: z.string().min(1).max(120) }),
  tags: ['design', 'export'],
  handler: (input, ctx) => {
    const set = controlPlaneState.designTokens.find((item) => item.id === input.token_set_id);
    if (!set) throw new Error('Token set não encontrado.');
    const markdown = [`# ${set.name}`, '', '## Cores', ...Object.entries(set.colors).map(([key, value]) => `- ${key}: ${value}`), '', '## Tipografia', ...Object.entries(set.typography).map(([key, value]) => `- ${key}: ${value}`)].join('\n');
    const artifact = pushArtifact({
      id: makeId('art'),
      kind: 'spec',
      title: `Spec ${set.name}`,
      mime_type: 'text/markdown',
      size_bytes: Buffer.byteLength(markdown, 'utf8'),
      url: `data:text/markdown;base64,${Buffer.from(markdown, 'utf8').toString('base64')}`,
      created_at: nowIso(),
    });
    ctx.registerUndo?.({
      label: `Remover spec ${set.name}`,
      run: () => {
        controlPlaneState.artifacts = controlPlaneState.artifacts.filter((item) => item.id !== artifact.id);
      },
    });
    return { artifact_id: artifact.id, title: artifact.title };
  },
});
