import { AgentInfo, AgentMascotMeta, AgentVersionSnapshot } from '../../types';
import { API_BASE, handleApiResponse } from './client';
import { apiFetch } from '../chat/sessionTransport';

export async function fetchAgents(): Promise<AgentInfo[]> {
  const res = await apiFetch(`${API_BASE}/agents`);
  return handleApiResponse<AgentInfo[]>(res, 'Falha ao carregar o catálogo de agentes.');
}

export async function fetchAgent(role: string): Promise<AgentInfo> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}`);
  if (!res.ok) throw new Error('Falha ao carregar especialista');
  return res.json();
}

export interface AgentUpsertPayload {
  role?: string;
  name?: string;
  proper_name?: string;
  handle?: string;
  category?: string;
  mission?: string;
  system_prompt?: string;
  preferred_model?: string;
  routing_policy?: 'auto_hybrid' | 'local_only' | 'online_only';
  autonomy_level?: 'read_only' | 'ask_approval' | 'autonomous';
  allowed_tools?: string[];
  is_read_only?: boolean;
  strict_focus?: boolean;
  strict_topic?: string;
  delegation_targets?: string[];
  assigned_key_id?: string;
  mascot?: AgentMascotMeta;
  template_id?: string;
  installed_skills?: string[];
  change_summary?: string;
}

export async function createAgent(payload: AgentUpsertPayload): Promise<AgentInfo> {
  const res = await apiFetch(`${API_BASE}/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleApiResponse<AgentInfo>(res, 'Falha ao criar especialista.');
}

export async function updateAgentConfig(role: string, config: AgentUpsertPayload): Promise<AgentInfo> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
  return handleApiResponse<AgentInfo>(res, 'Falha ao atualizar configuração do agente.');
}

export async function deleteAgent(role: string): Promise<{ deleted: boolean }> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}`, {
    method: 'DELETE',
  });
  return handleApiResponse<{ deleted: boolean }>(res, 'Falha ao remover especialista.');
}

export async function updateAgentSkills(
  role: string,
  skillIds: string[]
): Promise<{ agent: AgentInfo; attached_skill_ids: string[] }> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/skills`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skill_ids: skillIds }),
  });
  return handleApiResponse<{ agent: AgentInfo; attached_skill_ids: string[] }>(
    res,
    'Falha ao atualizar habilidades vinculadas ao agente.'
  );
}

export async function fetchAgentVersions(role: string): Promise<AgentVersionSnapshot[]> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/versions`);
  return handleApiResponse<AgentVersionSnapshot[]>(res, 'Falha ao carregar histórico de versões.');
}

export async function rollbackAgentVersion(role: string, version: number): Promise<AgentInfo> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version }),
  });
  return handleApiResponse<AgentInfo>(res, 'Falha ao reverter versão do especialista.');
}

export interface AgentRouteAssignment {
  agent_role: string;
  key_id: string;
  model: string;
  updated_at?: string;
  key_label?: string | null;
  provider?: string | null;
  key_available?: boolean;
}

export async function fetchAgentRoutes(): Promise<AgentRouteAssignment[]> {
  const res = await apiFetch(`${API_BASE}/agent-routes`);
  const data = await handleApiResponse<{ routes: AgentRouteAssignment[] }>(
    res,
    'Falha ao carregar as rotas dos especialistas.'
  );
  return data.routes;
}

export async function setAgentRoute(
  role: string,
  keyId: string,
  model?: string
): Promise<any> {
  const res = await apiFetch(`${API_BASE}/agent-routes/${encodeURIComponent(role)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key_id: keyId, model: model || undefined }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Falha ao salvar rota do especialista' }));
    throw new Error(err.detail || 'Falha ao salvar rota do especialista');
  }
  return res.json();
}

export async function deleteAgentRoute(role: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/agent-routes/${encodeURIComponent(role)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Falha ao remover rota do especialista' }));
    throw new Error(err.detail || 'Falha ao remover rota do especialista');
  }
  return res.json();
}

export async function fetchAgentMemories(role: string): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/memories`);
  return handleApiResponse<any[]>(res, 'Falha ao carregar memórias do agente.');
}

export async function saveAgentMemory(
  role: string,
  memory: { category: string; key: string; content: string; context?: string; importance?: number }
): Promise<any> {
  const res = await apiFetch(`${API_BASE}/agents/${role}/memories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(memory),
  });
  if (!res.ok) throw new Error('Falha ao salvar memória do agente');
  return res.json();
}

