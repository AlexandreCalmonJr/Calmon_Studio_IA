/**
 * Contrato de tarefas do backend (`/tasks`) e utilitários de apresentação.
 *
 * `GET /tasks` normaliza cada registro com `id`, `prompt`, `intent` e
 * `is_completed`, preservando os demais campos originais da tarefa.
 */
import { apiJson } from './api';

export interface TaskRecord {
  id: string;
  task_id?: string;
  prompt: string;
  intent?: string;
  is_completed: boolean;
  status?: string;
  session_id?: string;
  project_id?: string | null;
  agent_role?: string;
  selected_agents?: string[];
  final_summary?: string;
  execution_mode?: string;
  requested_model?: string;
  model_used?: string;
  fallback_occurred?: boolean;
  routing_note?: string;
  latency_ms?: number;
  created_at?: string;
  error?: string | null;
}

/** Resposta de `DELETE /tasks/:id`. */
export interface DeleteTaskResult {
  deleted: boolean;
}

/** Resposta resumida de `POST /agents/:role/task`. */
export interface DelegateTaskResult {
  task_id?: string;
  status?: string;
  degraded?: boolean;
  detail?: string;
  hint?: string;
  final_summary?: string;
  model_used?: string;
}

export type TaskStatusFilter = 'all' | 'pending' | 'completed';

export interface TaskFilters {
  search: string;
  status: TaskStatusFilter;
  /** `ALL` ou a chave exata de `intent`. */
  intent: string;
}

export const fetchTasks = (): Promise<TaskRecord[]> => apiJson<TaskRecord[]>('/tasks');

export const deleteTask = (taskId: string): Promise<DeleteTaskResult> =>
  apiJson<DeleteTaskResult>(`/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });

/** Delega um objetivo ao especialista; o backend registra a execução em `/tasks`. */
export const delegateTask = (agentRole: string, prompt: string): Promise<DelegateTaskResult> =>
  apiJson<DelegateTaskResult>(`/agents/${encodeURIComponent(agentRole)}/task`, {
    method: 'POST',
    body: JSON.stringify({ prompt, mode: 'ask' }),
  });

const filled = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** `code_generation` → `Code generation` (rótulo legível de intenção/agente). */
export function humanizeIntent(intent?: string): string {
  if (!intent) return 'Geral';
  const spaced = intent.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : 'Geral';
}

/** Intenções distintas presentes nas tarefas, ordenadas. */
export function uniqueIntents(tasks: TaskRecord[]): string[] {
  const seen = new Set<string>();
  for (const task of tasks) {
    const intent = task.intent;
    if (filled(intent)) seen.add(intent);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

/** Busca por prompt/IDs/intenção combinada aos filtros de status e intenção. */
export function filterTasks(tasks: TaskRecord[], filters: TaskFilters): TaskRecord[] {
  const query = filters.search.trim().toLowerCase();
  return tasks.filter((task) => {
    if (filters.status === 'pending' && task.is_completed) return false;
    if (filters.status === 'completed' && !task.is_completed) return false;
    if (filters.intent !== 'ALL' && task.intent !== filters.intent) return false;
    if (!query) return true;
    return [task.prompt, task.id, task.task_id, task.session_id, task.project_id, task.intent].some(
      (value) => typeof value === 'string' && value.toLowerCase().includes(query)
    );
  });
}

/** Chips da linha: intenção, projeto, especialista e modo de execução. */
export function taskTags(task: TaskRecord): string[] {
  const agent = task.agent_role || task.selected_agents?.[0];
  return [
    filled(task.intent) ? humanizeIntent(task.intent) : '',
    filled(task.project_id) ? humanizeIntent(task.project_id) : '',
    filled(agent) ? humanizeIntent(agent) : '',
    filled(task.execution_mode) ? task.execution_mode : '',
  ]
    .filter(Boolean)
    .slice(0, 4);
}

/** Iniciais do especialista responsável (ex.: `software_architect` → `SA`). */
export function taskInitials(task: TaskRecord): string {
  const raw = task.agent_role || task.selected_agents?.[0] || '';
  const parts = String(raw).split(/[_\-\s]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return 'IA';
}

/** Data curta em pt-BR (`18 Dez, 14:32`); devolve o valor cru se inválido. */
export function formatTaskDate(value?: string): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const day = String(date.getDate()).padStart(2, '0');
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return `${day} ${months[date.getMonth()]}, ${time}`;
}
