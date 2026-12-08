import {
  TaskStateResponse,
  ChatSessionItem,
  ChatAttachmentItem,
  ChatSessionSettings,
  ChatFolderItem,
  StudioProjectItem,
  StudioProjectDocumentItem,
  PromptTemplateItem,
  PromptVersionItem,
  ArtifactVersionItem,
  ChatPreflightStatus,
  CompareModelSideResult,
  ProviderDiagnosticsReport,
  UserQuotaSnapshotPayload,
  PgvectorSchemaPayload,
  StudioModulePreferenceItem,
} from '../../types';
import { API_BASE, handleApiResponse } from './client';
import { apiFetch } from '../chat/sessionTransport';

export async function sendChatMessage(
  prompt: string,
  projectId?: string,
  sessionId?: string,
  model?: string
): Promise<TaskStateResponse> {
  const res = await apiFetch(`${API_BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, project_id: projectId, session_id: sessionId, model }),
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Erro desconhecido' }));
    throw new Error(errorData.detail || 'Erro ao processar mensagem');
  }
  return res.json();
}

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
  kind: 'plan' | 'memory' | 'skill' | 'mcp' | 'sandbox' | 'model' | 'artifact' | 'response';
  title: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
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

export interface AgentRunDetailResponse {
  run: AgentRunRecord;
  steps: AgentRunStepRecord[];
  artifacts: RunArtifactRecord[];
}

export interface StreamRunEventPayload {
  type: 'run_started' | 'run_step' | 'run_artifact' | 'run_completed';
  run_id?: string;
  run?: AgentRunRecord;
  step?: AgentRunStepRecord;
  artifact?: RunArtifactRecord;
}

export async function fetchAgentRuns(sessionId?: string, limit = 20): Promise<{
  runs: AgentRunRecord[];
  recoverable_count: number;
}> {
  const qs = new URLSearchParams();
  if (sessionId) qs.set('session_id', sessionId);
  qs.set('limit', String(limit));
  const res = await apiFetch(`${API_BASE}/chat/runs?${qs.toString()}`);
  return handleApiResponse(res, 'Falha ao listar execuções do agente.');
}

export async function fetchAgentRunDetail(runId: string): Promise<AgentRunDetailResponse> {
  const res = await apiFetch(`${API_BASE}/chat/runs/${encodeURIComponent(runId)}`);
  return handleApiResponse(res, 'Falha ao carregar detalhes da execução.');
}

export async function resumeAgentRun(runId: string, fromStepIndex?: number): Promise<AgentRunDetailResponse> {
  const res = await apiFetch(`${API_BASE}/chat/runs/${encodeURIComponent(runId)}/resume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      typeof fromStepIndex === 'number' ? { from_step_index: fromStepIndex } : {}
    ),
  });
  return handleApiResponse(res, 'Falha ao retomar execução do checkpoint.');
}

export function getRunArtifactDownloadUrl(runId: string, artifactId: string): string {
  return `${API_BASE}/chat/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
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

export async function fetchAgentRunStatsApi(): Promise<AgentRunStatsResponse> {
  const res = await apiFetch(`${API_BASE}/chat/runs/stats`);
  return handleApiResponse<AgentRunStatsResponse>(res, 'Falha ao carregar métricas de execução.');
}

export async function executeRunSandboxStepApi(
  runId: string,
  command: string,
  args: string[]
): Promise<{
  allowed: boolean;
  reason?: string;
  session: any;
  step: AgentRunStepRecord;
  detail: AgentRunDetailResponse;
}> {
  const res = await apiFetch(`${API_BASE}/chat/runs/${encodeURIComponent(runId)}/sandbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, args }),
  });
  return handleApiResponse(res, 'Falha ao executar comando no Sandbox vinculado à execução.');
}

