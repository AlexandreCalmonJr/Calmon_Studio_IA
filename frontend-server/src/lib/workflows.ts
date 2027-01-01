/**
 * Contrato dos fluxos do backend (`/workflows`): hub (fluxos salvos, execuções
 * e modelos), geração pelo Flow Architect, CRUD e execução imediata.
 */
import { apiJson } from './api';

export type WorkflowNodeType = 'trigger' | 'agent' | 'condition' | 'action' | 'note';
export type WorkflowNodeStatus = 'idle' | 'running' | 'success' | 'warning' | 'error';
export type WorkflowLastRunStatus = 'idle' | 'running' | 'success' | 'warning' | 'error';

/** Nó como o backend persiste (`parseWorkflowPromptToGraph` + edições do canvas). */
export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  title: string;
  subtitle?: string;
  iconName?: string;
  x?: number;
  y?: number;
  status?: WorkflowNodeStatus;
  agentRole?: string;
  config?: Record<string, unknown>;
}

export interface WorkflowConnection {
  id: string;
  fromNodeId: string;
  toNodeId: string;
}

/** Item de `GET /workflows` (`SavedWorkflowRecord` do backend). */
export interface SavedWorkflow {
  id: string;
  title: string;
  description?: string;
  schedule_cron?: string;
  schedule_label?: string;
  schedule_enabled?: boolean;
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  last_run_at?: string | null;
  last_run_status?: WorkflowLastRunStatus;
  created_at?: string;
  updated_at?: string;
}

export interface WorkflowRunStep {
  node_id: string;
  title: string;
  /** `warning`: a IA falhou ou não havia modelo; o motivo está em `output`. */
  status: 'success' | 'warning' | 'error';
  output: string;
  duration_ms: number;
}

/** Execução registrada pelo runner do backend. */
export interface WorkflowRun {
  id: string;
  workflow_id: string;
  workflow_title: string;
  status: 'running' | 'success' | 'warning' | 'error';
  steps: WorkflowRunStep[];
  summary: string;
  started_at: string;
  finished_at: string;
}

/** Modelo pronto do Flow Architect (`templates` do hub). */
export interface WorkflowTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  schedule_cron: string;
  schedule_label: string;
  prompt_seed: string;
}

export interface WorkflowsHub {
  workflows: SavedWorkflow[];
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
}

/** Campos aceitos por `POST /workflows` e `PUT /workflows/:id`. */
export interface WorkflowInput {
  title?: string;
  description?: string;
  schedule_cron?: string;
  schedule_label?: string;
  schedule_enabled?: boolean;
  nodes?: WorkflowNode[];
  connections?: WorkflowConnection[];
}

export const fetchWorkflowsHub = (): Promise<WorkflowsHub> =>
  apiJson<WorkflowsHub>('/workflows?limit=60');

export const generateWorkflow = (prompt: string): Promise<SavedWorkflow> =>
  apiJson<SavedWorkflow>('/workflows/generate', {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  });

