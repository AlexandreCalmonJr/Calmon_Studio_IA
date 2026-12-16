/**
 * Política efetiva de ferramentas por agente.
 *
 * `allowed_tools` e `is_read_only` são declarados no cadastro do agente, mas até
 * aqui eram apenas descritivos: nenhum executor os consultava. Este módulo é o
 * ponto único de decisão usado pelo tool calling nativo e pelo loop
 * autônomo (Sandbox/MCP):
 *
 * - `allowed_tools` é uma **lista fechada** (vazia = nenhuma ferramenta);
 * - `is_read_only`/`autonomy_level === 'read_only'` bloqueia qualquer risco
 *   acima de leitura;
 * - a autonomia vem do **agente**, não do papel do usuário da requisição;
 * - o papel do usuário só limita escopos do Gateway (menor privilégio).
 */
import type { RiskLevel } from '../control-plane/types.ts';

export type AgentAutonomyLevel = 'read_only' | 'ask_approval' | 'autonomous';
export type AgentUserRole = 'admin' | 'developer' | 'auditor' | 'companion' | 'system';

export interface AgentToolPolicySource {
  role: string;
  name?: string;
  allowed_tools?: string[];
  is_read_only?: boolean;
  autonomy_level?: AgentAutonomyLevel;
}

export interface AgentToolPolicy {
  agentRole: string;
  agentName: string;
  /** Lista fechada e normalizada (minúsculas) de ferramentas autorizadas. */
  allowedTools: string[];
  readOnly: boolean;
  autonomy: AgentAutonomyLevel;
  /** Papel do solicitante humano; usado apenas para escopos do Gateway. */
  userRole: AgentUserRole;
}

export type ToolAccessKind = 'native' | 'sandbox' | 'mcp';

export interface ToolAccessRequest {
  kind: ToolAccessKind;
  toolName: string;
  risk: RiskLevel;
  serverName?: string;
}

export type ToolAccessDenialCode = 'policy_missing' | 'tool_not_allowed' | 'read_only_denied';

export type ToolAccessDecision =
  | { allowed: true }
  | { allowed: false; code: ToolAccessDenialCode; reason: string };

const SANDBOX_EXEC_GRANTS = [
  'run_sandbox_command',
  'sandbox',
  'run_tests',
  'run_linter',
  'execute_command',
];

/**
 * Vocabulário declarado → ferramenta real do executor.
 *
 * O produto tem três vocabulários (declarado, capacidade do Control Plane e
 * nativo). Enquanto não houver manifesto único, este mapa documenta a tradução
 * usada para a lista fechada.
 */
const NATIVE_TOOL_GRANTS: Record<string, string[]> = {
  list_workspace_files: ['read_file', 'list_directory', 'workspace_read'],
  read_workspace_file: ['read_file', 'workspace_read'],
  read_agent_reference: ['read_file', 'read_agent_reference'],
  search_brain_memory: ['search_memory', 'brain_search', 'recall_memory', 'memory_read'],
  search_project_rag: ['search_project', 'project_rag'],
  run_sandbox_command: SANDBOX_EXEC_GRANTS,
};

/** Binários que o Sandbox confinado aceita (todos somente leitura por política). */
const SANDBOX_READ_BINARIES = new Set(['node', 'python3', 'git', 'ls', 'cat', 'wc', 'pwd']);

const DESTRUCTIVE_TOKENS = new Set([
  'delete', 'remove', 'drop', 'purge', 'destroy', 'reset', 'overwrite', 'truncate',
  'erase', 'rm', 'kill', 'shutdown', 'revoke', 'uninstall', 'clear', 'wipe',
  'terminate', 'format', 'deploy',
]);
const EXTERNAL_TOKENS = new Set([
  'send', 'post', 'publish', 'upload', 'email', 'mail', 'webhook', 'tweet',
  'message', 'transfer', 'pay', 'purchase', 'notify', 'push', 'share', 'submit',
]);
const WRITE_TOKENS = new Set([
  'create', 'update', 'write', 'set', 'insert', 'add', 'edit', 'patch', 'move',
  'rename', 'commit', 'save', 'store', 'put', 'merge', 'apply', 'run', 'execute',
  'start', 'stop', 'enable', 'disable', 'configure', 'install', 'open', 'play',
]);
const READ_TOKENS = new Set([
  'get', 'list', 'read', 'search', 'query', 'fetch', 'lookup', 'status', 'info',
  'describe', 'find', 'show', 'count', 'health', 'ping', 'version', 'inspect',
  'view', 'report', 'metrics', 'weather', 'diff', 'log',
]);

function normalizeToolName(value: string): string {
  return String(value || '').trim().toLowerCase();
}

