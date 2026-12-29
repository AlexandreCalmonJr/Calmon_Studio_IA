/**
 * Capacidades de App Builder.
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
// App Builder
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.app_builder.list',
  namespace: 'studio.app_builder',
  title: 'Listar apps gerados',
  description: 'Lista blueprints de apps já gerados.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['app_builder'],
  handler: () => ({
    items: Array.from(serverState.appProjectStore.values()).map((entry) => ({
      id: entry.blueprint.id,
      name: entry.blueprint.name,
      platform: entry.blueprint.platform,
      slug: entry.blueprint.slug,
      createdAt: entry.blueprint.createdAt,
      zip_size_bytes: entry.zipBuffer.length,
    })),
    builds: controlPlaneState.appBuilds.slice(0, 20),
  }),
});

defineCapability({
  id: 'studio.app_builder.create_blueprint',
  namespace: 'studio.app_builder',
  title: 'Criar blueprint de app',
  description: 'Gera blueprint + arquivos de um app e devolve preview.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    prompt: z.string().max(4_000).optional(),
    name: z.string().max(120).optional(),
    preset_id: z.string().max(120).optional(),
    platform: z.enum(['android', 'windows', 'both']).optional(),
    accent_color: z.string().max(20).optional(),
  }),
  tags: ['app_builder'],
  latencyBudgetMs: 3_000,
  handler: async (input, ctx) => {
    const { blueprint, files } = await generateAppBlueprint({
      prompt: input.prompt,
      name: input.name,
      presetId: input.preset_id as any,
      platform: (input.platform || 'both') as any,
      accentColor: input.accent_color,
      useAi: false,
    });
    const zipBuffer = await packageProjectToZipBuffer(blueprint.slug, files);
    serverState.appProjectStore.set(blueprint.id, { blueprint, files, zipBuffer });
    ctx.registerUndo?.({
      label: `Excluir app ${blueprint.name}`,
      run: () => {
        serverState.appProjectStore.delete(blueprint.id);
      },
    });
    return {
      app_id: blueprint.id,
      name: blueprint.name,
      platform: blueprint.platform,
      preview_html: files.find((file) => file.path === 'www/index.html')?.content || '',
      file_count: files.length,
      zip_size_bytes: zipBuffer.length,
    };
  },
});

defineCapability({
  id: 'studio.app_builder.add_screen',
  namespace: 'studio.app_builder',
  title: 'Adicionar tela ao app',
  description: 'Adiciona uma tela HTML ao projeto e devolve a prévia.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    app_id: z.string().min(1).max(120),
    title: z.string().min(1).max(120),
    body_html: z.string().max(40_000).optional(),
  }),
  tags: ['app_builder'],
  handler: (input, ctx) => {
    const entry = serverState.appProjectStore.get(input.app_id);
    if (!entry) throw new Error('App não encontrado.');
    const filePath = `www/${String(input.title).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.html`;
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${input.title}</title></head><body><main><h1>${input.title}</h1>${input.body_html || '<p>Tela criada pelo assistente.</p>'}</main></body></html>`;
    const file = { path: filePath, language: 'html' as const, content: html };
    const snapshot = [...entry.files];
    entry.files.push(file);
    ctx.registerUndo?.({
      label: `Remover tela ${input.title}`,
      run: () => {
        entry.files = snapshot;
      },
    });
    return { app_id: entry.blueprint.id, file_path: filePath, screen_title: input.title };
  },
});

defineCapability({
  id: 'studio.app_builder.build_apk',
  namespace: 'studio.app_builder',
  title: 'Gerar pacote do app',
  description: 'Empacota o app em .zip pronto para build Android/Windows.',
  risk: 'external',
  undoable: true,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({ app_id: z.string().min(1).max(120), target: z.enum(['android', 'windows', 'both']).optional() }),
  tags: ['app_builder', 'build'],
  handler: async (input, ctx) => {
    const entry = serverState.appProjectStore.get(input.app_id);
    if (!entry) throw new Error('App não encontrado.');
    const zipBuffer = await packageProjectToZipBuffer(entry.blueprint.slug, entry.files);
    entry.zipBuffer = zipBuffer;
    const record = {
      id: makeId('build'),
      app_id: entry.blueprint.id,
      target: (input.target || 'both') as 'android' | 'windows' | 'both',
      status: 'done' as const,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    controlPlaneState.appBuilds.unshift(record);
    if (controlPlaneState.appBuilds.length > 100) controlPlaneState.appBuilds.length = 100;
    ctx.registerUndo?.({
      label: `Remover build ${record.id}`,
      run: () => {
        controlPlaneState.appBuilds = controlPlaneState.appBuilds.filter((item) => item.id !== record.id);
      },
    });
    return { build_id: record.id, app_id: record.app_id, target: record.target, zip_size_bytes: zipBuffer.length };
  },
});

defineCapability({
  id: 'studio.app_builder.preview',
  namespace: 'studio.app_builder',
  title: 'Prévia do app',
  description: 'Retorna o HTML de prévia de um app gerado.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ app_id: z.string().min(1).max(120) }),
  tags: ['app_builder'],
  handler: (input) => {
    const entry = serverState.appProjectStore.get(input.app_id);
    if (!entry) throw new Error('App não encontrado.');
    return {
      app_id: entry.blueprint.id,
      preview_html: entry.files.find((file) => file.path === 'www/index.html')?.content || '',
    };
  },
});