export const createWorkflow = (input: WorkflowInput = {}): Promise<SavedWorkflow> =>
  apiJson<SavedWorkflow>('/workflows', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const saveWorkflow = (id: string, input: WorkflowInput): Promise<SavedWorkflow> =>
  apiJson<SavedWorkflow>(`/workflows/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const deleteWorkflow = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const runWorkflow = (id: string): Promise<WorkflowRun> =>
  apiJson<WorkflowRun>(`/workflows/${encodeURIComponent(id)}/run`, { method: 'POST' });

/** Pede o cancelamento da execução ativa; o runner para após o passo atual. */
export const cancelWorkflow = (
  id: string
): Promise<{ cancelled: boolean; detail?: string }> =>
  apiJson<{ cancelled: boolean; detail?: string }>(
    `/workflows/${encodeURIComponent(id)}/cancel`,
    { method: 'POST' }
  );

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Data curta em pt-BR (`18 Dez, 14:32`); devolve `fallback` quando inválida. */
export function formatWorkflowDate(value?: string | null, fallback = '—'): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  const day = String(date.getDate()).padStart(2, '0');
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return `${day} ${MONTHS[date.getMonth()]}, ${time}`;
}

/** Rótulo relativo curto (`há 2h`, `há 3d`) para a lista lateral. */
export function relativeWorkflowTime(value?: string | null): string {
  if (!value) return 'nunca executado';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const diffMs = Math.max(0, Date.now() - parsed);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes}min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `há ${days}d`;
  return formatWorkflowDate(value);
}

/** Status exibido na lista/pílula: agendamento ativo ou em pausa. */
export function workflowIsActive(workflow: SavedWorkflow): boolean {
  return Boolean(workflow.schedule_enabled);
}

/** Mesma regra de 5 campos do backend (`validateCronSchedule`). */
export function isValidCron(expr: string): boolean {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((part) => /^(\*|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$/.test(part));
}

/** Frequência do agendamento no seletor amigável do editor de fluxos. */
export type ScheduleFrequency = 'daily' | 'weekdays' | 'weekly' | 'custom';

export interface ScheduleSelection {
  mode: ScheduleFrequency;
  /** 0..23 */
  hour: number;
  /** 0..59 */
  minute: number;
  /** 0 = domingo .. 6 = sábado */
  weekday: number;
}

export const SCHEDULE_WEEKDAY_LABELS = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
];

/** Traduz o cron salvo para o seletor amigável; o que não reconhece vira `custom`. */
export function describeSchedule(cron?: string | null): ScheduleSelection {
  const fallback: ScheduleSelection = { mode: 'daily', hour: 8, minute: 0, weekday: 1 };
  const parts = String(cron ?? '').trim().split(/\s+/);
  if (parts.length !== 5) return { ...fallback, mode: 'custom' };
  const [minuteRaw, hourRaw, dayOfMonth, month, dayOfWeek] = parts;
  if (!/^\d+$/.test(minuteRaw) || !/^\d+$/.test(hourRaw) || month !== '*') {
    return { ...fallback, mode: 'custom' };
  }
  const minute = Number(minuteRaw);
  const hour = Number(hourRaw);
  if (minute > 59 || hour > 23) return { ...fallback, mode: 'custom' };
  if (dayOfMonth === '*' && dayOfWeek === '*') {
    return { mode: 'daily', hour, minute, weekday: 1 };
  }
  if (dayOfMonth === '*' && dayOfWeek === '1-5') {
    return { mode: 'weekdays', hour, minute, weekday: 1 };
  }
  if (dayOfMonth === '*' && /^[0-6]$/.test(dayOfWeek)) {
    return { mode: 'weekly', hour, minute, weekday: Number(dayOfWeek) };
  }
  return { ...fallback, mode: 'custom' };
}

/** Monta o cron de 5 campos a partir do seletor amigável. */
export function scheduleCronFor(selection: ScheduleSelection): string {
  const dayOfWeek =
    selection.mode === 'weekdays'
      ? '1-5'
      : selection.mode === 'weekly'
        ? String(selection.weekday)
        : '*';
  return `${selection.minute} ${selection.hour} * * ${dayOfWeek}`;
}

/** Texto em português do horário (o mesmo `schedule_label` gravado no fluxo). */
export function scheduleLabelFor(selection: ScheduleSelection): string {
  const time = `${String(selection.hour).padStart(2, '0')}:${String(selection.minute).padStart(2, '0')}`;
  if (selection.mode === 'daily') return `Todo dia às ${time}`;
  if (selection.mode === 'weekdays') return `Seg a sex às ${time}`;
  if (selection.mode === 'weekly') {
    const name = SCHEDULE_WEEKDAY_LABELS[selection.weekday]?.toLowerCase() ?? 'segunda';
    const prefix = selection.weekday === 0 || selection.weekday === 6 ? 'Todo' : 'Toda';
    return `${prefix} ${name} às ${time}`;
  }
  return time;
}
