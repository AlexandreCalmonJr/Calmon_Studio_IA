/**
 * Contrato de projetos do workspace do backend (`/workspace/projects`) e
 * utilitários de apresentação.
 *
 * O backend guarda cada projeto com `id`, `name` e, quando existir,
 * `description`, `path`, `type`, `mode`, `file_count`, `files` e datas.
 */
import { API_BASE, apiJson } from './api';

export interface WorkspaceProject {
  id: string;
  name: string;
  description?: string;
  path?: string;
  type?: string;
  mode?: string;
  file_count?: number;
  files?: string[];
  created_at?: string;
  updated_at?: string;
}

/** Resposta de `DELETE /workspace/projects/:id`. */
export interface DeleteProjectResult {
  deleted: boolean;
  project_id: string;
}

/** Resposta de `POST /workspace/projects/:id/open-folder`. */
export interface OpenFolderResult {
  status?: string;
  project_id?: string;
  path?: string;
  message?: string;
}

export type ProjectTab = 'all' | 'active' | 'archived';

export const PROJECT_TABS: ReadonlyArray<{ id: ProjectTab; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'active', label: 'Ativos' },
  { id: 'archived', label: 'Arquivados' },
];

export interface ProjectFilters {
  search: string;
  tab: ProjectTab;
  /** `ALL` ou o valor exato de `type`. */
  type: string;
}

export const fetchProjects = (): Promise<WorkspaceProject[]> =>
  apiJson<WorkspaceProject[]>('/workspace/projects');

/** Importa uma pasta relativa ao diretório de trabalho do servidor. */
export const importProject = (folderPath: string, name?: string): Promise<WorkspaceProject> =>
  apiJson<WorkspaceProject>('/workspace/import', {
    method: 'POST',
    body: JSON.stringify({
      folder_path: folderPath.trim(),
      ...(name?.trim() ? { name: name.trim() } : {}),
    }),
  });

export const deleteProject = (projectId: string): Promise<DeleteProjectResult> =>
  apiJson<DeleteProjectResult>(`/workspace/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });

export const openProjectFolder = (projectId: string): Promise<OpenFolderResult> =>
  apiJson<OpenFolderResult>(
    `/workspace/projects/${encodeURIComponent(projectId)}/open-folder`,
    { method: 'POST' }
  );

/** URL de download .zip (mesma origem, sessão por cookie). */
export const projectExportZipUrl = (projectId: string): string =>
  `${API_BASE}/workspace/projects/${encodeURIComponent(projectId)}/export-zip`;

/** URL da pré-visualização HTML do projeto. */
export const projectPreviewUrl = (projectId: string): string =>
  `${API_BASE}/workspace/projects/${encodeURIComponent(projectId)}/preview`;

/** Nº de arquivos mapeados: `file_count` quando presente, senão `files.length`. */
export function projectFileCount(project: WorkspaceProject): number {
  if (typeof project.file_count === 'number' && Number.isFinite(project.file_count)) {
    return project.file_count;
  }
  return Array.isArray(project.files) ? project.files.length : 0;
}

/** Abas: Ativos = projeto com arquivos mapeados; Arquivados = sem arquivos. */
export function projectHasFiles(project: WorkspaceProject): boolean {
  return projectFileCount(project) > 0;
}

/** Busca por nome/descrição/caminho combinada à aba e ao tipo. */
export function filterProjects(
  projects: WorkspaceProject[],
  filters: ProjectFilters
): WorkspaceProject[] {
  const query = filters.search.trim().toLowerCase();
  return projects.filter((project) => {
    if (filters.tab === 'active' && !projectHasFiles(project)) return false;
    if (filters.tab === 'archived' && projectHasFiles(project)) return false;
    if (filters.type !== 'ALL' && (project.type ?? '') !== filters.type) return false;
    if (!query) return true;
    return [project.name, project.description, project.path].some(
      (value) => typeof value === 'string' && value.toLowerCase().includes(query)
    );
  });
}

/** Tipos distintos presentes no workspace, ordenados. */
export function projectTypes(projects: WorkspaceProject[]): string[] {
  const seen = new Set<string>();
  for (const project of projects) {
    if (project.type) seen.add(project.type);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Data absoluta em pt-BR (`18 Dez 2026`); devolve o valor cru se inválido. */
export function formatProjectDate(value?: string): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  return `${String(date.getDate()).padStart(2, '0')} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** Tempo relativo curto (`há 2 dias`); cai na data absoluta depois de 7 dias. */
function relativeProjectTime(value?: string): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const diff = Date.now() - parsed;
  if (diff < 60_000) return 'agora';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `há ${days} ${days === 1 ? 'dia' : 'dias'}`;
  return formatProjectDate(value);
}

/** Meta da lista lateral: `N itens • atualizado há X`. */
export function projectMeta(project: WorkspaceProject): string {
  const count = projectFileCount(project);
  const items = `${count} ${count === 1 ? 'item' : 'itens'}`;
  const when = relativeProjectTime(project.updated_at ?? project.created_at);
  return when ? `${items} • ${when}` : items;
}

/** Rótulo de data do card (`Atualizado há 2 dias`, `Criado ...`). */
export function projectDateLabel(project: WorkspaceProject): string {
  if (project.updated_at) return `Atualizado ${relativeProjectTime(project.updated_at)}`;
  if (project.created_at) return `Criado ${relativeProjectTime(project.created_at)}`;
  return '';
}

/** Texto do estado vazio por aba. */
export const PROJECT_TAB_EMPTY: Record<ProjectTab, { title: string; description: string }> = {
  all: {
    title: 'Nenhum projeto no workspace',
    description: 'Importe uma pasta do workspace do backend para começar a organizar projetos.',
  },
  active: {
    title: 'Nenhum projeto ativo',
    description: 'Projetos com arquivos mapeados aparecem em Ativos.',
  },
  archived: {
    title: 'Nenhum projeto arquivado',
    description: 'Projetos sem arquivos mapeados aparecem em Arquivados.',
  },
};
