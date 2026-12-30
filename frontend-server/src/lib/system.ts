/** Contratos de diagnóstico do runtime usados pelas abas Sobre e Servidor & Cérebro. */
import { apiJson } from './api';

// --- Atualizações ---
export interface UpdateCheckResponse {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  channel: string;
  status: string;
}

export const fetchUpdateCheck = (): Promise<UpdateCheckResponse> =>
  apiJson<UpdateCheckResponse>('/system/update-check');

// --- Saúde & runtime ---
export interface HealthResponse {
  status: string;
  components: {
    security_core?: string;
    approval_engine?: string;
    model_runtime?: string;
    inference_queue?: { active?: number; waiting?: number };
    kill_switch?: { global_killed?: boolean };
  };
}

export interface SidecarStatus {
  state: string;
  url?: string;
  pid?: number | null;
  restarts?: number;
  lastError?: string | null;
}

export interface OnboardingStatus {
  completed: boolean;
}

export const fetchSystemHealth = (): Promise<HealthResponse> =>
  apiJson<HealthResponse>('/system/health');

export const fetchSidecarStatus = (): Promise<SidecarStatus> =>
  apiJson<SidecarStatus>('/system/sidecar');

export const fetchOnboardingStatus = (): Promise<OnboardingStatus> =>
  apiJson<OnboardingStatus>('/system/onboarding');

// --- MCP (cérebro) ---
export interface McpServerSummary {
  id: string;
  name: string;
  transport?: string;
  endpoint?: string;
  description?: string;
  is_approved?: boolean;
  is_builtin?: boolean;
  status?: string;
  tools?: unknown[];
}

export interface McpServersResponse {
  servers: McpServerSummary[];
  logs?: unknown[];
}

export interface McpRuntimeEntry {
  server_id: string;
  name: string;
  runtime_state?: string;
  tools_count?: number;
  last_error?: string | null;
}

export interface McpRuntimeResponse {
  runtime: McpRuntimeEntry[];
}

export const fetchMcpServers = (): Promise<McpServersResponse> =>
  apiJson<McpServersResponse>('/brain/mcp/servers');

export const fetchMcpRuntime = (): Promise<McpRuntimeResponse> =>
  apiJson<McpRuntimeResponse>('/brain/mcp/runtime');

export interface McpServerInput {
  name: string;
  transport: 'stdio' | 'http';
  endpoint: string;
  description?: string;
}

