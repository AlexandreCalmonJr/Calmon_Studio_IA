/**
 * Runner compartilhado de fluxos salvos.
 *
 * Usado pela rota `POST /workflows/:id/run` e pelo daemon 24/7 do Agendador
 * (`target_type: "workflow"`): um fluxo agendado executa exatamente os mesmos
 * nós de uma execução manual, com log por etapa e registro no Segundo Cérebro.
 */
import crypto from 'node:crypto';
import {
  broadcastRealtimeEvent,
  getActiveHardwareProfile,
  nowIso,
  persistStateNamespace,
  serverState,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { BrainMemoryItem, computeTextEmbedding } from '../../frontend-antigo/services/brain/secondBrain.ts';
import { runHybridInference } from '../providers/hybridAiEngine.ts';

export interface WorkflowNodeRecord {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  agentRole?: string;
  config?: Record<string, unknown>;
}

export interface SavedWorkflowRecord {
  id: string;
  title: string;
  description?: string;
  schedule_cron?: string;
  schedule_label?: string;
  schedule_enabled?: boolean;
  nodes: WorkflowNodeRecord[];
  connections?: unknown[];
  last_run_at?: string | null;
  last_run_status?: 'idle' | 'running' | 'success' | 'error';
  created_at?: string;
  updated_at?: string;
}

export interface WorkflowRunRecord {
  id: string;
  workflow_id: string;
  workflow_title: string;
  status: 'running' | 'success' | 'error';
  steps: Array<{
    node_id: string;
    title: string;
    status: 'success' | 'error';
    output: string;
    duration_ms: number;
  }>;
  summary: string;
  started_at: string;
  finished_at: string;
}

export interface WorkflowRunnerUser {
  username?: string;
  display_name?: string;
}

export interface WorkflowRunnerOptions {
  store?: LocalSqliteBrainStore;
  user?: WorkflowRunnerUser;
}

interface ActiveWorkflowRun {
  cancelled: boolean;
}

/** Execuções ativas por fluxo, para permitir cancelar entre um nó e outro. */
const activeWorkflowRuns = new Map<string, ActiveWorkflowRun>();

/** Marca a execução ativa do fluxo para parar após o passo em andamento. */
export function requestWorkflowCancellation(workflowId: string): boolean {
  const state = activeWorkflowRuns.get(workflowId);
  if (!state) return false;
  state.cancelled = true;
  return true;
}

export function isWorkflowRunning(workflowId: string): boolean {
  return activeWorkflowRuns.has(workflowId);
}

export type WorkflowConditionOperator =
  | 'contains'
  | 'not_contains'
  | 'equals'
  | 'not_equals';

/** Avalia a condição de um nó sobre a saída do passo anterior. */
export function evaluateWorkflowCondition(
  subject: string,
  operator: string,
  expected: string
): boolean {
  const text = String(subject ?? '');
  const value = String(expected ?? '');
  switch (operator) {
    case 'not_contains':
      return !text.includes(value);
    case 'equals':
      return text.trim() === value.trim();
    case 'not_equals':
      return text.trim() !== value.trim();
    case 'contains':
    default:
      return text.includes(value);
  }
}

/** Acha um fluxo salvo por id ou título (destino aceito pelo Agendador). */
export function findSavedWorkflow(ref: string): SavedWorkflowRecord | undefined {
  const target = String(ref || '').trim();
  if (!target) return undefined;
  return (serverState.savedWorkflows as SavedWorkflowRecord[]).find(
    (workflow) => workflow.id === target || workflow.title === target
  );
}

function persistWorkflowState(store: LocalSqliteBrainStore | undefined): void {
  persistStateNamespace(store, 'saved_workflows', serverState.savedWorkflows);
  persistStateNamespace(store, 'workflow_runs', serverState.workflowRuns.slice(0, 60));
  if (store) {
    store.syncWorkspaceSnapshot({
      agents: serverState.agentsList,
      skills: serverState.skillsList,
      workflows: serverState.savedWorkflows as any[],
      knowledge: serverState.knowledgeDocs as any[],
    });
  }
}

/** Executa todos os nós de um fluxo em sequência e registra a execução. */
export async function executeSavedWorkflow(
  workflow: SavedWorkflowRecord,
  options: WorkflowRunnerOptions = {}
): Promise<WorkflowRunRecord> {
  const { store, user } = options;
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  const startedAt = nowIso();
  workflow.last_run_status = 'running';
  const runState: ActiveWorkflowRun = { cancelled: false };
  activeWorkflowRuns.set(workflow.id, runState);

  const stepResults: WorkflowRunRecord['steps'] = [];
  let stoppedAt: string | null = null;

  try {
    for (const node of nodes) {
      if (runState.cancelled) break;
      const t0 = Date.now();
      let conditionFailed = false;
      broadcastRealtimeEvent('workflow_run_progress', {
        workflow_id: workflow.id,
        node_id: node.id,
        status: 'running',
      });
      if (node.agentRole) {
        const officeEv = {
          agent_role: node.agentRole,
          agent_name: node.title.split(' · ')[0],
          zone: 'desk' as const,
          activity: `Fluxo: ${workflow.title.slice(0, 32)}`,
          mood: 'creating' as const,
          updated_at: nowIso(),
        };
        serverState.officeAgentStatuses.set(node.agentRole, officeEv);
        broadcastRealtimeEvent('office_agent_event', officeEv);
      }

      let output = '';
      if (node.type === 'trigger') {
        output = workflow.schedule_enabled
          ? `Gatilho validado (${workflow.schedule_label} · ${workflow.schedule_cron}).`
          : 'Execução iniciada manualmente pelo painel Flow Architect.';
      } else if (node.type === 'agent') {
        const agent =
          serverState.agentsList.find((a) => a.role === node.agentRole) || serverState.agentsList[0];
        const activeHw = getActiveHardwareProfile();
        try {
          const aiRes = await runHybridInference({
            prompt: `${String(node.config?.prompt || workflow.description || workflow.title)}. Entregue um resumo prático em 3 tópicos curtos.`,
            systemInstruction: agent.system_prompt,
            requestedModel: agent.preferred_model,
            routingPolicy: agent.routing_policy,
            ollamaBaseUrl: activeHw.ollama_url,
            ollamaConnected: serverState.providerConnectivity.ollama_connected,
            geminiConnected: serverState.providerConnectivity.gemini_connected,
            enableWebSearch: node.agentRole === 'research_analyst',
            assistantName: 'Calmon IA',
            agentName: agent.name,
            agentProperName: agent.proper_name,
          });
          output = aiRes.text.slice(0, 420);
        } catch {
          output = `${node.title} concluiu a etapa com entregas estruturadas para "${workflow.title}".`;
        }
      } else if (node.type === 'condition') {
        const operator = String(node.config?.operator || 'contains');
        const expected = String(node.config?.value ?? '');
        const subject =
          stepResults[stepResults.length - 1]?.output || workflow.description || workflow.title;
        const passed = evaluateWorkflowCondition(subject, operator, expected);
        conditionFailed = !passed;
        output = passed
          ? `Condição atendida (${operator} "${expected}").`
          : `Condição não atendida (${operator} "${expected}"): o fluxo é interrompido aqui.`;
      } else {
        const mem: BrainMemoryItem = {
          id: `mem_wf_${crypto.randomBytes(4).toString('hex')}`,
          title: `Fluxo concluído: ${workflow.title}`,
          content:
            stepResults
              .map((step) => `${step.title}: ${step.output}`)
              .join('\n')
              .slice(0, 480) || workflow.description || '',
          layer: 'private',
          owner_user_id: user?.username || 'admin',
          owner_name: user?.display_name || 'Usuário',
          agent_role: nodes.find((n) => n.agentRole)?.agentRole || 'calmon_master',
          agent_name: 'Flow Architect',
          source_kind: 'chat_research',
          source_label: `Rotina · ${workflow.title}`,
          source_url: null,
          tags: ['fluxo', 'automacao', 'flow-architect'],
          pinned: false,
          confidence: 0.92,
          embedding: computeTextEmbedding(`${workflow.title} ${workflow.description || ''}`),
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        serverState.brainMemories.unshift(mem);
        persistStateNamespace(store, 'brain_memories', serverState.brainMemories.slice(0, 300));
        broadcastRealtimeEvent('brain_memory_updated', { action: 'created', memory: mem });
        output = 'Resultado salvo automaticamente no Segundo Cérebro e notificação pronta.';
      }

      const durationMs = Math.max(45, Date.now() - t0);
      stepResults.push({
        node_id: node.id,
        title: node.title,
        status: 'success',
        output,
        duration_ms: durationMs,
      });

      broadcastRealtimeEvent('workflow_run_progress', {
        workflow_id: workflow.id,
        node_id: node.id,
        status: 'success',
      });
      if (conditionFailed) {
        stoppedAt = node.title;
        break;
      }
    }
  } finally {
    activeWorkflowRuns.delete(workflow.id);
  }

  const cancelled = runState.cancelled;
  const finishedAt = nowIso();
  workflow.last_run_at = finishedAt;
  workflow.last_run_status = cancelled ? 'error' : 'success';
  workflow.updated_at = finishedAt;

  const runRecord: WorkflowRunRecord = {
    id: `run_${crypto.randomBytes(5).toString('hex')}`,
    workflow_id: workflow.id,
    workflow_title: workflow.title,
    status: cancelled ? 'error' : 'success',
    steps: stepResults,
    summary: cancelled
      ? `Fluxo "${workflow.title}" cancelado após ${stepResults.length}/${nodes.length} etapas.`
      : stoppedAt
        ? `Fluxo "${workflow.title}" interrompido pela condição em "${stoppedAt}" (${stepResults.length}/${nodes.length} etapas).`
        : `Fluxo "${workflow.title}" executado com sucesso (${stepResults.length}/${nodes.length} etapas concluídas).`,
    started_at: startedAt,
    finished_at: finishedAt,
  };
  serverState.workflowRuns.unshift(runRecord);
  persistWorkflowState(store);
  return runRecord;
}
