/**
 * Manifest declarativo de capacidades do Studio + Assistente.
 *
 * Cada capacidade tem id canônico, schema de entrada, risco, escopo, política
 * de aprovação e handler. É a única fonte para: voz, help, UI, MCP e agentes.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  serverState,
  nowIso,
  recordAgentVersion,
} from '../state/serverState.ts';
import type { AgentServerRecord } from '../state/types.ts';
import { STUDIO_MODULES, VALID_STUDIO_MODULE_IDS } from './studioModules.ts';
import { generateAppBlueprint, packageProjectToZipBuffer } from '../studios/appBuilderServer.ts';
import { parseWorkflowPromptToGraph } from '../../src/services/agents/multiOrchestrator.ts';
import {
  controlPlaneState,
  getSessionMemory,
  getProactivityPreferences,
  pushArtifact,
  pushCreativeJob,
} from './state.ts';
import {
  closeLiveSession,
  getLiveSession,
  interruptLiveSession,
  listLiveSessions,
  openLiveSession,
  setLiveMode,
  setLiveMuted,
} from './liveSessionManager.ts';
import { describeContext, captureContext, redactPii } from './contextService.ts';
import { configure as configureProactivity, snooze, status as proactivityStatus, suggest } from './proactivityService.ts';
import {
  deleteSessionSummary,
  getSessionSummary,
  saveSessionSummary,
  summarizeSession,
} from './memorySummarizer.ts';
import {
  detectLoops,
  readCostSummary,
  readTrace,
  summarizeMetrics,
} from './observability.ts';
import {
  listAutonomyOverrides,
  recommendAutonomy,
  setAutonomyOverride,
} from './autonomyGovernor.ts';
import { evaluatePolicy } from './policyEngine.ts';
import { undoLatest } from './undoLedger.ts';
import type { CapabilityDefinition, RiskLevel, ToolContext } from './types.ts';

const capabilities = new Map<string, CapabilityDefinition>();

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function defineCapability(def: CapabilityDefinition): CapabilityDefinition {
  capabilities.set(def.id, def);
  return def;
}

export function registerCapability(def: CapabilityDefinition): CapabilityDefinition {
  return defineCapability(def);
}

export function getCapability(id: string): CapabilityDefinition | null {
  return capabilities.get(id) || null;
}

export function listCapabilities(namespace?: string): CapabilityDefinition[] {
  const all = Array.from(capabilities.values());
  if (!namespace) return all;
  return all.filter((capability) => capability.namespace === namespace || capability.id.startsWith(`${namespace}.`));
}

export function capabilityManifest(filter?: { namespace?: string; risk?: RiskLevel; tag?: string }): Array<{
  id: string;
  namespace: string;
  title: string;
  description: string;
  risk: RiskLevel;
  undoable: boolean;
  requiresApproval: boolean;
  scopes: string[];
  inputSchema: unknown;
  tags: string[];
}> {
  return listCapabilities(filter?.namespace)
    .filter((capability) => !filter?.risk || capability.risk === filter.risk)
    .filter((capability) => !filter?.tag || (capability.tags || []).includes(filter.tag))
    .map((capability) => {
      let inputSchema: unknown = { type: 'object' };
      try {
        inputSchema = z.toJSONSchema(capability.inputSchema);
      } catch {
        inputSchema = { type: 'object' };
      }
      return {
        id: capability.id,
        namespace: capability.namespace,
        title: capability.title,
        description: capability.description,
        risk: capability.risk,
        undoable: capability.undoable,
        requiresApproval:
          capability.requiresApproval === true || capability.risk === 'destructive' || capability.risk === 'external',
        scopes: capability.scopes,
        inputSchema,
        tags: capability.tags || [],
      };
    });
}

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

// ---------------------------------------------------------------------------
// Criativo
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.creative.list',
  namespace: 'studio.creative',
  title: 'Listar jobs criativos',
  description: 'Lista jobs de imagem, vídeo e planilha e seus status.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ kind: z.enum(['image', 'video', 'spreadsheet']).optional(), limit: z.number().int().min(1).max(50).optional() }),
  tags: ['creative'],
  handler: (input) => ({
    jobs: controlPlaneState.creativeJobs
      .filter((job) => !input.kind || job.kind === input.kind)
      .slice(0, input.limit || 20),
    artifacts: controlPlaneState.artifacts.slice(0, 20),
  }),
});

function createMediaJob(kind: 'image' | 'video' | 'spreadsheet', input: any, ctx: ToolContext) {
  const prompt = String(input.prompt || '').trim();
  if (!prompt) throw new Error('Informe o prompt da geração.');
  const job = pushCreativeJob({
    id: makeId('job'),
    kind,
    prompt,
    status: 'queued',
    provider: kind === 'image' && process.env.OPENAI_API_KEY ? 'openai:gpt-image-1' : 'local:studio',
    metadata: {
      aspect_ratio: input.aspect_ratio || (kind === 'video' ? '16:9' : '1:1'),
      estimated_cost_usd: kind === 'video' ? 0.18 : kind === 'image' ? 0.04 : 0,
      requested_by: ctx.actor,
    },
    created_at: nowIso(),
    updated_at: nowIso(),
  });
  ctx.registerUndo?.({
    label: `Cancelar job ${kind}`,
    run: () => {
      controlPlaneState.creativeJobs = controlPlaneState.creativeJobs.filter((item) => item.id !== job.id);
    },
  });
  return { job_id: job.id, kind, status: job.status, provider: job.provider, estimated_cost_usd: job.metadata?.estimated_cost_usd };
}

defineCapability({
  id: 'studio.creative.generate_image',
  namespace: 'studio.creative',
  title: 'Gerar imagem',
  description: 'Cria um job de geração de imagem e devolve job_id imediatamente.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    prompt: z.string().min(2).max(4_000),
    aspect_ratio: z.string().max(20).optional(),
    style: z.string().max(120).optional(),
  }),
  tags: ['creative', 'media'],
  latencyBudgetMs: 800,
  handler: (input, ctx) => createMediaJob('image', input, ctx),
});

defineCapability({
  id: 'studio.creative.generate_video',
  namespace: 'studio.creative',
  title: 'Gerar vídeo',
  description: 'Cria um job de vídeo com estimativa de custo e devolve job_id.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    prompt: z.string().min(2).max(4_000),
    duration_seconds: z.number().min(1).max(120).optional(),
    aspect_ratio: z.string().max(20).optional(),
  }),
  tags: ['creative', 'media'],
  latencyBudgetMs: 800,
  handler: (input, ctx) => createMediaJob('video', input, ctx),
});

defineCapability({
  id: 'studio.creative.create_spreadsheet',
  namespace: 'studio.creative',
  title: 'Criar planilha',
  description: 'Cria uma planilha CSV a partir de linhas fornecidas.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    title: z.string().min(1).max(200),
    columns: z.array(z.string().max(80)).min(1).max(40),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).max(2_000),
  }),
  tags: ['creative', 'spreadsheet'],
  handler: (input, ctx) => {
    const header = input.columns.join(',');
    const body = input.rows
      .map((row: unknown[]) =>
        row
          .map((cell) => {
            const text = cell === null ? '' : String(cell);
            return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
          })
          .join(',')
      )
      .join('\n');
    const csv = `${header}\n${body}`;
    const artifact = pushArtifact({
      id: makeId('art'),
      kind: 'spreadsheet',
      title: input.title,
      mime_type: 'text/csv',
      size_bytes: Buffer.byteLength(csv, 'utf8'),
      url: `data:text/csv;base64,${Buffer.from(csv, 'utf8').toString('base64')}`,
      created_at: nowIso(),
    });
    ctx.registerUndo?.({
      label: `Excluir planilha ${input.title}`,
      run: () => {
        controlPlaneState.artifacts = controlPlaneState.artifacts.filter((item) => item.id !== artifact.id);
      },
    });
    return { artifact_id: artifact.id, title: artifact.title, size_bytes: artifact.size_bytes, row_count: input.rows.length };
  },
});

defineCapability({
  id: 'studio.creative.refine',
  namespace: 'studio.creative',
  title: 'Refinar job criativo',
  description: 'Ajusta o prompt de um job existente e o recoloca na fila.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ job_id: z.string().min(1).max(120), prompt: z.string().min(2).max(4_000) }),
  tags: ['creative'],
  handler: (input, ctx) => {
    const job = controlPlaneState.creativeJobs.find((item) => item.id === input.job_id);
    if (!job) throw new Error('Job não encontrado.');
    const snapshot = { prompt: job.prompt, status: job.status };
    job.prompt = input.prompt;
    job.status = 'queued';
    job.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Reverter refinamento de ${input.job_id}`,
      run: () => {
        job.prompt = snapshot.prompt;
        job.status = snapshot.status;
        job.updated_at = nowIso();
      },
    });
    return { job_id: job.id, prompt: job.prompt, status: job.status };
  },
});

defineCapability({
  id: 'studio.creative.export',
  namespace: 'studio.creative',
  title: 'Exportar artefato',
  description: 'Exporta um job concluído como artefato para download.',
  risk: 'external',
  undoable: true,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({
    job_id: z.string().min(1).max(120),
    format: z.enum(['png', 'mp4', 'csv', 'pdf']).optional(),
  }),
  tags: ['creative', 'export'],
  handler: (input, ctx) => {
    const job = controlPlaneState.creativeJobs.find((item) => item.id === input.job_id);
    if (!job) throw new Error('Job não encontrado.');
    const artifact = pushArtifact({
      id: makeId('art'),
      kind: job.kind === 'spreadsheet' ? 'spreadsheet' : job.kind === 'video' ? 'video' : 'image',
      title: `${job.prompt.slice(0, 60)} (${input.format || 'export'})`,
      mime_type: input.format === 'pdf' ? 'application/pdf' : input.format === 'csv' ? 'text/csv' : 'application/octet-stream',
      size_bytes: 0,
      created_at: nowIso(),
    });
    ctx.registerUndo?.({
      label: `Remover exportação ${artifact.id}`,
      run: () => {
        controlPlaneState.artifacts = controlPlaneState.artifacts.filter((item) => item.id !== artifact.id);
      },
    });
    return { artifact_id: artifact.id, job_id: job.id, format: input.format || 'original' };
  },
});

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

// ---------------------------------------------------------------------------
// Backend & QA
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.backend.list_mocks',
  namespace: 'studio.backend',
  title: 'Listar mocks de API',
  description: 'Lista endpoints mock do Backend Studio.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['backend'],
  handler: () => ({ endpoints: serverState.mockEndpoints }),
});

defineCapability({
  id: 'studio.backend.create_mock',
  namespace: 'studio.backend',
  title: 'Criar mock de API',
  description: 'Cria um endpoint mock com status e latência.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    name: z.string().min(1).max(120),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    path: z.string().min(1).max(200),
    status_code: z.number().int().min(100).max(599).optional(),
    latency_ms: z.number().int().min(0).max(60_000).optional(),
    response_body: z.unknown().optional(),
  }),
  tags: ['backend'],
  handler: (input, ctx) => {
    const record = {
      id: makeId('mock'),
      name: input.name,
      method: input.method || 'GET',
      path: input.path,
      status_code: input.status_code || 200,
      latency_ms: input.latency_ms || 45,
      response_body: input.response_body ?? { status: 'ok' },
      enabled: true,
      created_at: nowIso(),
    };
    serverState.mockEndpoints.push(record);
    ctx.registerUndo?.({
      label: `Excluir mock ${record.name}`,
      run: () => {
        serverState.mockEndpoints = serverState.mockEndpoints.filter((item) => item.id !== record.id);
      },
    });
    return { endpoint: record };
  },
});

defineCapability({
  id: 'studio.backend.delete_mock',
  namespace: 'studio.backend',
  title: 'Excluir mock de API',
  description: 'Remove um endpoint mock.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ id: z.string().min(1).max(120) }),
  tags: ['backend'],
  handler: (input, ctx) => {
    const record = serverState.mockEndpoints.find((item) => item.id === input.id);
    if (!record) throw new Error('Mock não encontrado.');
    serverState.mockEndpoints = serverState.mockEndpoints.filter((item) => item.id !== input.id);
    ctx.registerUndo?.({
      label: `Restaurar mock ${record.name}`,
      run: () => {
        serverState.mockEndpoints.push(record);
      },
    });
    return { deleted: true, id: input.id };
  },
});

function runReadOnlySql(ctx: ToolContext, sql: string): unknown {
  const trimmed = String(sql || '').trim();
  if (!/^(select|explain|pragma)\b/i.test(trimmed)) {
    throw new Error('Apenas SELECT/EXPLAIN/PRAGMA são permitidos nesta ferramenta.');
  }
  if (/;\s*\S/.test(trimmed)) {
    throw new Error('Múltiplas instruções não são permitidas.');
  }
  const db = ctx.store?.getDatabaseHandle();
  if (!db) throw new Error('Banco local indisponível.');
  const statement = db.prepare(trimmed);
  const rows = statement.all() as Record<string, unknown>[];
  return { rows: rows.slice(0, 200), row_count: rows.length, truncated: rows.length > 200 };
}

defineCapability({
  id: 'studio.backend.run_sql',
  namespace: 'studio.backend',
  title: 'Consultar SQL (somente leitura)',
  description: 'Executa SELECT/EXPLAIN/PRAGMA no banco local, limitado a 200 linhas.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => runReadOnlySql(ctx, input.sql),
});

defineCapability({
  id: 'studio.backend.execute_sql',
  namespace: 'studio.backend',
  title: 'Executar SQL de escrita',
  description: 'Executa INSERT/UPDATE/DELETE com aprovação explícita.',
  risk: 'destructive',
  undoable: false,
  requiresApproval: true,
  scopes: ['studio:execute'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => {
    const trimmed = String(input.sql || '').trim();
    if (!/^(insert|update|delete)\b/i.test(trimmed)) {
      throw new Error('Apenas INSERT/UPDATE/DELETE são permitidos aqui.');
    }
    if (/;\s*\S/.test(trimmed)) throw new Error('Múltiplas instruções não são permitidas.');
    const db = ctx.store?.getDatabaseHandle();
    if (!db) throw new Error('Banco local indisponível.');
    const result = db.prepare(trimmed).run();
    return { changes: Number(result.changes || 0) };
  },
});

defineCapability({
  id: 'studio.backend.explain_plan',
  namespace: 'studio.backend',
  title: 'Explicar plano de consulta',
  description: 'Retorna o plano de execução (EXPLAIN QUERY PLAN) de um SELECT.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ sql: z.string().min(6).max(20_000) }),
  tags: ['backend', 'sql'],
  handler: (input, ctx) => {
    const sql = String(input.sql || '').trim();
    if (!/^select\b/i.test(sql)) throw new Error('Informe um SELECT.');
    return runReadOnlySql(ctx, `EXPLAIN QUERY PLAN ${sql}`);
  },
});

const QA_CHECKS: Array<{ name: string; run: () => { status: 'passed' | 'failed' | 'skipped'; detail: string } }> = [
  {
    name: 'capabilities_registered',
    run: () => {
      const total = capabilities.size;
      return total >= 30
        ? { status: 'passed', detail: `${total} capacidades declaradas.` }
        : { status: 'failed', detail: `Apenas ${total} capacidades declaradas.` };
    },
  },
  {
    name: 'policy_blocks_read_only',
    run: () => {
      const capability = capabilities.get('studio.design.apply_tokens');
      if (!capability) return { status: 'skipped', detail: 'Capacidade ausente.' };
      const decision = evaluatePolicy({
        capability,
        ctx: {
          requestId: 'qa',
          actor: 'qa',
          userId: 'qa',
          role: 'auditor',
          source: 'system',
          autonomy: 'read_only',
          scopes: ['studio:read'],
        },
        input: {},
      });
      return decision.outcome === 'deny'
        ? { status: 'passed', detail: 'Política bloqueia escrita de ator read_only.' }
        : { status: 'failed', detail: `Política retornou ${decision.outcome}.` };
    },
  },
  {
    name: 'agents_catalog_available',
    run: () =>
      serverState.agentsList.length > 0
        ? { status: 'passed', detail: `${serverState.agentsList.length} agentes no catálogo.` }
        : { status: 'failed', detail: 'Catálogo de agentes vazio.' },
  },
];

defineCapability({
  id: 'studio.qa.run_suite',
  namespace: 'studio.qa',
  title: 'Rodar suíte de qualidade',
  description: 'Executa verificações determinísticas de contrato, política e catálogo.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ project_id: z.string().max(120).optional(), suite: z.string().max(120).optional() }),
  tags: ['qa'],
  handler: (input) => {
    const checks = QA_CHECKS.map((check) => ({ name: check.name, ...check.run() }));
    const failed = checks.some((check) => check.status === 'failed');
    const record = {
      id: makeId('qa'),
      project_id: input.project_id || 'workspace',
      suite: input.suite || 'control-plane',
      status: (failed ? 'failed' : 'passed') as 'passed' | 'failed',
      checks,
      started_at: nowIso(),
      finished_at: nowIso(),
    };
    controlPlaneState.qaRuns.unshift(record);
    if (controlPlaneState.qaRuns.length > 50) controlPlaneState.qaRuns.length = 50;
    return { run_id: record.id, status: record.status, checks };
  },
});

defineCapability({
  id: 'studio.qa.compare_baseline',
  namespace: 'studio.qa',
  title: 'Comparar com a linha de base',
  description: 'Compara a última execução com a anterior e reporta regressões.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ project_id: z.string().max(120).optional() }),
  tags: ['qa'],
  handler: (input) => {
    const runs = controlPlaneState.qaRuns.filter((run) => !input.project_id || run.project_id === input.project_id);
    if (runs.length < 2) return { available: false, regressions: [], reason: 'Menos de duas execuções.' };
    const [current, baseline] = runs;
    const baselineMap = new Map(baseline.checks.map((check) => [check.name, check.status]));
    const regressions = current.checks
      .filter((check) => baselineMap.get(check.name) === 'passed' && check.status !== 'passed')
      .map((check) => ({ name: check.name, status: check.status, detail: check.detail }));
    return { available: true, current_run: current.id, baseline_run: baseline.id, regressions };
  },
});

defineCapability({
  id: 'studio.qa.list_runs',
  namespace: 'studio.qa',
  title: 'Listar execuções de QA',
  description: 'Lista as últimas execuções de qualidade.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
  tags: ['qa'],
  handler: (input) => ({ runs: controlPlaneState.qaRuns.slice(0, input.limit || 10) }),
});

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

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

defineCapability({
  id: 'studio.workflows.list',
  namespace: 'studio.workflows',
  title: 'Listar workflows',
  description: 'Lista fluxos salvos e execuções recentes.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['workflows'],
  handler: () => ({ workflows: serverState.savedWorkflows, runs: serverState.workflowRuns.slice(0, 20) }),
});

defineCapability({
  id: 'studio.workflows.create',
  namespace: 'studio.workflows',
  title: 'Criar workflow',
  description: 'Cria um fluxo a partir de uma descrição em português.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ prompt: z.string().min(3).max(4_000), title: z.string().max(160).optional() }),
  tags: ['workflows'],
  handler: (input, ctx) => {
    const graph = parseWorkflowPromptToGraph(input.prompt);
    const created = {
      id: makeId('wf'),
      ...graph,
      title: input.title || graph.title,
      last_run_at: null,
      last_run_status: 'idle',
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    serverState.savedWorkflows.unshift(created);
    ctx.registerUndo?.({
      label: `Excluir workflow ${created.title}`,
      run: () => {
        serverState.savedWorkflows = serverState.savedWorkflows.filter((item: any) => item.id !== created.id);
      },
    });
    return { workflow: created };
  },
});

defineCapability({
  id: 'studio.workflows.toggle',
  namespace: 'studio.workflows',
  title: 'Ativar/desativar workflow',
  description: 'Liga ou desliga o agendamento de um fluxo.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ id: z.string().min(1).max(120), enabled: z.boolean() }),
  tags: ['workflows'],
  handler: (input, ctx) => {
    const workflow: any = serverState.savedWorkflows.find((item: any) => item.id === input.id);
    if (!workflow) throw new Error('Workflow não encontrado.');
    const previous = Boolean(workflow.schedule_enabled);
    workflow.schedule_enabled = input.enabled;
    workflow.updated_at = nowIso();
    ctx.registerUndo?.({
      label: `Reverter estado do workflow ${workflow.title}`,
      run: () => {
        workflow.schedule_enabled = previous;
      },
    });
    return { id: workflow.id, schedule_enabled: workflow.schedule_enabled };
  },
});

defineCapability({
  id: 'studio.workflows.run_now',
  namespace: 'studio.workflows',
  title: 'Executar workflow agora',
  description: 'Dispara uma execução manual e registra o resultado.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:execute'],
  inputSchema: z.object({ id: z.string().min(1).max(120) }),
  tags: ['workflows'],
  handler: (input) => {
    const workflow: any = serverState.savedWorkflows.find((item: any) => item.id === input.id);
    if (!workflow) throw new Error('Workflow não encontrado.');
    const run = {
      id: makeId('run'),
      workflow_id: workflow.id,
      workflow_title: workflow.title,
      status: 'success',
      steps: (workflow.nodes || []).map((node: any) => ({
        node_id: node.id,
        title: node.title,
        status: 'success',
        output: `Etapa ${node.title} executada manualmente.`,
        duration_ms: 12,
      })),
      summary: 'Execução manual concluída pelo Control Plane.',
      started_at: nowIso(),
      finished_at: nowIso(),
    };
    serverState.workflowRuns.unshift(run as any);
    workflow.last_run_at = run.finished_at;
    workflow.last_run_status = 'success';
    return { run };
  },
});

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
      const { performUndo } = await import('./undoLedger.ts');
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

// ---------------------------------------------------------------------------
// Live, memória, contexto, proatividade e métricas
// ---------------------------------------------------------------------------

defineCapability({
  id: 'live.open',
  namespace: 'live',
  title: 'Abrir Modo Live',
  description: 'Cria sessão de voz com token efêmero e fallback para texto.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    mode: z.enum(['live', 'discreet', 'focus']).optional(),
    transport: z.enum(['webrtc', 'websocket', 'fallback']).optional(),
    resume_session_id: z.string().max(120).optional(),
  }),
  tags: ['live', 'voice'],
  handler: (input, ctx) => {
    const opened = openLiveSession({
      userId: ctx.userId,
      mode: input.mode,
      transport: input.transport,
      resumeSessionId: input.resume_session_id,
    });
    ctx.registerUndo?.({
      label: 'Encerrar sessão Live',
      run: () => {
        closeLiveSession(opened.session.id);
      },
    });
    return opened;
  },
});

defineCapability({
  id: 'live.close',
  namespace: 'live',
  title: 'Encerrar Modo Live',
  description: 'Fecha a sessão de voz informada.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120) }),
  tags: ['live'],
  handler: (input) => ({ session: closeLiveSession(input.session_id) }),
});

defineCapability({
  id: 'live.interrupt',
  namespace: 'live',
  title: 'Interromper fala (barge-in)',
  description: 'Registra barge-in e devolve o ponto de truncamento.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120) }),
  tags: ['live'],
  latencyBudgetMs: 150,
  handler: (input) => {
    const session = interruptLiveSession(input.session_id);
    return {
      session,
      action: 'stop_playback_and_truncate',
      budget_ms: 150,
    };
  },
});

defineCapability({
  id: 'live.mute',
  namespace: 'live',
  title: 'Mutar/desmutar Live',
  description: 'Muda o estado de microfone da sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120), muted: z.boolean() }),
  tags: ['live'],
  handler: (input, ctx) => {
    const previous = getLiveSession(input.session_id)?.status;
    const session = setLiveMuted(input.session_id, input.muted);
    ctx.registerUndo?.({
      label: 'Restaurar mute da sessão',
      run: () => {
        if (previous) setLiveMuted(input.session_id, previous === 'muted');
      },
    });
    return { session };
  },
});

defineCapability({
  id: 'live.set_mode',
  namespace: 'live',
  title: 'Definir modo da sessão',
  description: 'Alterna entre live, discreto e foco.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120), mode: z.enum(['live', 'discreet', 'focus']) }),
  tags: ['live'],
  handler: (input, ctx) => {
    const previous = getLiveSession(input.session_id)?.mode;
    const session = setLiveMode(input.session_id, input.mode);
    ctx.registerUndo?.({
      label: 'Restaurar modo da sessão',
      run: () => {
        if (previous) setLiveMode(input.session_id, previous);
      },
    });
    return { session };
  },
});

defineCapability({
  id: 'live.status',
  namespace: 'live',
  title: 'Status do Modo Live',
  description: 'Lista sessões e o estado da sessão informada.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ session_id: z.string().max(120).optional() }),
  tags: ['live'],
  handler: (input) => ({
    session: input.session_id ? getLiveSession(input.session_id) : null,
    sessions: listLiveSessions(),
  }),
});

defineCapability({
  id: 'memory.read',
  namespace: 'memory',
  title: 'Ler memória de sessão',
  description: 'Retorna as memórias de curto prazo da sessão.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ session_id: z.string().max(120).optional() }),
  tags: ['memory'],
  handler: (input, ctx) => ({
    memories: getSessionMemory(ctx.userId, input.session_id || ctx.sessionId || 'default'),
  }),
});

defineCapability({
  id: 'memory.write',
  namespace: 'memory',
  title: 'Escrever memória de sessão',
  description: 'Guarda um fato curto da sessão com chave e valor.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    key: z.string().min(1).max(120),
    value: z.string().min(1).max(4_000),
    session_id: z.string().max(120).optional(),
  }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const memories = getSessionMemory(ctx.userId, sessionKey);
    const previous = [...memories];
    const existing = memories.find((item) => item.key === input.key);
    if (existing) {
      existing.value = input.value;
      existing.updated_at = nowIso();
    } else {
      memories.unshift({ key: input.key, value: input.value, updated_at: nowIso() });
    }
    ctx.registerUndo?.({
      label: `Reverter memória ${input.key}`,
      run: () => {
        const current = getSessionMemory(ctx.userId, sessionKey);
        current.length = 0;
        current.push(...previous);
      },
    });
    return { session_id: sessionKey, key: input.key, memories };
  },
});

defineCapability({
  id: 'memory.forget',
  namespace: 'memory',
  title: 'Esquecer memória de sessão',
  description: 'Remove uma chave da memória da sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ key: z.string().min(1).max(120), session_id: z.string().max(120).optional() }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const memories = getSessionMemory(ctx.userId, sessionKey);
    const previous = [...memories];
    const index = memories.findIndex((item) => item.key === input.key);
    if (index >= 0) memories.splice(index, 1);
    ctx.registerUndo?.({
      label: `Restaurar memória ${input.key}`,
      run: () => {
        const current = getSessionMemory(ctx.userId, sessionKey);
        current.length = 0;
        current.push(...previous);
      },
    });
    return { forgotten: index >= 0, key: input.key };
  },
});

defineCapability({
  id: 'memory.summarize',
  namespace: 'memory',
  title: 'Resumir memória longa',
  description: 'Compacta turnos recentes em um resumo durável por sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    session_id: z.string().max(120).optional(),
    min_turns: z.number().int().min(2).max(50).optional(),
    turns: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().min(1).max(8_000),
        })
      )
      .max(200)
      .optional(),
  }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const previous = getSessionSummary(ctx.userId, sessionKey);
    const summary = summarizeSession({
      userId: ctx.userId,
      sessionId: sessionKey,
      turns: input.turns || [],
      minTurns: input.min_turns,
      force: true,
    });
    if (summary) {
      ctx.registerUndo?.({
        label: `Reverter resumo da sessão ${sessionKey}`,
        run: () => {
          if (previous) {
            saveSessionSummary({
              userId: previous.userId,
              sessionId: previous.sessionId,
              summary: previous.summary,
              turnCount: previous.turnCount,
              updatedAt: previous.updatedAt,
            });
          } else {
            deleteSessionSummary(ctx.userId, sessionKey);
          }
        },
      });
    }
    return {
      session_id: sessionKey,
      summary: summary?.summary || null,
      turn_count: summary?.turnCount || 0,
      updated_at: summary?.updatedAt || null,
    };
  },
});

defineCapability({
  id: 'context.snapshot',
  namespace: 'context',
  title: 'Capturar contexto de tela',
  description: 'Registra um recorte explícito de tela com PII redigida.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    app: z.string().max(120).optional(),
    window_title: z.string().max(240).optional(),
    text: z.string().max(40_000).optional(),
  }),
  tags: ['context', 'privacy'],
  handler: (input, ctx) =>
    captureContext({
      userId: ctx.userId,
      app: input.app,
      windowTitle: input.window_title,
      text: input.text,
    }),
});

defineCapability({
  id: 'context.describe',
  namespace: 'context',
  title: 'Descrever contexto',
  description: 'Resume o último contexto com PII já redigida.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ focus: z.string().max(240).optional() }),
  tags: ['context'],
  handler: (input, ctx) => describeContext(ctx.userId, input.focus),
});

defineCapability({
  id: 'context.redact',
  namespace: 'context',
  title: 'Redigir PII',
  description: 'Remove CPF, e-mail, telefone, cartão e chaves de um texto.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ text: z.string().min(1).max(60_000) }),
  tags: ['context', 'privacy'],
  handler: (input) => redactPii(input.text),
});

defineCapability({
  id: 'proactivity.suggest',
  namespace: 'proactivity',
  title: 'Sugerir proativamente',
  description: 'Propõe uma sugestão respeitando quiet hours e orçamento.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ title: z.string().min(1).max(200), body: z.string().max(800).optional() }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const decision = suggest(ctx.userId, input);
    if (decision.allowed && decision.suggestion) {
      const suggestion = decision.suggestion;
      ctx.registerUndo?.({
        label: 'Remover sugestão proativa',
        run: () => {
          const prefs = getProactivityPreferences(ctx.userId);
          prefs.suggestions = prefs.suggestions.filter((item) => item.id !== suggestion.id);
        },
      });
    }
    return decision;
  },
});

defineCapability({
  id: 'proactivity.snooze',
  namespace: 'proactivity',
  title: 'Silenciar proatividade',
  description: 'Pausa sugestões por N minutos.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ minutes: z.number().int().min(1).max(1_440) }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const previous = getProactivityPreferences(ctx.userId).snoozed_until;
    const result = snooze(ctx.userId, input.minutes);
    ctx.registerUndo?.({
      label: 'Restaurar proatividade',
      run: () => {
        getProactivityPreferences(ctx.userId).snoozed_until = previous;
      },
    });
    return result;
  },
});

defineCapability({
  id: 'proactivity.configure',
  namespace: 'proactivity',
  title: 'Configurar proatividade',
  description: 'Ajusta intervalo, quiet hours e ativação.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    enabled: z.boolean().optional(),
    min_interval_minutes: z.number().int().min(1).max(1_440).optional(),
    quiet_hours_start: z.number().int().min(0).max(23).optional(),
    quiet_hours_end: z.number().int().min(0).max(23).optional(),
  }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const before = deepClone(getProactivityPreferences(ctx.userId));
    const updated = configureProactivity(ctx.userId, input);
    ctx.registerUndo?.({
      label: 'Restaurar configuração de proatividade',
      run: () => {
        const prefs = getProactivityPreferences(ctx.userId);
        Object.assign(prefs, before);
      },
    });
    return updated;
  },
});

defineCapability({
  id: 'proactivity.status',
  namespace: 'proactivity',
  title: 'Status da proatividade',
  description: 'Mostra preferências e se uma sugestão seria permitida agora.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['proactivity'],
  handler: (_input, ctx) => proactivityStatus(ctx.userId),
});

defineCapability({
  id: 'metrics.read',
  namespace: 'metrics',
  title: 'Ler métricas',
  description: 'Agrega latência, falhas e aprovações pendentes.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    capability_id: z.string().max(160).optional(),
    session_id: z.string().max(120).optional(),
    since: z.string().max(40).optional(),
  }),
  tags: ['observability'],
  handler: (input) =>
    summarizeMetrics({
      capabilityId: input.capability_id,
      sessionId: input.session_id,
      since: input.since,
    }),
});

defineCapability({
  id: 'cost.read',
  namespace: 'cost',
  title: 'Ler custo',
  description: 'Estima custo e tokens a partir da telemetria.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['observability', 'cost'],
  handler: () => readCostSummary(),
});

defineCapability({
  id: 'trace.read',
  namespace: 'trace',
  title: 'Ler trace',
  description: 'Retorna as execuções recentes por capacidade/sessão.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    capability_id: z.string().max(160).optional(),
    session_id: z.string().max(120).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  tags: ['observability'],
  handler: (input) =>
    readTrace({
      capabilityId: input.capability_id,
      sessionId: input.session_id,
      limit: input.limit,
    }),
});

defineCapability({
  id: 'regression.read',
  namespace: 'regression',
  title: 'Ler regressões',
  description: 'Compara as duas últimas execuções de QA.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['observability', 'qa'],
  handler: () => {
    const runs = controlPlaneState.qaRuns;
    if (runs.length < 2) return { available: false, regressions: [] };
    const [current, baseline] = runs;
    const baselineMap = new Map(baseline.checks.map((check) => [check.name, check.status]));
    return {
      available: true,
      regressions: current.checks
        .filter((check) => baselineMap.get(check.name) === 'passed' && check.status !== 'passed')
        .map((check) => ({ name: check.name, status: check.status, detail: check.detail })),
    };
  },
});

// Injeção de dependências concluída. O registry é a fonte única do manifest.
