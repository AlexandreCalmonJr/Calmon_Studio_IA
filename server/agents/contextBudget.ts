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

/**
 * Fonte única dos limites de contexto (caracteres).
 *
 * Tokens são ESTIMADOS (~4 caracteres/token): o provedor não informa o total
 * antes da chamada. `maxTurnChars` é o teto agregado por turno e cobre o
 * `systemInstruction` (persona + pacote SOUL/MEMORY/SKILL + skills ativas +
 * memórias) somado ao histórico. O prompt atual e a resposta entram no
 * orçamento de execução do stream (`IterationBudget`), não neste teto.
 *
 * `agentPackagePrompt` e `agentRuntime` importam daqui: o mesmo artefato tem
 * o mesmo limite em qualquer caminho (chat, agentes, playground).
 */
const MAX_TURN_TOKENS = 9_000;

export const AGENT_CONTEXT_LIMITS = {
  /** Teto agregado por turno (systemInstruction + histórico), em tokens estimados. */
  maxTurnTokens: MAX_TURN_TOKENS,
  /** Mesmo teto em caracteres (a estimativa é a única medida disponível). */
  maxTurnChars: MAX_TURN_TOKENS * 4,
  historyMaxTurns: 12,
  historyMaxChars: 9_000,
  systemPromptChars: 4_000,
  missionChars: 1_000,
  soulChars: 1_800,
  memoryChars: 1_200,
  skillIndexChars: 600,
  skillEssentialsChars: 1_200,
  skillBodyChars: 4_000,
  referencesIndexChars: 600,
  directivesChars: 900,
  projectRulesChars: 1_400,
  activeSkillChars: 600,
  agentMemoryChars: 260,
  agentMemoriesMax: 6,
  brainMemoryChars: 280,
  brainMemoriesMax: 6,
  contextSetChars: 320,
  contextSetsMax: 2,
  projectDescriptionChars: 500,
  projectMemoryChars: 400,
  projectMemoriesMax: 4,
  noteChars: 600,
} as const;

export interface BudgetedSection {
  id: string;
  content: string;
  /** Maior = mais importante. Seções de menor prioridade são cortadas primeiro. */
  priority: number;
  /** Mínimo preservado ao truncar; 0 permite remover a seção. */
  minChars?: number;
}

export interface ContextBudgetResult {
  sections: BudgetedSection[];
  /** Tamanho real do texto final (`sections.join('\n\n')`). */
  totalChars: number;
  dropped: string[];
  truncated: string[];
}

const SECTION_SEPARATOR_CHARS = 2;
const TRUNCATION_NOTE = '\n…[seção truncada pelo orçamento de contexto]';
const MIN_USEFUL_FRAGMENT = 80;

/** Marcador único de corte de seção, compartilhado por pacote e runtime. */
export const CONTEXT_TRUNCATION_NOTE = '…[trecho truncado pelo orçamento de contexto]';

/** Corte determinístico: reserva o marcador dentro do próprio limite. */
export function truncateSection(
  text: string,
  maxChars: number,
  note = CONTEXT_TRUNCATION_NOTE
): string {
  const clean = String(text || '').trim();
  if (maxChars <= 0 || clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - note.length)).trimEnd()}${note}`;
}

/**
 * Ajusta seções a um teto de caracteres de forma determinística:
 *
 *  1. menor `priority` primeiro; empate resolve pela seção mais ao final;
 *  2. trunca até o `minChars` da seção (com marcador) ou remove quando o
 *     restante útil for menor que 80 caracteres;
 *  3. repete até caber ou até nenhuma seção poder encolher.
 *
 * A ordem relativa das seções que sobram é preservada.
 */
export function fitSectionsToBudget(
  input: BudgetedSection[],
  maxChars: number
): ContextBudgetResult {
  const max = Math.max(0, Math.floor(Number(maxChars) || 0));
  const items = (Array.isArray(input) ? input : []).map((section, index) => ({
    id: String(section?.id || `section_${index}`),
    content: String(section?.content || ''),
    priority: Number(section?.priority ?? 0),
    minChars: Math.max(0, Math.floor(Number(section?.minChars ?? 0))),
    index,
  }));
  const dropped = new Set<string>();
  const truncated = new Set<string>();
  const effectiveLength = () =>
    items.reduce(
      (total, item) =>
        total + (item.content ? item.content.length + SECTION_SEPARATOR_CHARS : 0),
      0
    );

  let used = effectiveLength();
  while (used > max) {
    const candidates = items
      .filter((item) => item.content.length > item.minChars)
      .sort((a, b) => a.priority - b.priority || b.index - a.index);
    if (candidates.length === 0) break;

    const target = candidates[0];
    const overflow = used - max;
    const floor = target.minChars;
    const desired = Math.max(floor, target.content.length - overflow);

    if (desired <= 0 || (floor === 0 && desired < MIN_USEFUL_FRAGMENT)) {
      target.content = '';
      dropped.add(target.id);
    } else if (desired < target.content.length) {
      const note = desired > TRUNCATION_NOTE.length ? TRUNCATION_NOTE : '';
      const body = target.content.slice(0, Math.max(0, desired - note.length)).trimEnd();
      target.content = `${body}${note}`;
      truncated.add(target.id);
    } else {
      // Nada mais a reduzir sem violar o mínimo: evita laço infinito.
      target.minChars = target.content.length;
      continue;
    }
    used = effectiveLength();
  }

  const sections = items
    .filter((item) => item.content)
    .map((item) => ({
      id: item.id,
      content: item.content,
      priority: item.priority,
      minChars: item.minChars,
    }));
  return {
    sections,
    totalChars: sections.map((section) => section.content).join('\n\n').length,
    dropped: items.filter((item) => dropped.has(item.id)).map((item) => item.id),
    truncated: items.filter((item) => truncated.has(item.id)).map((item) => item.id),
  };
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
