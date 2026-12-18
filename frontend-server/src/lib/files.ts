/** Contratos de arquivos dos projetos do Workspace. */
import { apiJson } from './api';

export interface WorkspaceProjectSummary {
  id: string;
  name?: string;
  path?: string;
  files?: string[];
}

export interface ProjectFileResponse {
  path: string;
  content: string;
  source?: string;
}

export const fetchWorkspaceProjects = (): Promise<WorkspaceProjectSummary[]> =>
  apiJson<WorkspaceProjectSummary[]>('/workspace/projects');

export const fetchProjectFile = (
  projectId: string,
  filePath: string
): Promise<ProjectFileResponse> =>
  apiJson<ProjectFileResponse>(
    `/workspace/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`
  );

export interface OpenFolderResponse {
  status?: string;
  path?: string;
  message?: string;
}

/** Abre a pasta de um projeto no explorador do sistema (em modo web devolve o caminho). */
export const openProjectFolder = (projectId: string): Promise<OpenFolderResponse> =>
  apiJson(`/workspace/projects/${encodeURIComponent(projectId)}/open-folder`, {
    method: 'POST',
  });

export interface WriteFileResponse {
  status: string;
  file?: { path: string; content: string; updated_at?: string };
  checkpoint?: { id: string; label?: string };
}

/** Grava um arquivo do projeto; o backend cria checkpoint com o conteúdo anterior. */
export const writeProjectFile = (
  projectId: string,
  filePath: string,
  content: string,
  reason?: string
): Promise<WriteFileResponse> =>
  apiJson<WriteFileResponse>(
    `/workspace/projects/${encodeURIComponent(projectId)}/files/write`,
    {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content, reason }),
    }
  );

/** URL de download do projeto em .zip (mesma origem, sessão por cookie). */
export const projectZipUrl = (projectId: string): string =>
  `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/export-zip`;

/** URL da pré-visualização HTML do projeto (mesma origem, carregável em iframe). */
export const projectPreviewUrl = (projectId: string): string =>
  `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/preview`;

// --- Sandbox do cérebro (terminal real confinado) ---
export interface SandboxSession {
  id: string;
  run_id?: string | null;
  user_id?: string;
  driver?: string;
  command: string;
  cwd?: string;
  status: 'completed' | 'failed' | 'timeout' | 'blocked';
  exit_code?: number | null;
  stdout_excerpt?: string;
  stderr_excerpt?: string;
  duration_ms?: number;
  created_at?: string;
}

export interface SandboxDiagnostics {
  driver_label?: string;
  allowlisted_binaries?: string[];
  workspace_root?: string;
  max_timeout_ms?: number;
}

export interface SandboxSessionsResponse {
  sessions: SandboxSession[];
  diagnostics?: SandboxDiagnostics;
}

export interface SandboxExecResult {
  allowed: boolean;
  reason?: string;
  session?: SandboxSession;
}

export const fetchSandboxSessions = (): Promise<SandboxSessionsResponse> =>
  apiJson<SandboxSessionsResponse>('/brain/sandbox/sessions');

/** Executa um comando no sandbox (admin; allowlist do backend). */
export const execSandboxCommand = (
  command: string,
  args: string[],
  timeoutMs?: number
): Promise<SandboxExecResult> =>
  apiJson<SandboxExecResult>('/brain/sandbox/exec', {
    method: 'POST',
    body: JSON.stringify({ command, args, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}) }),
  });
