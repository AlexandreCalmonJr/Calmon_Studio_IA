import type { ThreadAssistantMessagePart, ToolCallMessagePart } from '@assistant-ui/react';
import type { CalmonApprovalRequest, CalmonToolStatus, CalmonToolStep } from './calmonStreamEvents';

/** Texto exibido quando a ferramenta termina sem resumo de saída. */
const TOOL_FALLBACK_RESULT: Record<Exclude<CalmonToolStatus, 'running'>, string> = {
  complete: '',
  error: 'Falha na execução.',
  incomplete: 'Passo não executado.',
};

/** Resultado de um passo que o stream encerrou sem liquidar. */
export const INTERRUPTED_TOOL_RESULT = 'Execução interrompida antes de concluir.';

/** Metadado de aprovação carregado no `artifact` do tool-call. */
export interface CalmonApprovalArtifact extends CalmonApprovalRequest {
  kind: 'calmon-approval';
}

/** Lê o `artifact` do part quando ele é uma aprovação do Calmon. */
export function readApprovalArtifact(artifact: unknown): CalmonApprovalArtifact | null {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return null;
  const record = artifact as Record<string, unknown>;
  if (record.kind !== 'calmon-approval') return null;
  const approvalId = typeof record.approvalId === 'string' ? record.approvalId : '';
  if (!approvalId) return null;
  return {
    kind: 'calmon-approval',
    approvalId,
    ...(typeof record.risk === 'string' && record.risk ? { risk: record.risk } : {}),
    ...(typeof record.toolKind === 'string' && record.toolKind ? { toolKind: record.toolKind } : {}),
  };
}

/**
 * Converte um passo durável do backend em `tool-call` do assistant-ui.
 * Em execução o part fica sem `result`: o runtime deriva o status `running`
 * da mensagem e o `ToolCard` mostra "executando…". Aprovação pendente viaja no
 * `artifact` (preservado pelo runtime) sem pausar a thread em requires-action.
 */
export function toToolCallPart(step: CalmonToolStep): ToolCallMessagePart {
  const result =
    step.status === 'running'
      ? undefined
      : step.outputSummary || TOOL_FALLBACK_RESULT[step.status];
  return {
    type: 'tool-call',
    toolCallId: step.id,
    toolName: step.title,
    args: {},
    argsText: step.inputSummary,
    ...(result !== undefined ? { result } : {}),
    ...(step.status === 'error' ? { isError: true } : {}),
    ...(step.approval
      ? { artifact: { kind: 'calmon-approval', ...step.approval } satisfies CalmonApprovalArtifact }
      : {}),
  };
}

/**
 * Acumulador das partes da mensagem assistente: o runtime recebe sempre o
 * estado completo da resposta.
 *
 * - Texto e raciocínio crescem no último segmento do próprio tipo; um cartão
 *   de ferramenta no meio fecha o segmento atual e o próximo delta nasce
 *   depois dele, preservando a ordem de chegada sem reflow.
 * - Passos de ferramenta são atualizados no lugar por `toolCallId`, então o
 *   mesmo passo vira um único cartão.
 */
export class AssistantPartsBuilder {
  private readonly parts: ThreadAssistantMessagePart[] = [];

  /** Anexa um delta ao segmento corrente ou cria um segmento novo. */
  appendDelta(delta: string, type: 'text' | 'reasoning'): void {
    if (!delta) return;
    const last = this.parts[this.parts.length - 1];
    if (last && last.type === type) {
      this.parts[this.parts.length - 1] = {
        ...last,
        text: last.text + delta,
      } as ThreadAssistantMessagePart;
      return;
    }
    this.parts.push({ type, text: delta } as ThreadAssistantMessagePart);
  }

  /** Insere o cartão do passo ou o atualiza no lugar. */
  upsertTool(step: CalmonToolStep): void {
    const part = toToolCallPart(step);
    const index = this.parts.findIndex(
      (existing) => existing.type === 'tool-call' && existing.toolCallId === step.id
    );
    if (index >= 0) {
      this.parts[index] = part;
    } else {
      this.parts.push(part);
    }
  }

  private textIndexes(): number[] {
    return this.parts.reduce<number[]>((indexes, part, index) => {
      if (part.type === 'text') indexes.push(index);
      return indexes;
    }, []);
  }

  /**
   * Reconcilia o texto com o resumo autoritativo do `done`:
   * - igual ao streamado: nada muda (evita reflow);
   * - resumo estende o streamado (stream cortado): só o sufixo entra no
   *   último segmento, preservando a ordem dos cartões;
   * - divergente com um único segmento: substitui;
   * - divergente com vários segmentos: mantém o stream (não há reescrita
   *   sem quebrar a ordem).
   */
  applyFinalSummary(summary: string): void {
    if (!summary) return;
    const indexes = this.textIndexes();
    const lastIndex = indexes[indexes.length - 1];
    if (lastIndex === undefined) {
      this.parts.push({ type: 'text', text: summary });
      return;
    }
    const streamed = indexes
      .map((index) => {
        const part = this.parts[index];
        return part?.type === 'text' ? part.text : '';
      })
      .join('');
    if (streamed === summary) return;
    if (summary.startsWith(streamed)) {
      const last = this.parts[lastIndex];
      if (last?.type === 'text') {
        this.parts[lastIndex] = { type: 'text', text: last.text + summary.slice(streamed.length) };
      }
      return;
    }
    if (indexes.length === 1) {
      this.parts[lastIndex] = { type: 'text', text: summary };
    }
  }

  /** Raciocínio que só chega no `done` entra na frente, antes da resposta. */
  prependReasoning(reasoning: string): void {
    if (!reasoning || this.parts.some((part) => part.type === 'reasoning')) return;
    this.parts.unshift({ type: 'reasoning', text: reasoning });
  }

  /** Alguma ferramenta ainda sem resultado? */
  hasPendingTools(): boolean {
    return this.parts.some((part) => part.type === 'tool-call' && part.result === undefined);
  }

  /** Partes atuais, prontas para um `yield` intermediário. */
  current(): ThreadAssistantMessagePart[] {
    return [...this.parts];
  }

  /**
   * Estado final: ferramenta sem `result` faria o runtime do assistant-ui
   * pausar a thread em `requires-action`. Um passo que o stream encerrou sem
   * desfecho não vira sucesso vazio: fica explícito como interrompido.
   */
  settled(): ThreadAssistantMessagePart[] {
    if (!this.hasPendingTools()) return this.current();
    return this.parts.map((part) =>
      part.type === 'tool-call' && part.result === undefined
        ? { ...part, result: INTERRUPTED_TOOL_RESULT, isError: true }
        : part
    );
  }
}
