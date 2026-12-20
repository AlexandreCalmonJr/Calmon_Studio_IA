/**
 * Contratos e helpers da edição de agentes em `server/routes/agentsRouter.ts`:
 * catálogo, detalhe, configuração, referências (bases de conhecimento) e o
 * inventário real de modelos para o select de modelo preferido.
 */
import { API_BASE, apiFetch, apiJson } from './api';

export type AgentRoutingPolicy = 'auto_hybrid' | 'local_only' | 'online_only';
export type AgentAutonomyLevel = 'read_only' | 'ask_approval' | 'autonomous';

export interface AgentMascot {
  id?: string;
  color?: string;
  accessory?: string;
  mood?: string;
}

/** Item de `GET /agents` e resposta de `GET /agents/:role`. */
export interface AgentRecord {
  role: string;
  name: string;
  proper_name: string;
  handle: string;
  category: string;
  mission: string;
  description?: string;
  preferred_model: string;
  routing_policy: AgentRoutingPolicy;
  autonomy_level: AgentAutonomyLevel;
  is_read_only?: boolean;
  strict_focus?: boolean;
  strict_topic?: string;
  delegation_targets?: string[];
  allowed_tools: string[];
  system_prompt: string;
  mascot?: AgentMascot;
  is_custom?: boolean;
  template_id?: string;
  installed_skills?: string[];
  version?: number;
  updated_at?: string;
}

/** Campos aceitos por `PUT /agents/:role/config` (o backend faz merge). */
export interface AgentConfigPatch {
  name?: string;
  mission?: string;
  preferred_model?: string;
  system_prompt?: string;
  allowed_tools?: string[];
  change_summary?: string;
}

/** Item de `GET /agents/:role/references`. */
export interface AgentReference {
  path: string;
  title: string;
  when_to_load: string;
  size_bytes?: number;
  content_hash?: string;
  updated_at?: string;
}

export interface AgentReferenceList {
  agent_role?: string;
  total?: number;
  references: AgentReference[];
}

export interface AgentReferenceDraft {
  content_markdown: string;
  title?: string;
  when_to_load?: string;
}

export interface AgentReferenceDetail extends AgentReference {
  content_markdown: string;
}

/** Subconjunto de `GET /models` usado pelo select de modelo preferido. */
export interface ModelsInventoryLite {
  active_model?: string;
  online_models?: Array<{ name: string; provider?: string; role?: string }>;
  local_models?: Array<{ name: string; family?: string; quantization?: string }>;
}

export interface ModelOption {
  value: string;
  label: string;
}

export interface AgentDraft {
  name: string;
  mission: string;
  model: string;
  prompt: string;
}

export interface ToolRow {
  name: string;
  enabled: boolean;
}

// --- API ---------------------------------------------------------------

export const fetchAgentCatalog = (): Promise<AgentRecord[]> =>
  apiJson<AgentRecord[]>('/agents');

/** Campos aceitos por `POST /agents` (o backend preenche o resto com defaults). */
export interface AgentCreateInput {
  proper_name: string;
  name?: string;
  mission?: string;
  category?: string;
  preferred_model?: string;
  system_prompt?: string;
}

export const createAgent = (input: AgentCreateInput): Promise<AgentRecord> =>
  apiJson<AgentRecord>('/agents', { method: 'POST', body: JSON.stringify(input) });

export const deleteAgent = (
  role: string
): Promise<{ deleted: boolean; role?: string; name?: string }> =>
  apiJson<{ deleted: boolean; role?: string; name?: string }>(
    `/agents/${encodeURIComponent(role)}`,
    { method: 'DELETE' }
  );

/** Rota de modelo por agente (`/agent-routes`), sobrepõe o modelo preferido. */
export interface AgentRouteEntry {
  owner_user_id?: string;
  agent_role: string;
  key_id?: string;
  model: string;
  key_label?: string;
  provider?: string;
  key_available?: boolean;
  updated_at?: string;
}