function tokensOf(value: string): string[] {
  return normalizeToolName(value)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Monta a política efetiva do agente, unindo skills ativas explicitamente. */
export function buildAgentToolPolicy(
  agent: AgentToolPolicySource,
  options: { userRole?: AgentUserRole; extraAllowedTools?: string[] } = {}
): AgentToolPolicy {
  const allowed = new Set<string>();
  for (const entry of [...(agent.allowed_tools || []), ...(options.extraAllowedTools || [])]) {
    const normalized = normalizeToolName(String(entry || ''));
    if (normalized) allowed.add(normalized);
  }
  const readOnly = agent.is_read_only === true || agent.autonomy_level === 'read_only';
  const autonomy: AgentAutonomyLevel = readOnly
    ? 'read_only'
    : agent.autonomy_level === 'autonomous'
      ? 'autonomous'
      : 'ask_approval';
  return {
    agentRole: String(agent.role || ''),
    agentName: String(agent.name || agent.role || ''),
    allowedTools: Array.from(allowed).sort(),
    readOnly,
    autonomy,
    userRole: options.userRole || 'auditor',
  };
}

function matchesNativeTool(allowed: Set<string>, toolName: string): boolean {
  if (allowed.has('*')) return true;
  if (allowed.has(normalizeToolName(toolName))) return true;
  const grants = NATIVE_TOOL_GRANTS[toolName] || [];
  return grants.some((grant) => allowed.has(grant));
}

function matchesSandbox(allowed: Set<string>): boolean {
  if (allowed.has('*')) return true;
  return SANDBOX_EXEC_GRANTS.some((grant) => allowed.has(grant));
}

function matchesMcpTool(allowed: Set<string>, toolName: string, serverName?: string): boolean {
  if (allowed.has('*')) return true;
  const tool = normalizeToolName(toolName);
  const server = normalizeToolName(serverName || '');
  if (allowed.has(tool)) return true;
  if (allowed.has(`mcp:${tool}`) || allowed.has(`mcp.${tool}`)) return true;
  if (server) {
    if (allowed.has(`${server}:${tool}`)) return true;
    if (allowed.has(`mcp:${server}:${tool}`)) return true;
  }
  return false;
}

export function isToolInAllowedList(
  allowedTools: string[],
  request: Pick<ToolAccessRequest, 'kind' | 'toolName' | 'serverName'>
): boolean {
  const allowed = new Set((allowedTools || []).map(normalizeToolName).filter(Boolean));
  if (request.kind === 'sandbox') return matchesSandbox(allowed);
  if (request.kind === 'mcp') return matchesMcpTool(allowed, request.toolName, request.serverName);
  return matchesNativeTool(allowed, request.toolName);
}

/** Decide se o agente pode executar a ferramenta; nega por padrão. */
export function evaluateAgentToolAccess(
  policy: AgentToolPolicy | null | undefined,
  request: ToolAccessRequest
): ToolAccessDecision {
  if (!policy) {
    return {
      allowed: false,
      code: 'policy_missing',
      reason: 'Política de ferramentas do agente ausente: execução negada por padrão.',
    };
  }
  if (!isToolInAllowedList(policy.allowedTools, request)) {
    return {
      allowed: false,
      code: 'tool_not_allowed',
      reason: `Ferramenta "${request.toolName}" fora da lista allowed_tools de ${policy.agentRole || 'agente'}.`,
    };
  }
  if (policy.readOnly && request.risk !== 'read') {
    return {
      allowed: false,
      code: 'read_only_denied',
      reason: `Agente ${policy.agentRole || ''} está em modo somente leitura e "${request.toolName}" tem risco ${request.risk}.`,
    };
  }
  return { allowed: true };
}

/** Risco de uma ferramenta nativa do executor. */
export function classifyNativeToolRisk(
  toolName: string,
  args: Record<string, unknown> = {}
): RiskLevel {
  if (toolName === 'run_sandbox_command') {
    return classifySandboxCommandRisk(String(args.command || ''));
  }
  return 'read';
}

/**
 * Risco de um comando de Sandbox. O runner só aceita binários/subcomandos
 * somente leitura; qualquer coisa fora da allowlist é tratada como escrita
 * (e ainda será bloqueada pelo próprio runner).
 */
export function classifySandboxCommandRisk(command: string, args: string[] = []): RiskLevel {
  const raw = String(command || '').trim();
  const [head, ...inline] = raw.split(/\s+/);
  const binary = head.toLowerCase();
  if (!SANDBOX_READ_BINARIES.has(binary)) return 'write';
  if (binary === 'git') {
    const sub = (inline[0] || args[0] || '').toLowerCase();
    return ['status', 'log', 'diff', 'show', 'branch', 'rev-parse'].includes(sub) ? 'read' : 'write';
  }
  if (binary === 'node' || binary === 'python3') {
    const flags = [...inline, ...args].map((a) => a.toLowerCase());
    const versionOnly = flags.length > 0 && flags.every((f) => f === '-v' || f === '--version');
    return versionOnly ? 'read' : 'write';
  }
  return 'read';
}

/**
 * Risco de uma ferramenta MCP a partir de nome/descrição/metadados.
 *
 * MCP não declara risco no protocolo; a heurística é conservadora:
 * destrutiva > externa > escrita > leitura > padrão escrita.
 */
export function classifyMcpToolRisk(tool: {
  name: string;
  description?: string;
  requires_approval?: boolean;
}): RiskLevel {
  const tokens = new Set([
    ...tokensOf(tool.name),
    ...tokensOf(String(tool.description || '')),
  ]);
  const has = (set: Set<string>) => Array.from(tokens).some((token) => set.has(token));

  if (tool.requires_approval === true || has(DESTRUCTIVE_TOKENS)) return 'destructive';
  if (has(EXTERNAL_TOKENS)) return 'external';
  if (has(WRITE_TOKENS)) return 'write';
  if (has(READ_TOKENS)) return 'read';
  // Ferramenta desconhecida não é presumida inofensiva.
  return 'write';
}
