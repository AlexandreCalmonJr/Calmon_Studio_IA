/**
 * Contratos e carregamento da Visão Geral contra o backend real.
 *
 * Cada fonte é buscada de forma independente em `loadOverview` (allSettled):
 * uma rota indisponível não derruba as demais.
 */
import { apiJson } from './api';

// --- Saúde e recursos do sistema ---

export interface OverviewHealth {
  status: 'healthy' | 'degraded' | 'offline' | string;
  components?: {
    security_core?: string;
    approval_engine?: string;
    model_runtime?: string;
    inference_queue?: { active?: number; waiting?: number };
    kill_switch?: { global_killed?: boolean };
  };
}

export interface OverviewResources {
  cpu_percent?: number;
  ram_used_mb?: number;
  ram_total_mb?: number;
  ram_percent?: number;
  disk_free_gb?: number;
  disk_total_gb?: number;
  disk_percent?: number;
  inference_queue_active?: number;
  inference_queue_waiting?: number;
  is_throttled?: boolean;
  offline_mode_active?: boolean;
}

// --- Aprovações ---

export interface OverviewApproval {
  id: string;
  task_id?: string;
  agent_role?: string;
  operation?: string;
  impact_summary?: string;
  affected_resources?: string[];
  status?: 'pending' | 'approved' | 'rejected' | 'revoked' | string;
  requested_at?: string;
}

// --- Pacotes modulares ---

export interface OverviewPackSummary {
  totalPacks?: number;
  installedCount?: number;
  unlockedModulesCount?: number;
  bundledAgentsCount?: number;
  studyTracksCount?: number;
}

export interface OverviewPacks {
  packs?: Array<{ id: string; name?: string; installed?: boolean; version?: string }>;
  installed_pack_ids?: string[];
  unlocked_tabs?: string[];
  summary?: OverviewPackSummary;
}

// --- Agentes ---

export interface OverviewAgent {
  role: string;
  name?: string;
  proper_name?: string;
  mission?: string;
  category?: string;
  preferred_model?: string;
  is_read_only?: boolean;
}

// --- Tarefas ---

export interface OverviewTask {
  id?: string;
  task_id?: string;
  prompt?: string;
  user_prompt?: string;
  title?: string;
  intent?: string;
  status?: string;
  is_completed?: boolean;
  created_at?: string;
}

// --- Projetos do workspace ---

export interface OverviewProject {
  id: string;
  name: string;
  type?: string;
  path?: string;
  mode?: string;
  description?: string;
  file_count?: number;
  files?: string[];
  created_at?: string;
  updated_at?: string;
}

// --- Memórias do cérebro ---

export interface OverviewMemory {
  id: string;
  title: string;
  layer: 'private' | 'agent' | 'household' | string;
  content?: string;
  pinned?: boolean;
  source_label?: string;
  created_at?: string;
  updated_at?: string;
}

export interface OverviewBrain {
  memories?: Array<{ memory: OverviewMemory; score?: number }>;
  counts?: {
    total?: number;
    private?: number;
    agent?: number;
    household?: number;
    pinned?: number;
  };
  auto_distill_enabled?: boolean;
}

// --- Carregamento agregado ---

export interface OverviewSnapshot {
  health: OverviewHealth;
  resources: OverviewResources;
  approvals: OverviewApproval[];
  packs: OverviewPacks;
  agents: OverviewAgent[];
  tasks: OverviewTask[];
  projects: OverviewProject[];
  brain: OverviewBrain;
}

export type OverviewSource = keyof OverviewSnapshot;

export const OVERVIEW_SOURCE_LABELS: Record<OverviewSource, string> = {
  health: 'saúde do sistema',
  resources: 'recursos do sistema',
  approvals: 'aprovações',
  packs: 'pacotes',
  agents: 'agentes',
  tasks: 'tarefas',
  projects: 'projetos do workspace',
  brain: 'memórias do cérebro',
};

export interface OverviewLoadResult {
  data: Partial<OverviewSnapshot>;
  errors: Partial<Record<OverviewSource, string>>;
}

export const fetchOverviewHealth = (): Promise<OverviewHealth> =>
  apiJson<OverviewHealth>('/system/health');

export const fetchOverviewResources = (): Promise<OverviewResources> =>
  apiJson<OverviewResources>('/system/resources');

/** A rota responde array puro ou página paginada conforme a query. */
export async function fetchOverviewApprovals(): Promise<OverviewApproval[]> {
  const data = await apiJson<OverviewApproval[] | { approvals?: OverviewApproval[] }>(
    '/approvals'
  );
  return Array.isArray(data) ? data : (data.approvals ?? []);
}

export const fetchOverviewPacks = (): Promise<OverviewPacks> =>
  apiJson<OverviewPacks>('/packs');

export const fetchOverviewAgents = (): Promise<OverviewAgent[]> =>
  apiJson<OverviewAgent[]>('/agents');