export const fetchAgentRoutes = (): Promise<{ routes: AgentRouteEntry[] }> =>
  apiJson<{ routes: AgentRouteEntry[] }>('/agent-routes');

export const saveAgentRoute = (role: string, model: string): Promise<AgentRouteEntry> =>
  apiJson<AgentRouteEntry>(`/agent-routes/${encodeURIComponent(role)}`, {
    method: 'PUT',
    body: JSON.stringify({ model }),
  });

export const deleteAgentRoute = (role: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/agent-routes/${encodeURIComponent(role)}`, {
    method: 'DELETE',
  });

export const fetchAgent = (role: string): Promise<AgentRecord> =>
  apiJson<AgentRecord>(`/agents/${encodeURIComponent(role)}`);

export const saveAgentConfig = (role: string, patch: AgentConfigPatch): Promise<AgentRecord> =>
  apiJson<AgentRecord>(`/agents/${encodeURIComponent(role)}/config`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });

export const fetchAgentReferences = (role: string): Promise<AgentReferenceList> =>
  apiJson<AgentReferenceList>(`/agents/${encodeURIComponent(role)}/references`);

export const saveAgentReference = (
  role: string,
  path: string,
  draft: AgentReferenceDraft
): Promise<AgentReference> =>
  apiJson<AgentReference>(
    `/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(path)}`,
    { method: 'PUT', body: JSON.stringify(draft) }
  );

export const fetchAgentReference = (
  role: string,
  path: string
): Promise<AgentReferenceDetail> =>
  apiJson<AgentReferenceDetail>(
    `/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(path)}`
  );

export const removeAgentReference = (
  role: string,
  path: string
): Promise<{ deleted?: boolean; path?: string }> =>
  apiJson<{ deleted?: boolean; path?: string }>(
    `/agents/${encodeURIComponent(role)}/references/${encodeURIComponent(path)}`,
    { method: 'DELETE' }
  );

export const fetchModelsInventory = (): Promise<ModelsInventoryLite> =>
  apiJson<ModelsInventoryLite>('/models');

// --- Pacote do agente (SOUL/MEMORY/SKILL) e skills -------------------------

export type AgentPackageSection = 'soul' | 'memory' | 'skill';

export interface AgentPackageView {
  agent?: { role: string; proper_name?: string; name?: string };
  soul_markdown?: string;
  memory_markdown?: string;
  skill_markdown?: string;
  references?: AgentReference[];
  readiness?: Record<string, unknown>;
  blueprint?: { id: string; version: number; appliedVersion: number } | null;
}

export interface AgentPackagePatch {
  soul_markdown?: string;
  memory_markdown?: string;
  skill_markdown?: string;
}

export const fetchAgentPackage = (role: string): Promise<AgentPackageView> =>
  apiJson<AgentPackageView>(`/agents/${encodeURIComponent(role)}/package`);

export const saveAgentPackage = (
  role: string,
  patch: AgentPackagePatch
): Promise<AgentPackageView> =>
  apiJson<AgentPackageView>(`/agents/${encodeURIComponent(role)}/package`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });

/** Restaura seções do blueprint; `force` sobrescreve edições locais. */
export const restoreAgentPackage = (
  role: string,
  sections: AgentPackageSection[]
): Promise<AgentPackageView> =>
  apiJson<AgentPackageView>(`/agents/${encodeURIComponent(role)}/package/restore`, {
    method: 'POST',
    body: JSON.stringify({ confirm: true, force: true, sections }),
  });

export interface AgentSkillsSaveResult {
  agent: AgentRecord;
  attached_skill_ids: string[];
}

export const saveAgentSkills = (
  role: string,
  skillIds: string[]
): Promise<AgentSkillsSaveResult> =>
  apiJson<AgentSkillsSaveResult>(`/agents/${encodeURIComponent(role)}/skills`, {
    method: 'PUT',
    body: JSON.stringify({ skill_ids: skillIds }),
  });

export interface AgentVersion {
  version: number;
  summary?: string;
  snapshot?: Partial<AgentRecord>;
  created_at?: string;
  [key: string]: unknown;
}

export interface AgentMemoryRecord {
  id: string;
  agent_role?: string;
  owner_user_id?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface AgentPlaygroundResult {
  agent_role: string;
  agent_name: string;
  response: string;
  requested_model?: string;
  model_used?: string;
  fallback_occurred?: boolean;
  routing_note?: string;
  skills_used?: string[];
  execution_mode?: string;
  latency_ms?: number;
  reasoning?: string;
  sources?: unknown[];
  tokens_prompt?: number;
  tokens_completion?: number;
}

export const fetchAgentVersions = (role: string): Promise<AgentVersion[]> =>
  apiJson<AgentVersion[]>(`/agents/${encodeURIComponent(role)}/versions`);

export const rollbackAgent = (role: string, version: number): Promise<AgentRecord> =>
  apiJson<AgentRecord>(`/agents/${encodeURIComponent(role)}/rollback`, {
    method: 'POST',
    body: JSON.stringify({ version }),
  });

export const fetchAgentMemories = (role: string): Promise<AgentMemoryRecord[]> =>
  apiJson<AgentMemoryRecord[]>(`/agents/${encodeURIComponent(role)}/memories`);

export const createAgentMemory = (
  role: string,
  input: Record<string, unknown>
): Promise<AgentMemoryRecord> =>
  apiJson<AgentMemoryRecord>(`/agents/${encodeURIComponent(role)}/memories`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const deleteAgentMemory = (
  role: string,
  memoryId: string
): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(
    `/agents/${encodeURIComponent(role)}/memories/${encodeURIComponent(memoryId)}`,
    { method: 'DELETE' }
  );

/** URL do pacote .zip (mesma origem, sessão por cookie). */
export const agentPackageExportUrl = (role: string): string =>
  `${API_BASE}/agents/${encodeURIComponent(role)}/package/export`;

/** Importa o .zip do pacote no corpo bruto (`application/zip`). */
export async function importAgentPackage(
  role: string,
  file: File
): Promise<AgentPackageView & { imported?: boolean; files?: number }> {
  const res = await apiFetch(`/agents/${encodeURIComponent(role)}/package/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: await file.arrayBuffer(),
  });
  return (await res.json()) as AgentPackageView & { imported?: boolean; files?: number };
}