export async function streamChatMessage(
  prompt: string,
  projectId?: string,
  sessionId?: string,
  onChunk?: (token: string) => void,
  onMeta?: (meta: any) => void,
  onDone?: (done: any) => void,
  onError?: (err: string, code?: string) => void,
  onStatus?: (status: any) => void,
  signal?: AbortSignal,
  model?: string,
  options?: {
    enableWebSearch?: boolean;
    assistantName?: string;
    onRunEvent?: (ev: StreamRunEventPayload) => void;
    attachments?: ChatAttachmentItem[];
    studioProjectId?: string | null;
    parentMessageId?: string | null;
    sessionSettings?: ChatSessionSettings;
  }
): Promise<void> {
  const res = await apiFetch(`${API_BASE}/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      project_id: projectId,
      studio_project_id: options?.studioProjectId || undefined,
      parent_message_id: options?.parentMessageId || undefined,
      session_settings: options?.sessionSettings || undefined,
      attachments: options?.attachments?.length
        ? options.attachments.map((a) => ({
            name: a.name,
            mimeType: a.mimeType,
            kind: a.kind,
            dataBase64: a.dataBase64,
            textContent: a.textContent,
            sizeBytes: a.sizeBytes,
          }))
        : undefined,
      session_id: sessionId,
      model,
      enable_web_search: options?.enableWebSearch,
      assistant_name: options?.assistantName,
    }),
    signal,
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Erro no streaming' }));
    throw new Error(errorData.detail || 'Erro ao processar mensagem em streaming');
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming não suportado pelo navegador.');

  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  // Buffer de streaming: agrupa tokens em janelas de ~40ms para reduzir
  // re-renders do React e picos de CPU durante respostas longas.
  let pendingTokens = '';
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flushTokens = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingTokens && onChunk) {
      const chunk = pendingTokens;
      pendingTokens = '';
      onChunk(chunk);
    }
  };
  const queueToken = (token: string) => {
    if (!token) return;
    pendingTokens += token;
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        flushTokens();
      }, 40);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      const dataStr = trimmed.slice(6);
      try {
        const payload = JSON.parse(dataStr);
        if (payload.type === 'meta' && onMeta) onMeta(payload);
        else if (payload.type === 'token') queueToken(payload.chunk);
        else if (payload.type === 'done') {
          flushTokens();
          onDone?.(payload);
        } else if (payload.type === 'status' && onStatus) onStatus(payload);
        else if (payload.type === 'error') {
          flushTokens();
          onError?.(payload.error, payload.code);
        } else if (
          (payload.type === 'run_started' ||
            payload.type === 'run_step' ||
            payload.type === 'run_artifact' ||
            payload.type === 'run_completed') &&
          options?.onRunEvent
        ) {
          options.onRunEvent(payload as StreamRunEventPayload);
        }
      } catch (e) {
        console.warn('Erro ao processar chunk SSE:', e);
      }
    }
  }
  flushTokens();
}

export async function fetchTasks(): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/tasks`);
  return handleApiResponse<any[]>(res, 'Falha ao carregar tarefas.');
}

export async function fetchChatSessions(): Promise<ChatSessionItem[]> {
  const res = await apiFetch(`${API_BASE}/chat/sessions`);
  return handleApiResponse<ChatSessionItem[]>(res, 'Falha ao carregar sessões de conversa.');
}

export interface ChatSessionDetails {
  session_id: string;
  title?: string;
  pinned?: boolean;
  folder_id?: string | null;
  studio_project_id?: string | null;
  settings?: ChatSessionSettings;
  tasks: any[];
  messages: Array<{
    id?: string | number;
    session_id: string;
    project_id?: string | null;
    role: string;
    content: string;
    agent_role?: string | null;
    parent_message_id?: string | null;
    branch_index?: number;
    branch_count?: number;
    sibling_ids?: string[];
    attachments?: ChatAttachmentItem[];
    telemetry?: any;
    citations?: any[];
    tool_calls?: any[];
    created_at?: string;
  }>;
}

export async function fetchChatSessionDetails(sessionId: string): Promise<ChatSessionDetails> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Falha ao carregar a conversa.' }));
    throw new Error(errorData.detail || 'Falha ao carregar a conversa.');
  }
  const data = await res.json();
  return {
    session_id: data.session_id || sessionId,
    title: data.title,
    pinned: Boolean(data.pinned),
    folder_id: data.folder_id ?? null,
    studio_project_id: data.studio_project_id ?? null,
    settings: data.settings || {},
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    messages: Array.isArray(data.messages) ? data.messages : [],
  };
}

export async function fetchChatSessionTasks(sessionId: string): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Falha ao carregar a conversa.' }));
    throw new Error(errorData.detail || 'Falha ao carregar a conversa.');
  }
  const data = await res.json();
  return data.tasks || [];
}

export async function deleteChatSession(sessionId: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  return handleApiResponse<any>(res, 'Falha ao excluir a conversa.');
}

export async function searchChatHistory(query: string): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/chat/search?query=${encodeURIComponent(query)}`);
  return handleApiResponse<any[]>(res, 'Falha ao pesquisar o histórico de conversas.');
}

export async function exportChatSessionMarkdown(sessionId: string): Promise<string> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${sessionId}/export`);
  if (!res.ok) throw new Error('Falha ao exportar sessão');
  return res.text();
}

