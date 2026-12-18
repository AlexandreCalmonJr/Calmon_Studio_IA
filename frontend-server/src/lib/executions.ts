/** Contratos das execuções duráveis do agente (/chat/runs) e seus artefatos. */
import { apiJson } from './api';

export interface AgentRunRecord {
  id: string;
  session_id: string;
  user_id: string;
  agent_role: string;
  agent_name: string;
  prompt: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'interrupted';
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
  kind: string;
  title: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  duration_ms: number;
  input_summary: string;
  output_summary: string;
  started_at: string;
  finished_at: string | null;
}

export interface RunArtifactRecord {
  id: string;
  run_id: string;
  title: string;
  kind: string;
  mime_type: string;
  storage_key: string;
  size_bytes: number;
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

export const fetchAgentRuns = (limit = 50): Promise<AgentRunsListResponse> =>
  apiJson<AgentRunsListResponse>(`/chat/runs?limit=${limit}`);

export const fetchAgentRunDetail = (runId: string): Promise<AgentRunDetailResponse> =>
  apiJson<AgentRunDetailResponse>(`/chat/runs/${encodeURIComponent(runId)}`);

export const fetchAgentRunStats = (): Promise<AgentRunStatsResponse> =>
  apiJson<AgentRunStatsResponse>('/chat/runs/stats');

export const artifactDownloadUrl = (runId: string, artifactId: string): string =>
  `/api/v1/chat/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
