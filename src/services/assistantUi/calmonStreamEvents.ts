import type { SseEvent } from './sseParser';

/** Estado de um passo de ferramenta traduzido para a UI. */
export type CalmonToolStatus = 'running' | 'complete' | 'error' | 'incomplete';

/** Aprovação humana pendente associada a um passo de ferramenta. */
export interface CalmonApprovalRequest {
  approvalId: string;
  /** Risco classificado pelo Tool Gateway (`read`…`destructive`). */
  risk?: string;
  /** Tipo da ferramenta (`sandbox`/`mcp`). */
  toolKind?: string;
}

/** Passo durável de ferramenta (`sandbox`/`mcp`) do stream. */
export interface CalmonToolStep {
  /** `agent_run_steps.id`: estável entre o `pending` e o `completed`. */
  id: string;
  /** Título do passo (ex.: `Sandbox · npm test`); vira o nome no cartão. */
  title: string;
  status: CalmonToolStatus;
  inputSummary: string;
  outputSummary: string;
  /** Presente quando o passo parou aguardando decisão humana. */
  approval?: CalmonApprovalRequest;
}

/**
 * Eventos do contrato SSE do `/api/v1/chat/stream` que interessam ao runtime.
 * Frames de orquestração (run_started/run_artifact/run_completed, meta,
 * status) são ignorados nesta POC; de `run_step` só os passos de ferramenta.
 */
export type CalmonStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool'; step: CalmonToolStep }
  | { type: 'done'; finalSummary?: string; reasoning?: string }
  | { type: 'error'; message: string; code?: string };

function readString(payload: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

/** Passos que representam execução de ferramenta (o resto é orquestração). */
const TOOL_STEP_KINDS = new Set(['sandbox', 'mcp']);

function readStepString(step: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = step[key];
    if (typeof value === 'string') return value;
  }
  return '';
}

/** `AgentStepStatus` do backend vira o estado semântico do cartão. */
function mapToolStatus(status: unknown): CalmonToolStatus {
  switch (status) {
    case 'running':
      return 'running';
    case 'pending':
      // Passo gravado aguardando aprovação humana: o backend não o reemite
      // como concluído no mesmo stream, então ele entra como interrompido.
      return 'incomplete';
    case 'completed':
      return 'complete';
    case 'failed':
      return 'error';
    case 'skipped':
      return 'incomplete';
    default:
      return 'incomplete';
  }
}

/** `checkpoint_payload_json` chega como string JSON; lê só quando é objeto. */
function readCheckpointPayload(record: Record<string, unknown>): Record<string, unknown> | null {
  const raw = record.checkpoint_payload_json;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Aprovação pendente vem do checkpoint do passo, não do título. */
function parseApproval(
  record: Record<string, unknown>,
  checkpoint: Record<string, unknown> | null
): CalmonApprovalRequest | undefined {
  if (record.status !== 'pending' || !checkpoint) return undefined;
  if (checkpoint.approval_status !== 'pending') return undefined;
  const approvalId =
    typeof checkpoint.approval_id === 'string' ? checkpoint.approval_id : '';
  if (!approvalId) return undefined;
  const risk = typeof checkpoint.risk === 'string' && checkpoint.risk ? checkpoint.risk : undefined;
  const toolKind =
    typeof checkpoint.tool_kind === 'string' && checkpoint.tool_kind
      ? checkpoint.tool_kind
      : undefined;
  return {
    approvalId,
    ...(risk ? { risk } : {}),
    ...(toolKind ? { toolKind } : {}),
  };
}

/** Extrai o passo de ferramenta de um `run_step`; outros `kind` viram `null`. */
function parseToolStep(payload: Record<string, unknown>): CalmonToolStep | null {
  const step = payload.step;
  if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
  const record = step as Record<string, unknown>;
  if (typeof record.kind !== 'string' || !TOOL_STEP_KINDS.has(record.kind)) return null;
  const id = readStepString(record, 'id');
  const title = readStepString(record, 'title');
  if (!id || !title) return null;
  const approval = parseApproval(record, readCheckpointPayload(record));
  return {
    id,
    title,
    status: mapToolStatus(record.status),
    inputSummary: readStepString(record, 'input_summary'),
    outputSummary: readStepString(record, 'output_summary'),
    ...(approval ? { approval } : {}),
  };
}

/** Traduz um frame SSE do backend em evento semântico do runtime. */
export function parseCalmonStreamEvent(event: SseEvent): CalmonStreamEvent | null {
  const raw = event.data.trim();
  if (!raw) return null;
  if (raw === '[DONE]') return { type: 'done' };

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Frame não-JSON: ignora em vez de derrubar a thread inteira.
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : (event.event ?? '');

  switch (type) {
    case 'token': {
      const reasoningDelta = readString(
        record,
        'reasoning_content',
        'reasoning_chunk',
        'thinking'
      );
      if (reasoningDelta) return { type: 'reasoning', delta: reasoningDelta };
      const delta = readString(record, 'chunk', 'text', 'content', 'delta');
      if (!delta) return null;
      const isReasoning =
        record.reasoning === true || record.kind === 'reasoning' || record.channel === 'reasoning';
      return isReasoning ? { type: 'reasoning', delta } : { type: 'text', delta };
    }
    case 'reasoning':
    case 'thinking': {
      const delta = readString(
        record,
        'chunk',
        'reasoning',
        'reasoning_content',
        'text',
        'content',
        'delta'
      );
      return delta ? { type: 'reasoning', delta } : null;
    }
    case 'error': {
      const message =
        readString(record, 'error', 'message', 'detail') || 'Erro no streaming do assistente.';
      const code = typeof record.code === 'string' && record.code ? record.code : undefined;
      return code ? { type: 'error', message, code } : { type: 'error', message };
    }
    case 'run_step': {
      const step = parseToolStep(record);
      return step ? { type: 'tool', step } : null;
    }
    case 'done':
    case 'final': {
      const finalSummary = readString(record, 'final_summary', 'text');
      const reasoning =
        typeof record.reasoning === 'string' && record.reasoning ? record.reasoning : '';
      return {
        type: 'done',
        ...(finalSummary ? { finalSummary } : {}),
        ...(reasoning ? { reasoning } : {}),
      };
    }
    default:
      return null;
  }
}
