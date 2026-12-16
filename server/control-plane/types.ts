/**
 * Contratos do Control Plane do assistente.
 *
 * O modelo propõe; o Gateway (fora do modelo) valida, aplica política, executa,
 * audita e registra undo. Nenhum agente recebe permissão irrestrita: toda
 * capacidade é declarada com schema, risco e política.
 */
import type { ZodTypeAny } from 'zod';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';

export type RiskLevel = 'read' | 'write' | 'destructive' | 'external';

export type PolicyOutcome = 'allow' | 'review' | 'deny';

export type ToolSource = 'voice' | 'chat' | 'ui' | 'agent' | 'api' | 'workflow' | 'system';

export type ActorRole = 'admin' | 'developer' | 'auditor' | 'companion' | 'system';

export type AutonomyLevel = 'read_only' | 'ask_approval' | 'autonomous';

export type ExecutionStatus =
  | 'executed'
  | 'pending_approval'
  | 'denied'
  | 'failed'
  | 'undone';

export interface UndoRegistration {
  label: string;
  /** Executa a operação inversa. Deve ser idempotente. */
  run: () => Promise<void> | void;
}

export interface ToolContext {
  requestId: string;
  actor: string;
  userId: string;
  role: ActorRole;
  source: ToolSource;
  autonomy: AutonomyLevel;
  scopes: string[];
  sessionId?: string;
  approvalId?: string;
  store?: LocalSqliteBrainStore;
  /** Preenchido pelo gateway; handlers de escrita devem registrar o inverso. */
  registerUndo?: (registration: UndoRegistration) => void;
}

export type CapabilityHandler = (
  input: any,
  ctx: ToolContext
) => Promise<unknown> | unknown;

export interface CapabilityDefinition {
  /** Identificador canônico `namespace.action` (ex.: `studio.design.apply_tokens`). */
  id: string;
  namespace: string;
  title: string;
  description: string;
  risk: RiskLevel;
  undoable: boolean;
  requiresApproval?: boolean;
  scopes: string[];
  inputSchema: ZodTypeAny;
  handler: CapabilityHandler;
  /** Latência alvo em ms; usada para alertas de observabilidade. */
  latencyBudgetMs?: number;
  tags?: string[];
}

export interface PolicyInput {
  capability: CapabilityDefinition;
  ctx: ToolContext;
  input: unknown;
}

export interface PolicyDecision {
  outcome: PolicyOutcome;
  risk: RiskLevel;
  reason: string;
  requiresApproval: boolean;
}

export interface ApprovalRequest {
  id: string;
  capabilityId: string;
  title: string;
  summary: string;
  risk: RiskLevel;
  input: unknown;
  actor: string;
  userId: string;
  sessionId?: string;
  source: ToolSource;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  /** Expiração; aprovação vencida nunca autoriza execução. */
  expiresAt?: string;
  /** Consumo atômico: uma aprovação autoriza no máximo uma execução. */
  consumedAt?: string;
  consumedBy?: string;
  decidedAt?: string;
  decidedBy?: string;
  reason?: string;
  /**
   * Contexto original do solicitante (papel/autonomia/escopos). `decideApproval`
   * reexecuta com ele, jamais com um contexto elevado de admin.
   */
  requestContext?: {
    role: ActorRole;
    autonomy: AutonomyLevel;
    scopes: string[];
    actor: string;
    userId: string;
    source: ToolSource;
    sessionId?: string;
  };
}

export interface ToolResult {
  ok: boolean;
  status: ExecutionStatus;
  capabilityId: string;
  requestId: string;
  output?: unknown;
  error?: string;
  /** Código tipado de negação (ex.: `approval_not_found`, `tool_not_allowed`). */
  code?: string;
  approval?: ApprovalRequest;
  undoId?: string;
  durationMs: number;
}

export interface AuditRecord {
  id: string;
  timestamp: string;
  actor: string;
  capabilityId: string;
  risk: RiskLevel;
  status: ExecutionStatus;
  source: ToolSource;
  durationMs: number;
  requestId: string;
  details: string;
}

export interface UndoLedgerEntry {
  id: string;
  capabilityId: string;
  actor: string;
  label: string;
  createdAt: string;
  undoneAt?: string;
  run: () => Promise<void> | void;
}

export interface CommandSlotDefinition {
  name: string;
  description: string;
  required?: boolean;
  enum?: string[];
  /** Alias aceitos para valores de enum (ex.: "design" → "design"). */
  aliases?: Record<string, string>;
}

export interface CommandDefinition {
  id: string;
  title: string;
  description: string;
  capabilityId: string;
  /** Exemplos falados que também alimentam o help gerado. */
  examples: string[];
  /** Padrões determinísticos; capturam slots por grupo nomeado. */
  patterns: RegExp[];
  slots?: CommandSlotDefinition[];
  /** Constrói os argumentos da capacidade a partir dos grupos capturados. */
  buildArgs?: (groups: Record<string, string>, raw: string) => Record<string, unknown>;
  universal?: boolean;
  requiresConfirmation?: boolean;
}

export interface CommandMatch {
  command: CommandDefinition;
  confidence: number;
  args: Record<string, unknown>;
  matchedText: string;
  needsDisambiguation: boolean;
  disambiguation?: {
    questionPt: string;
    options: string[];
  };
}

export interface LiveSessionState {
  id: string;
  userId: string;
  status: 'opening' | 'active' | 'muted' | 'closing' | 'closed';
  transport: 'webrtc' | 'websocket' | 'fallback';
  mode: 'live' | 'discreet' | 'focus';
  createdAt: string;
  updatedAt: string;
  lastBargeInAt?: string;
  fallbackToText: boolean;
  toolCalls: number;
}