export async function deleteTask(taskId: string): Promise<boolean> {
  const res = await apiFetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Falha ao excluir tarefa.' }));
    throw new Error(errorData.detail || 'Falha ao excluir tarefa.');
  }
  const data = await res.json();
  return !!data.deleted;
}

export async function purgeTasks(daysRetention: number = 30): Promise<{ purged_count: number; retention_days: number }> {
  const res = await apiFetch(`${API_BASE}/tasks/purge?days_retention=${daysRetention}`, { method: 'POST' });
  return handleApiResponse<{ purged_count: number; retention_days: number }>(res, 'Falha ao limpar tarefas antigas.');
}

export async function transcribeAudio(blob: Blob): Promise<string> {
  const formData = new FormData();
  formData.append('file', blob, 'microphone.webm');

  const res = await apiFetch(`${API_BASE}/voice/transcribe`, {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Falha na transcrição' }));
    throw new Error(err.detail || 'Falha ao transcrever áudio');
  }

  const data = await res.json();
  return data.text || '';
}

// ==================== PRE-FLIGHT, SESSION PATCH, FORK, BRANCH, COMPARE ====================

export async function fetchChatPreflight(): Promise<ChatPreflightStatus> {
  const res = await apiFetch(`${API_BASE}/chat/preflight`);
  return handleApiResponse<ChatPreflightStatus>(res, 'Falha ao verificar provedores.');
}

export async function patchChatSession(
  sessionId: string,
  patch: {
    title?: string;
    pinned?: boolean;
    folder_id?: string | null;
    studio_project_id?: string | null;
    settings?: ChatSessionSettings;
  }
): Promise<{ session: ChatSessionItem }> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return handleApiResponse(res, 'Falha ao atualizar a conversa.');
}

export async function forkChatSession(
  sessionId: string,
  upToMessageId?: string | null,
  title?: string
): Promise<{ session: { session_id: string; title: string; copied_messages: number } }> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ up_to_message_id: upToMessageId || null, title }),
  });
  return handleApiResponse(res, 'Falha ao ramificar conversa.');
}

export async function switchChatBranch(
  sessionId: string,
  messageId: string
): Promise<{ switched: boolean; session: ChatSessionDetails }> {
  const res = await apiFetch(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}/branch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message_id: messageId }),
  });
  return handleApiResponse(res, 'Falha ao alternar versão da mensagem.');
}

export async function compareChatModels(input: {
  prompt: string;
  left_model: string;
  right_model: string;
  system_prompt?: string;
}): Promise<{ prompt: string; left: CompareModelSideResult; right: CompareModelSideResult }> {
  const res = await apiFetch(`${API_BASE}/chat/compare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleApiResponse(res, 'Falha ao comparar modelos.');
}

// ==================== PASTAS DE CONVERSAS ====================

export async function fetchChatFolders(): Promise<ChatFolderItem[]> {
  const res = await apiFetch(`${API_BASE}/chat/folders`);
  const data = await handleApiResponse<{ folders: ChatFolderItem[] }>(res, 'Falha ao carregar pastas.');
  return data.folders || [];
}

export async function createChatFolder(name: string, color = '#3b82f6'): Promise<ChatFolderItem> {
  const res = await apiFetch(`${API_BASE}/chat/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, color }),
  });
  const data = await handleApiResponse<{ folder: ChatFolderItem }>(res, 'Falha ao criar pasta.');
  return data.folder;
}