export const runAgentPlayground = (
  role: string,
  prompt: string
): Promise<AgentPlaygroundResult> =>
  apiJson<AgentPlaygroundResult>(`/agents/${encodeURIComponent(role)}/playground`, {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  });

// --- Helpers -----------------------------------------------------------

export const agentDisplayName = (agent: Pick<AgentRecord, 'proper_name' | 'name' | 'role'>): string =>
  agent.proper_name?.trim() || agent.name?.trim() || agent.role;

/** `calmon_master` quando existir; senão o primeiro agente do catálogo. */
export function pickDefaultAgentRole(agents: AgentRecord[]): string {
  if (agents.some((agent) => agent.role === 'calmon_master')) return 'calmon_master';
  return agents[0]?.role ?? '';
}

export function agentInitials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function draftFromAgent(agent: AgentRecord): AgentDraft {
  return {
    name: agent.name ?? '',
    mission: agent.mission ?? '',
    model: agent.preferred_model || 'auto',
    prompt: agent.system_prompt ?? '',
  };
}

export function toolRowsFromAgent(agent: AgentRecord): ToolRow[] {
  return (agent.allowed_tools ?? []).map((name) => ({ name, enabled: true }));
}

export function applyToolToggle(rows: ToolRow[], name: string, enabled: boolean): ToolRow[] {
  return rows.map((row) => (row.name === name ? { ...row, enabled } : row));
}

/** Adiciona a ferramenta (slug normalizado) ou reativa a linha existente. */
export function addToolRow(rows: ToolRow[], rawName: string): ToolRow[] {
  const clean = rawName.trim().toLowerCase().replace(/\s+/g, '_');
  if (!clean) return rows;
  if (rows.some((row) => row.name === clean)) {
    return rows.map((row) => (row.name === clean ? { ...row, enabled: true } : row));
  }
  return [...rows, { name: clean, enabled: true }];
}

