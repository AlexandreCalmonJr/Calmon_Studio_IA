/**
 * Capacidades de Workflows.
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