export const fetchOverviewTasks = (): Promise<OverviewTask[]> =>
  apiJson<OverviewTask[]>('/tasks');

export const fetchOverviewProjects = (): Promise<OverviewProject[]> =>
  apiJson<OverviewProject[]>('/workspace/projects');

export const fetchOverviewBrain = (): Promise<OverviewBrain> =>
  apiJson<OverviewBrain>('/brain/memories');

const errorMessage = (reason: unknown): string =>
  reason instanceof Error ? reason.message : 'Falha ao carregar';

export async function loadOverview(): Promise<OverviewLoadResult> {
  const [health, resources, approvals, packs, agents, tasks, projects, brain] =
    await Promise.allSettled([
      fetchOverviewHealth(),
      fetchOverviewResources(),
      fetchOverviewApprovals(),
      fetchOverviewPacks(),
      fetchOverviewAgents(),
      fetchOverviewTasks(),
      fetchOverviewProjects(),
      fetchOverviewBrain(),
    ] as const);

  const data: Partial<OverviewSnapshot> = {};
  const errors: Partial<Record<OverviewSource, string>> = {};

  if (health.status === 'fulfilled') data.health = health.value;
  else errors.health = errorMessage(health.reason);
  if (resources.status === 'fulfilled') data.resources = resources.value;
  else errors.resources = errorMessage(resources.reason);
  if (approvals.status === 'fulfilled') data.approvals = approvals.value;
  else errors.approvals = errorMessage(approvals.reason);
  if (packs.status === 'fulfilled') data.packs = packs.value;
  else errors.packs = errorMessage(packs.reason);
  if (agents.status === 'fulfilled') data.agents = agents.value;
  else errors.agents = errorMessage(agents.reason);
  if (tasks.status === 'fulfilled') data.tasks = tasks.value;
  else errors.tasks = errorMessage(tasks.reason);
  if (projects.status === 'fulfilled') data.projects = projects.value;
  else errors.projects = errorMessage(projects.reason);
  if (brain.status === 'fulfilled') data.brain = brain.value;
  else errors.brain = errorMessage(brain.reason);

  return { data, errors };
}

// --- Apresentação ---

/** Tempo relativo curto em pt-BR ("há 14m", "há 2h", "há 3d"). */
export function formatRelativeTime(value?: string | null): string {
  if (!value) return 'sem data';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return 'sem data';
  const minutes = Math.round((timestamp - Date.now()) / 60_000);
  const abs = Math.abs(minutes);
  if (abs < 1) return 'agora';
  const prefix = minutes < 0 ? 'há' : 'em';
  if (abs < 60) return `${prefix} ${abs}m`;
  const hours = Math.round(abs / 60);
  if (hours < 24) return `${prefix} ${hours}h`;
  return `${prefix} ${Math.round(hours / 24)}d`;
}

export type OverviewActivityKind = 'approval' | 'task' | 'project' | 'memory';

export interface OverviewActivity {
  id: string;
  kind: OverviewActivityKind;
  text: string;
  time: string;
  timestamp: number;
}

/** Mescla aprovações, tarefas, projetos e memórias numa linha do tempo curta. */
export function buildRecentActivities(input: {
  approvals?: OverviewApproval[];
  tasks?: OverviewTask[];
  projects?: OverviewProject[];
  brain?: OverviewBrain;
  limit?: number;
}): OverviewActivity[] {
  const items: OverviewActivity[] = [];
  const push = (id: string, kind: OverviewActivityKind, text: string, date?: string) => {
    const parsed = date ? Date.parse(date) : NaN;
    items.push({
      id,
      kind,
      text,
      time: formatRelativeTime(date),
      timestamp: Number.isFinite(parsed) ? parsed : 0,
    });
  };

  (input.approvals ?? [])
    .filter((item) => item.status === 'pending')
    .slice(0, 3)
    .forEach((item) =>
      push(
        `approval-${item.id}`,
        'approval',
        `Aprovação pendente: ${item.impact_summary || item.operation || 'revisão humana'}`,
        item.requested_at
      )
    );
  (input.tasks ?? []).slice(0, 3).forEach((task, index) =>
    push(
      `task-${task.id ?? task.task_id ?? index}`,
      'task',
      task.title || task.prompt || task.user_prompt || 'Tarefa registrada',
      task.created_at
    )
  );
  (input.projects ?? []).slice(0, 3).forEach((project) =>
    push(
      `project-${project.id}`,
      'project',
      `Projeto "${project.name}" no workspace`,
      project.updated_at || project.created_at
    )
  );
  (input.brain?.memories ?? []).slice(0, 3).forEach((hit) =>
    push(
      `memory-${hit.memory.id}`,
      'memory',
      `Memória: ${hit.memory.title}`,
      hit.memory.updated_at || hit.memory.created_at
    )
  );

  return items.sort((a, b) => b.timestamp - a.timestamp).slice(0, input.limit ?? 4);
}
