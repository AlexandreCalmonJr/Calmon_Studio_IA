/**
 * Compressão de contexto em 2 estágios (padrão Manus/Hermes):
 *
 *  1. Truncamento zero-cost de mensagens antigas grandes (referenciando que
 *     foram cortadas) sem tocar nos turnos recentes.
 *  2. Sliding-window com âncoras: mantém o início da conversa e os turnos mais
 *     recentes, substituindo o miolo por um resumo estrutural curto.
 *
 * Prefixos estáveis: esta função nunca injeta timestamps/IDs no início do
 * contexto, preservando acertos de KV-Cache / Prompt Caching.
 */

export interface ContextTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompactHistoryOptions {
  /** Orçamento aproximado total do histórico (tokens estimados). */
  maxTokens?: number;
  /** Quantidade de turnos recentes sempre preservados. */
  keepRecentTurns?: number;
  /** Quantidade de turnos iniciais sempre preservados (âncora). */
  anchorTurns?: number;
  /** Tamanho máximo de cada mensagem preservada (caracteres). */
  maxCharsPerMessage?: number;
}

export interface CompactHistoryResult<T extends ContextTurn> {
  history: T[];
  omittedTurns: number;
  compacted: boolean;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
}

/** Estimativa barata e estável de tokens (~4 caracteres por token). */
export function estimateTokens(text: string | null | undefined): number {
  return Math.ceil(String(text || '').length / 4);
}

export function estimateHistoryTokens(history: ContextTurn[] | null | undefined): number {
  if (!Array.isArray(history)) return 0;
  return history.reduce((acc, turn) => acc + estimateTokens(turn?.content || ''), 0);
}

export function truncateMessageContent(content: string, maxChars: number): string {
  const text = String(content || '');
  if (maxChars <= 0 || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… [conteúdo antigo truncado para preservar o orçamento de contexto]`;
}

function buildOmissionSummary(omitted: number, first?: ContextTurn, last?: ContextTurn): string {
  const range =
    first && last
      ? ` De "${String(first.content || '').slice(0, 60).trim()}…" até "…${String(last.content || '')
          .slice(-60)
          .trim()}".`
      : '';
  return `[Contexto compactado: ${omitted} turno(s) intermediário(s) omitido(s) para manter o orçamento de tokens.${range}]`;
}

/**
 * Aplica truncamento de mensagens grandes e, se necessário, sliding-window
 * com âncoras. A história retornada preserva a ordem cronológica e nunca
 * começa com um turno sintético (o resumo é inserido como `assistant`).
 */
export function compactHistory<T extends ContextTurn>(
  history: T[] | null | undefined,
  options: CompactHistoryOptions = {}
): CompactHistoryResult<T> {
  const source = Array.isArray(history) ? history.filter((t) => t && t.content) : [];
  const maxTokens = Math.max(256, Number(options.maxTokens ?? 6_000));
  const keepRecentTurns = Math.max(1, Number(options.keepRecentTurns ?? 8));
  const anchorTurns = Math.max(0, Number(options.anchorTurns ?? 2));
  const maxCharsPerMessage = Math.max(200, Number(options.maxCharsPerMessage ?? 6_000));

  const before = estimateHistoryTokens(source);
  if (source.length === 0) {
    return {
      history: [],
      omittedTurns: 0,
      compacted: false,
      estimatedTokensBefore: 0,
      estimatedTokensAfter: 0,
    };
  }

  // Estágio 1: truncamento de mensagens antigas gigantes (fora da janela recente).
  const recentStart = Math.max(0, source.length - keepRecentTurns);
  const stage1 = source.map((turn, index) =>
    index < recentStart
      ? { ...turn, content: truncateMessageContent(turn.content, Math.min(maxCharsPerMessage, 2_000)) }
      : turn
  );
  const stage1Tokens = estimateHistoryTokens(stage1);
  if (stage1Tokens <= maxTokens || source.length <= keepRecentTurns + anchorTurns) {
    return {
      history: stage1,
      omittedTurns: 0,
      compacted: stage1Tokens !== before,
      estimatedTokensBefore: before,
      estimatedTokensAfter: stage1Tokens,
    };
  }

  // Estágio 2: mantém âncoras iniciais + janela recente, resume o miolo.
  const head = stage1.slice(0, anchorTurns);
  const tail = stage1.slice(recentStart);
  const middle = stage1.slice(anchorTurns, recentStart);
  const summary: T = {
    role: 'assistant',
    content: buildOmissionSummary(middle.length, middle[0], middle[middle.length - 1]),
  } as T;

  const compactedHistory = [...head, summary, ...tail];
  return {
    history: compactedHistory,
    omittedTurns: middle.length,
    compacted: true,
    estimatedTokensBefore: before,
    estimatedTokensAfter: estimateHistoryTokens(compactedHistory),
  };
}

/**
 * Recitação de progresso (anti lost-in-the-middle): bloco curto colocado ao
 * final do contexto em tarefas longas para reforçar o objetivo atual.
 */
export function buildProgressRecitation(input: {
  objective: string;
  completed?: string[];
  remaining?: string[];
  budgetUsagePercent?: number;
}): string {
  const objective = String(input.objective || '').trim();
  if (!objective) return '';
  const completed = Array.isArray(input.completed) ? input.completed.filter(Boolean).slice(-6) : [];
  const remaining = Array.isArray(input.remaining) ? input.remaining.filter(Boolean).slice(0, 6) : [];
  const usage =
    typeof input.budgetUsagePercent === 'number' && Number.isFinite(input.budgetUsagePercent)
      ? `Orçamento de execução utilizado: ${Math.max(0, Math.round(input.budgetUsagePercent))}%.`
      : '';

  return [
    'RECITAÇÃO DE PROGRESSO (lembrete operacional, não repita ao usuário):',
    `Objetivo atual: ${objective}`,
    completed.length ? `Concluído: ${completed.join(' | ')}` : '',
    remaining.length ? `Pendente: ${remaining.join(' | ')}` : '',
    usage,
    'Mantenha foco no objetivo, evite repetir trabalho já concluído e finalize com a resposta pedida.',
  ]
    .filter(Boolean)
    .join('\n');
}
