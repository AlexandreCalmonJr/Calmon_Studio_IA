/** Contratos das execuções duráveis do agente (/chat/runs) e seus artefatos. */
import { API_BASE, apiJson } from './api';

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'interrupted';

export type AgentStepKind =
  | 'plan'
  | 'memory'
  | 'skill'
  | 'mcp'
  | 'sandbox'
  | 'model'
  | 'artifact'
  | 'response';

export type AgentStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface AgentRunRecord {
  id: string;
  session_id: string;
  user_id: string;
  agent_role: string;
  agent_name: string;
  prompt: string;
  status: AgentRunStatus;
  model_used: string;
  execution_mode: string;
  current_step_index: number;
  total_steps: number;
  final_summary: string;
  checkpoint_json: string;
  error_message: string | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface AgentRunStepRecord {
  id: string;
  run_id: string;
  step_index: number;
  kind: AgentStepKind;
  title: string;
  status: AgentStepStatus;
  duration_ms: number;
  input_summary: string;
  output_summary: string;
  checkpoint_payload_json: string;
  started_at: string;
  finished_at: string | null;
}

export interface RunArtifactRecord {
  id: string;
  run_id: string;
  session_id: string;
  user_id: string;
  title: string;
  kind: string;
  mime_type: string;
  storage_driver: string;
  storage_key: string;
  size_bytes: number;
  sha256: string;
  preview_text: string;
  created_at: string;
}

export interface AgentRunsListResponse {
  runs: AgentRunRecord[];
  recoverable_count: number;
}

export interface AgentRunDetailResponse {
  run: AgentRunRecord;
  steps: AgentRunStepRecord[];
  artifacts: RunArtifactRecord[];
}

export interface AgentRunStatsResponse {
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  recoverable_runs: number;
  sandbox_steps: number;
  mcp_steps: number;
  artifacts_count: number;
  avg_step_ms: number;
  sandbox_driver: string;
  storage_driver: string;
  queue_driver: string;
}

/** Lista as execuções do usuário, da mais recente para a mais antiga. */
export const fetchAgentRuns = (limit = 50): Promise<AgentRunsListResponse> =>
  apiJson<AgentRunsListResponse>(`/chat/runs?limit=${limit}`);

/** Detalhe de uma execução: registro, passos (com checkpoint) e artefatos. */
export const fetchAgentRunDetail = (runId: string): Promise<AgentRunDetailResponse> =>
  apiJson<AgentRunDetailResponse>(`/chat/runs/${encodeURIComponent(runId)}`);

export const fetchAgentRunStats = (): Promise<AgentRunStatsResponse> =>
  apiJson<AgentRunStatsResponse>('/chat/runs/stats');

/**
 * Retoma uma execução a partir do checkpoint (opcionalmente de um passo).
 * Devolve o detalhe atualizado; a página atual não expõe o controle de retomada.
 */
export const resumeAgentRun = (
  runId: string,
  fromStepIndex?: number
): Promise<AgentRunDetailResponse> =>
  apiJson<AgentRunDetailResponse>(`/chat/runs/${encodeURIComponent(runId)}/resume`, {
    method: 'POST',
    body: JSON.stringify(
      typeof fromStepIndex === 'number' ? { from_step_index: fromStepIndex } : {}
    ),
  });

/** URL autenticada por cookie/sessão para baixar o artefato de uma execução. */
export const artifactDownloadUrl = (runId: string, artifactId: string): string =>
  `${API_BASE}/chat/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