export const createMcpServer = (
  input: McpServerInput
): Promise<{ created: McpServerSummary; servers: McpServerSummary[] }> =>
  apiJson<{ created: McpServerSummary; servers: McpServerSummary[] }>('/brain/mcp/servers', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const setMcpServerApproval = (
  id: string,
  isApproved: boolean
): Promise<{ server: McpServerSummary; servers: McpServerSummary[] }> =>
  apiJson<{ server: McpServerSummary; servers: McpServerSummary[] }>(
    `/brain/mcp/servers/${encodeURIComponent(id)}/approval`,
    { method: 'PATCH', body: JSON.stringify({ is_approved: isApproved }) }
  );

export const discoverMcpServerTools = (
  id: string
): Promise<{ server: McpServerSummary; servers: McpServerSummary[]; detail?: string }> =>
  apiJson<{ server: McpServerSummary; servers: McpServerSummary[]; detail?: string }>(
    `/brain/mcp/servers/${encodeURIComponent(id)}/discover`,
    { method: 'POST' }
  );

export const deleteMcpServer = (id: string): Promise<McpServersResponse> =>
  apiJson<McpServersResponse>(`/brain/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export interface McpReloadResponse {
  servers: number;
  tools: number;
  errors?: Record<string, string>;
  registered?: string[];
  status?: { reloaded_at?: string };
}

export const reloadMcpServers = (): Promise<McpReloadResponse> =>
  apiJson<McpReloadResponse>('/mcp/reload', { method: 'POST' });

// --- Métricas de runtime (GET /system/metrics) ---
export interface RouteMetric {
  route: string;
  count: number;
  errors: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

export interface SystemMetrics {
  uptime_seconds: number;
  python_sidecar: SidecarStatus | null;
  python_worker_metrics: {
    calls?: number;
    failures?: number;
    avgLatencyMs?: number;
    maxLatencyMs?: number;
    lastError?: string | null;
  } | null;
  python_worker_queue: {
    max_workers?: number;
    queued?: number;
    running?: number;
    completed?: number;
    failed?: number;
    tracked_jobs?: number;
  } | null;
  route_metrics: RouteMetric[];
  sqlite_read_latency: { overallP95Ms: number } | null;
}

export const fetchSystemMetrics = (): Promise<SystemMetrics> =>
  apiJson<SystemMetrics>('/system/metrics');

// --- Infraestrutura do cérebro (GET /brain/infra/diagnostics) ---
export interface InfraDiagnostics {
  database: {
    active_engine?: string;
    engine_label: string;
    postgres_configured?: boolean;
    postgres_reachable?: boolean | null;
    pgvector_ready?: boolean;
    sqlite_journal_mode?: string;
    sqlite_busy_timeout_ms?: number;
    composite_indexes_count?: number;
    recoverable_runs_count?: number;
    last_error?: string | null;
  };
  queue: {
    driver_label: string;
    redis_configured?: boolean;
    redis_reachable?: boolean | null;
    redis_latency_ms?: number | null;
    active_lanes?: number;
    pending_jobs?: number;
    total_executed?: number;
  };
  storage: {
    mode_label: string;
    bucket?: string | null;
    base_dir?: string | null;
    sigv4_enabled?: boolean;
    remote_synced_count?: number;
    multi_replica_ready?: boolean;
    status?: string;
  };
  sandbox: {
    driver_label: string;
    allowlisted_binaries: string[];
    docker_available?: boolean | null;
    docker_version?: string | null;
    docker_image?: string;
    max_timeout_ms?: number;
  };
}

export const fetchInfraDiagnostics = (): Promise<InfraDiagnostics> =>
  apiJson<InfraDiagnostics>('/brain/infra/diagnostics');

// --- Worker Python e filas do cérebro ---
export interface PythonWorkerStatus {
  worker: {
    status: 'online' | 'offline';
    python_version?: string;
    sqlite_version?: string;
    fts5_available?: boolean;
    vector_dimensions?: number;
    pid?: number;
    elapsed_ms?: number;
  };
  workspace_slug?: string;
  analysis: {
    chunks?: number;
    embeddings?: number;
    estimated_tokens?: number;
    entries_memory?: number;
    entries_user?: number;
  } | null;
  lanes: {
    active_lanes?: number;
    pending_jobs?: number;
    total_executed?: number;
  };
}

export interface SessionLaneJob {
  id: string;
  session_id: string;
  workspace_slug: string;
  job_type: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  duration_ms: number;
  summary: string;
  error_message?: string | null;
  created_at: string;
  finished_at?: string | null;
}

export const fetchPythonWorkerStatus = (): Promise<PythonWorkerStatus> =>
  apiJson<PythonWorkerStatus>('/brain/python/status');

export const fetchSessionLanes = (): Promise<{ jobs: SessionLaneJob[] }> =>
  apiJson<{ jobs: SessionLaneJob[] }>('/brain/lanes');

export interface AssistantProviderModelMetric {
  requests: number;
  failures: number;
  fallbacks: number;
  latency_ms: { p50: number; p95: number };
}

export interface AssistantProviderTelemetry {
  sample_count: number;
  fallback_total: number;
  models: Record<string, AssistantProviderModelMetric>;
}

export interface AssistantMetricsResponse {
  providerTelemetry?: AssistantProviderTelemetry;
}

export const fetchAssistantMetrics = (): Promise<AssistantMetricsResponse> =>
  apiJson<AssistantMetricsResponse>('/assistant/metrics');
