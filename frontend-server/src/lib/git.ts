/** Contratos de Git/Workspace usados pelo estúdio de repositórios. */
import { apiJson } from './api';

export interface WorkspaceProjectSummary {
  id: string;
  name?: string;
  path?: string;
}

export interface GitCommit {
  hash: string;
  message: string;
  author?: string;
  date?: string;
}

export const fetchWorkspaceProjects = (): Promise<WorkspaceProjectSummary[]> =>
  apiJson<WorkspaceProjectSummary[]>('/workspace/projects');

export const fetchGitHistory = (projectId: string): Promise<GitCommit[]> =>
  apiJson<GitCommit[]>(`/workspace/projects/${encodeURIComponent(projectId)}/git-history`);