export function buildConfigPatch(draft: AgentDraft, rows: ToolRow[]): AgentConfigPatch {
  return {
    name: draft.name.trim(),
    mission: draft.mission.trim(),
    preferred_model: draft.model,
    system_prompt: draft.prompt,
    allowed_tools: rows.filter((row) => row.enabled).map((row) => row.name),
    change_summary: 'Edição pelo painel do especialista',
  };
}

/** Rótulo legível de um nome de ferramenta (`search_code` → `Search code`). */
export function toolLabel(tool: string): string {
  const clean = tool.replace(/[_-]+/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : tool;
}

/** Dica curta para ferramentas conhecidas do vocabulário do backend. */
export const TOOL_HINTS: Record<string, string> = {
  read_file: 'Ler arquivos do workspace do projeto.',
  list_directory: 'Listar pastas e arquivos do workspace.',
  search_code: 'Buscar trechos no código do projeto.',
  propose_patch: 'Propor alterações de código para revisão.',
  run_tests: 'Executar a suíte de testes do projeto.',
  run_linter: 'Rodar o linter e devolver os avisos.',
  inspect_diff: 'Inspecionar diffs antes de aplicar.',
  git_status: 'Ver o estado do repositório Git.',
  git_diff: 'Ler o diff atual do repositório.',
  search_memory: 'Consultar memórias do cérebro do agente.',
  read_agent_reference: 'Ler as bases de conhecimento vinculadas.',
  search_project: 'Buscar contexto nos documentos do projeto.',
  delegate_agent: 'Delegar a tarefa para outro especialista.',
  request_approval: 'Pedir aprovação humana antes de agir.',
  run_sandbox_command: 'Executar comandos no sandbox isolado.',
  scan_secrets: 'Procurar segredos e credenciais expostas.',
  query_audit: 'Consultar os registros de auditoria.',
  inspect_dataset: 'Inspecionar datasets de dados.',
  validate_data: 'Validar a qualidade dos dados.',
};

/** Metadados exibidos sob o título da base de conhecimento. */
export function referenceMeta(reference: AgentReference): string {
  const size =
    typeof reference.size_bytes === 'number'
      ? `${Math.max(1, Math.round(reference.size_bytes / 1024))} KB`
      : '';
  return [reference.path, reference.when_to_load, size].filter(Boolean).join(' • ');
}

/**
 * Normaliza o caminho digitado para o formato do backend
 * (`references/<slug>.md`, minúsculas) aceitando `foo`, `foo.md` ou o caminho
 * completo.
 */
export function normalizeReferencePathInput(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/\\/g, '/').replace(/^\.?\//, '');
  const withoutPrefix = clean.startsWith('references/')
    ? clean.slice('references/'.length)
    : clean;
  const slug = withoutPrefix
    .replace(/\.md$/, '')
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
  return `references/${slug}.md`;
}

/** Espelha `REFERENCE_PATH_PATTERN` do backend; `null` = caminho válido. */
export function validateReferencePath(path: string): string | null {
  return /^references\/[a-z0-9][a-z0-9._-]{0,63}\.md$/.test(path)
    ? null
    : 'Use o formato references/<slug>.md (minúsculas, sem espaços).';
}

/** Opções reais do select de modelo: inventário online/local + atual + auto. */
export function buildModelOptions(
  inventory: ModelsInventoryLite | null,
  current?: string
): ModelOption[] {
  const options: ModelOption[] = [];
  const seen = new Set<string>();
  const push = (value: string | undefined, label: string) => {
    const clean = String(value ?? '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    options.push({ value: clean, label });
  };
  push('auto', 'Automático (roteador híbrido)');
  push(current, `${current} · Atual`);
  for (const model of inventory?.online_models ?? []) {
    push(model.name, `${model.name} · ${model.provider || 'Online'}`);
  }
  for (const model of inventory?.local_models ?? []) {
    push(model.name, `${model.name} · Local`);
  }
  return options;
}
