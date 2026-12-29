/**
 * Capacidades de Criativo.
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
  inputSchema: z.object({ kind: z.enum(['image', 'video', 'spreadsheet', 'music']).optional(), limit: z.number().int().min(1).max(50).optional() }),
  tags: ['creative'],
  handler: (input) => ({
    jobs: controlPlaneState.creativeJobs
      .filter((job) => !input.kind || job.kind === input.kind)
      .slice(0, input.limit || 20),
    artifacts: controlPlaneState.artifacts.slice(0, 20),
  }),
});

function createMediaJob(kind: 'image' | 'video' | 'spreadsheet' | 'music', input: any, ctx: ToolContext) {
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
  id: 'studio.creative.generate_music',
  namespace: 'studio.creative',
  title: 'Gerar música',
  description: 'Cria um job de geração de música e devolve job_id imediatamente.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    prompt: z.string().min(2).max(4_000),
    duration_seconds: z.number().min(1).max(300).optional(),
    style: z.string().max(120).optional(),
  }),
  tags: ['creative', 'media', 'music'],
  latencyBudgetMs: 800,
  handler: (input, ctx) => createMediaJob('music', input, ctx),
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