export async function deleteAgentMemory(role: string, memoryId: string): Promise<any> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/memories/${encodeURIComponent(memoryId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Falha ao remover memória do agente');
  return res.json();
}

export async function runAgentPlayground(
  role: string,
  prompt: string,
  projectId?: string
): Promise<{ agent_role: string; agent_name: string; response: string; model_used: string; tokens_prompt: number; tokens_completion: number }> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/playground`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, project_id: projectId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro no playground' }));
    throw new Error(err.detail || 'Falha ao executar especialista no playground');
  }
  return res.json();
}

// --- Pacote do agente (SOUL/MEMORY/SKILL.md + referências) ---

export interface AgentPackageReferenceSummary {
  path: string;
  title: string;
  when_to_load: string;
  size_bytes: number;
  content_hash: string;
  updated_at: string;
}

export interface AgentReferenceContent extends AgentPackageReferenceSummary {
  content_markdown: string;
}

export interface AgentPackageReadiness {
  completenessPct: number;
  hasSoul: boolean;
  hasMemory: boolean;
  hasSkill: boolean;
  referencesCount: number;
  blueprintVersion: number;
  outdated: boolean;
  customized: boolean;
}

export interface AgentPackage {
  agent: { role: string; proper_name: string; name: string };
  soul_markdown: string;
  memory_markdown: string;
  skill_markdown: string;
  references: AgentPackageReferenceSummary[];
  readiness: AgentPackageReadiness;
  blueprint: { id: string; version: number; appliedVersion: number } | null;
}

export interface AgentPackagePatch {
  soul_markdown?: string;
  memory_markdown?: string;
  skill_markdown?: string;
  change_summary?: string;
}

export type AgentPackageSection = 'soul' | 'memory' | 'skill' | 'references';

/** Conflito de restauração (409): o pacote tem edições locais. */
export class AgentPackageConflictError extends Error {
  public readonly customizedSections: AgentPackageSection[];

  constructor(message: string, customizedSections: AgentPackageSection[]) {
    super(message);
    this.name = 'AgentPackageConflictError';
    this.customizedSections = customizedSections;
  }
}

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return String((body as { detail?: string } | null)?.detail || fallback);
}

export async function fetchAgentPackage(role: string): Promise<AgentPackage> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/package`);
  return handleApiResponse<AgentPackage>(res, 'Falha ao carregar o pacote do especialista.');
}

export async function saveAgentPackage(role: string, patch: AgentPackagePatch): Promise<AgentPackage> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/package`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return handleApiResponse<AgentPackage>(res, 'Falha ao salvar o pacote do especialista.');
}

export async function restoreAgentPackage(
  role: string,
  options: { sections?: AgentPackageSection[]; force?: boolean } = {}
): Promise<AgentPackage> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/package/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true, sections: options.sections, force: options.force }),
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as {
      detail?: string;
      customized_sections?: AgentPackageSection[];
    } | null;
    throw new AgentPackageConflictError(
      body?.detail || 'O pacote tem edições locais.',
      body?.customized_sections || []
    );
  }
  return handleApiResponse<AgentPackage>(res, 'Falha ao restaurar o blueprint do especialista.');
}

export async function fetchAgentReference(role: string, refPath: string): Promise<AgentReferenceContent> {
  const res = await apiFetch(
    `${API_BASE}/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(refPath)}`
  );
  return handleApiResponse<AgentReferenceContent>(res, 'Falha ao carregar a referência.');
}

export async function saveAgentReference(
  role: string,
  refPath: string,
  input: { content_markdown: string; title?: string; when_to_load?: string; create_only?: boolean }
): Promise<AgentPackageReferenceSummary> {
  const res = await apiFetch(
    `${API_BASE}/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(refPath)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return handleApiResponse<AgentPackageReferenceSummary>(res, 'Falha ao salvar a referência.');
}

export async function deleteAgentReference(role: string, refPath: string): Promise<{ deleted: boolean }> {
  const res = await apiFetch(
    `${API_BASE}/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(refPath)}`,
    { method: 'DELETE' }
  );
  return handleApiResponse<{ deleted: boolean }>(res, 'Falha ao remover a referência.');
}

/** Baixa o pacote `.zip` do agente com manifesto e hashes. */
export async function exportAgentPackage(role: string): Promise<Blob> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/package/export`);
  if (!res.ok) throw new Error(await readErrorDetail(res, 'Falha ao exportar o pacote.'));
  return res.blob();
}

/** Importa um pacote `.zip` e devolve o pacote aplicado. */
export async function importAgentPackage(role: string, file: Blob): Promise<AgentPackage> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/package/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: file,
  });
  if (!res.ok) throw new Error(await readErrorDetail(res, 'Falha ao importar o pacote.'));
  return res.json();
}

export async function fetchTools(): Promise<any[]> {
  const res = await apiFetch(`${API_BASE}/tools`);
  return handleApiResponse<any[]>(res, 'Falha ao carregar ferramentas disponíveis.');
}

export interface AutonomousAgentEvent {
  type: 'start' | 'thinking' | 'assistant' | 'tool_call' | 'tool_result' | 'approval_required' | 'output_contract' | 'final' | 'error';
  [key: string]: any;
}

export async function fetchAgentHistory(
  role: string,
  sessionId?: string
): Promise<{ agent_role: string; session_id: string; messages: any[] }> {
  const url = sessionId
    ? `${API_BASE}/agents/${encodeURIComponent(role)}/history?session_id=${encodeURIComponent(sessionId)}`
    : `${API_BASE}/agents/${encodeURIComponent(role)}/history`;
  const res = await apiFetch(url);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: 'Falha ao carregar histórico do especialista.' }));
    throw new Error(errorData.detail || 'Falha ao carregar histórico do especialista.');
  }
  return res.json();
}

export async function runAutonomousAgentTask(
  role: string,
  payload: { prompt: string; project_id?: string; session_id?: string; mode?: string }
): Promise<any> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/task`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro na tarefa do especialista' }));
    throw new Error(err.detail || 'Falha ao executar tarefa do especialista');
  }
  return res.json();
}

export async function runAutonomousAgentStream(
  role: string,
  payload: { prompt: string; project_id?: string; session_id?: string; mode?: string },
  onEvent: (event: AutonomousAgentEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(role)}/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Erro ao iniciar o especialista' }));
    throw new Error(err.detail || 'Erro ao iniciar o especialista');
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming não suportado pelo navegador.');

  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed.startsWith('data: ')) continue;
      try {
        const event = JSON.parse(trimmed.slice(6)) as AutonomousAgentEvent;
        onEvent(event);
      } catch (err) {
        console.warn('Evento SSE inválido do especialista:', err);
      }
    }
  }
}