export async function renameChatFolder(folderId: string, name: string): Promise<ChatFolderItem> {
  const res = await apiFetch(`${API_BASE}/chat/folders/${encodeURIComponent(folderId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = await handleApiResponse<{ folder: ChatFolderItem }>(res, 'Falha ao renomear pasta.');
  return data.folder;
}

export async function deleteChatFolder(folderId: string): Promise<boolean> {
  const res = await apiFetch(`${API_BASE}/chat/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
  const data = await handleApiResponse<{ deleted: boolean }>(res, 'Falha ao excluir pasta.');
  return Boolean(data.deleted);
}

// ==================== PROJETOS DO ESTÚDIO (RAG + INSTRUÇÕES) ====================

export async function fetchStudioProjects(): Promise<StudioProjectItem[]> {
  const res = await apiFetch(`${API_BASE}/studio-projects`);
  const data = await handleApiResponse<{ projects: StudioProjectItem[] }>(res, 'Falha ao carregar projetos.');
  return data.projects || [];
}

export async function fetchStudioProjectDetail(projectId: string): Promise<StudioProjectItem> {
  const res = await apiFetch(`${API_BASE}/studio-projects/${encodeURIComponent(projectId)}`);
  const data = await handleApiResponse<{ project: StudioProjectItem }>(res, 'Falha ao carregar projeto.');
  return data.project;
}

export async function createStudioProject(input: {
  name: string;
  description?: string;
  system_instructions?: string;
  default_model?: string;
  default_agent_role?: string;
  color?: string;
}): Promise<StudioProjectItem> {
  const res = await apiFetch(`${API_BASE}/studio-projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await handleApiResponse<{ project: StudioProjectItem }>(res, 'Falha ao criar projeto.');
  return data.project;
}

export async function updateStudioProject(
  projectId: string,
  patch: Partial<StudioProjectItem>
): Promise<StudioProjectItem> {
  const res = await apiFetch(`${API_BASE}/studio-projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await handleApiResponse<{ project: StudioProjectItem }>(res, 'Falha ao atualizar projeto.');
  return data.project;
}

export async function deleteStudioProject(projectId: string): Promise<boolean> {
  const res = await apiFetch(`${API_BASE}/studio-projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
  const data = await handleApiResponse<{ deleted: boolean }>(res, 'Falha ao excluir projeto.');
  return Boolean(data.deleted);
}

export async function addStudioProjectDocument(
  projectId: string,
  input: { title: string; content: string; source_type?: string }
): Promise<StudioProjectDocumentItem> {
  const res = await apiFetch(`${API_BASE}/studio-projects/${encodeURIComponent(projectId)}/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await handleApiResponse<{ document: StudioProjectDocumentItem }>(res, 'Falha ao anexar documento.');
  return data.document;
}

export async function deleteStudioProjectDocument(projectId: string, docId: string): Promise<boolean> {
  const res = await apiFetch(
    `${API_BASE}/studio-projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(docId)}`,
    { method: 'DELETE' }
  );
  const data = await handleApiResponse<{ deleted: boolean }>(res, 'Falha ao remover documento.');
  return Boolean(data.deleted);
}

// ==================== BIBLIOTECA DE PROMPTS ====================

export async function fetchPromptTemplates(): Promise<PromptTemplateItem[]> {
  const res = await apiFetch(`${API_BASE}/prompts`);
  const data = await handleApiResponse<{ prompts: PromptTemplateItem[] }>(res, 'Falha ao carregar biblioteca de prompts.');
  return data.prompts || [];
}

export async function createPromptTemplate(input: {
  title: string;
  category?: string;
  description?: string;
  content: string;
  tags?: string[];
  change_note?: string;
}): Promise<PromptTemplateItem> {
  const res = await apiFetch(`${API_BASE}/prompts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await handleApiResponse<{ prompt: PromptTemplateItem }>(res, 'Falha ao criar prompt.');
  return data.prompt;
}

export async function updatePromptTemplate(
  promptId: string,
  patch: Partial<PromptTemplateItem> & { change_note?: string }
): Promise<PromptTemplateItem> {
  const res = await apiFetch(`${API_BASE}/prompts/${encodeURIComponent(promptId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await handleApiResponse<{ prompt: PromptTemplateItem }>(res, 'Falha ao atualizar prompt.');
  return data.prompt;
}

export async function deletePromptTemplate(promptId: string): Promise<boolean> {
  const res = await apiFetch(`${API_BASE}/prompts/${encodeURIComponent(promptId)}`, { method: 'DELETE' });
  const data = await handleApiResponse<{ deleted: boolean }>(res, 'Falha ao excluir prompt.');
  return Boolean(data.deleted);
}

export async function fetchPromptVersions(promptId: string): Promise<PromptVersionItem[]> {
  const res = await apiFetch(`${API_BASE}/prompts/${encodeURIComponent(promptId)}/versions`);
  const data = await handleApiResponse<{ versions: PromptVersionItem[] }>(res, 'Falha ao carregar versões.');
  return data.versions || [];
}

export async function markPromptTemplateUsed(promptId: string): Promise<void> {
  await apiFetch(`${API_BASE}/prompts/${encodeURIComponent(promptId)}/use`, { method: 'POST' }).catch(() => {});
}

// ==================== CANVAS DE ARTEFATOS: VERSÕES & EDIÇÃO INLINE ====================

export async function fetchArtifactVersions(artifactId: string): Promise<ArtifactVersionItem[]> {
  const res = await apiFetch(`${API_BASE}/artifacts/${encodeURIComponent(artifactId)}/versions`);
  const data = await handleApiResponse<{ versions: ArtifactVersionItem[] }>(res, 'Falha ao carregar versões do artefato.');
  return data.versions || [];
}

export async function saveArtifactVersion(
  artifactId: string,
  input: { session_id?: string; title: string; kind?: string; language?: string; content: string; edit_note?: string }
): Promise<ArtifactVersionItem> {
  const res = await apiFetch(`${API_BASE}/artifacts/${encodeURIComponent(artifactId)}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await handleApiResponse<{ version: ArtifactVersionItem }>(res, 'Falha ao salvar versão do artefato.');
  return data.version;
}

export async function requestArtifactInlineEdit(input: {
  artifact_id: string;
  session_id?: string;
  title: string;
  kind?: string;
  language?: string;
  full_content: string;
  selection_text?: string;
  action: 'shorten' | 'refactor' | 'explain' | 'fix' | 'custom';
  custom_instruction?: string;
  model?: string;
}): Promise<{
  version: ArtifactVersionItem;
  updated_content: string;
  model_used: string;
  diff: Array<{ type: 'equal' | 'add' | 'remove'; line: string; lineNumberBefore?: number; lineNumberAfter?: number }>;
}> {
  const res = await apiFetch(`${API_BASE}/artifacts/inline-edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleApiResponse(res, 'Falha ao aplicar edição inline com IA.');
}

// ==================== PILAR 1: UPLOAD DIRETO PDF / DOCX + INDEXAÇÃO VETORIAL ====================

export async function uploadStudioProjectFile(
  projectId: string,
  input: { filename: string; mime_type?: string; data_base64: string }
): Promise<{
  document: StudioProjectDocumentItem;
  chunks_indexed: number;
  embedding_model: string;
  extractor: string;
}> {
  const res = await apiFetch(`${API_BASE}/studio-projects/${encodeURIComponent(projectId)}/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleApiResponse(res, 'Falha ao enviar e indexar documento no projeto.');
}

// ==================== PILAR 2: DIAGNÓSTICO AO VIVO DE PROVEDORES ====================

export async function runProviderDiagnostics(): Promise<ProviderDiagnosticsReport> {
  const res = await apiFetch(`${API_BASE}/system/provider-diagnostics`, {
    method: 'POST',
  });
  return handleApiResponse<ProviderDiagnosticsReport>(res, 'Falha ao executar diagnóstico ao vivo de provedores.');
}

// ==================== PILAR 3: COTAS POR USUÁRIO & PRONTIDÃO PGVECTOR ====================

export async function fetchUserQuotas(): Promise<UserQuotaSnapshotPayload> {
  const res = await apiFetch(`${API_BASE}/usage/quotas`);
  return handleApiResponse<UserQuotaSnapshotPayload>(res, 'Falha ao carregar cotas de uso.');
}

export async function updateUserQuotas(patch: {
  target_user_id?: string;
  daily_request_limit?: number;
  monthly_cost_limit_usd?: number;
  max_tokens_per_request?: number;
  enforcement_mode?: 'enforce' | 'warn_only';
}): Promise<UserQuotaSnapshotPayload> {
  const res = await apiFetch(`${API_BASE}/usage/quotas`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return handleApiResponse<UserQuotaSnapshotPayload>(res, 'Falha ao salvar cota de uso.');
}

export async function fetchPgvectorSchema(): Promise<PgvectorSchemaPayload> {
  const res = await apiFetch(`${API_BASE}/usage/pgvector-schema`);
  return handleApiResponse<PgvectorSchemaPayload>(res, 'Falha ao carregar schema PostgreSQL/pgvector.');
}

// ==================== PILAR 4: FOCO & FAVORITOS DO HUB DE ESTÚDIOS ====================

export async function fetchStudioPreferences(): Promise<StudioModulePreferenceItem[]> {
  const res = await apiFetch(`${API_BASE}/studios/preferences`);
  const data = await handleApiResponse<{ preferences: StudioModulePreferenceItem[] }>(
    res,
    'Falha ao carregar preferências do Hub de Estúdios.'
  );
  return data.preferences || [];
}

export async function recordStudioVisit(moduleId: string): Promise<StudioModulePreferenceItem | null> {
  const res = await apiFetch(`${API_BASE}/studios/preferences/visit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ module_id: moduleId }),
  });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { preference?: StudioModulePreferenceItem } | null;
  return data?.preference || null;
}

export async function toggleStudioFavorite(
  moduleId: string,
  isFavorite?: boolean
): Promise<StudioModulePreferenceItem> {
  const res = await apiFetch(`${API_BASE}/studios/preferences/favorite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ module_id: moduleId, is_favorite: isFavorite }),
  });
  const data = await handleApiResponse<{ preference: StudioModulePreferenceItem }>(
    res,
    'Falha ao atualizar favorito do estúdio.'
  );
  return data.preference;
}

