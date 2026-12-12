/**
 * Ativação determinística de skills (disclosure progressivo).
 *
 * Decide, sem chamada extra de LLM, quais skills do pacote do agente entram no
 * prompt naquela mensagem. O mesmo módulo serve o runtime de agentes e o Maestro
 * para evitar duas lógicas de seleção.
 *
 * Regras (plano de pacotes de agente, §4.5):
 * - normaliza acentos, caixa e stopwords do pt-BR;
 * - `explicitSlug` vence com score 1,0;
 * - score = 0,6 × sobreposição de termos + 0,4 × bônus de keywords;
 * - ativa no máximo `maxActive` (padrão 2) skills com score ≥ 0,35;
 * - termos genéricos ("dados", "sistema", "ajuda") nunca ativam sozinhos.
 */

export interface SkillCandidate {
  slug: string;
  name: string;
  description: string;
  when_to_use?: string;
  keywords?: string[];
}

export interface SkillActivationInput {
  prompt: string;
  explicitSlug?: string | null;
  skills: SkillCandidate[];
  maxActive?: number;
  minScore?: number;
}

export interface ActivatedSkill {
  slug: string;
  score: number;
  reason: 'explicit' | 'match';
}

export interface SkillActivationResult {
  active: ActivatedSkill[];
  suppressed: Array<{ slug: string; score: number }>;
}

export const DEFAULT_ACTIVATION_MIN_SCORE = 0.35;
export const DEFAULT_MAX_ACTIVE_SKILLS = 2;

const PT_BR_STOPWORDS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas', 'de', 'da', 'do', 'das', 'dos',
  'em', 'na', 'no', 'nas', 'nos', 'por', 'pelo', 'pela', 'pelos', 'pelas', 'com', 'sem',
  'para', 'pra', 'que', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'sobre',
  'ao', 'aos', 'e', 'ou', 'mas', 'se', 'ja', 'nao', 'sim', 'meu', 'minha', 'meus', 'minhas',
  'seu', 'sua', 'seus', 'suas', 'este', 'esta', 'esse', 'essa', 'isso', 'aquele', 'aquela',
  'eu', 'voce', 'ele', 'ela', 'nos', 'voces', 'eles', 'elas', 'sou', 'esta', 'estou',
  'ser', 'ter', 'fazer', 'faz', 'faco', 'quero', 'preciso', 'gostaria', 'pode', 'poderia',
  'mais', 'menos', 'muito', 'pouco', 'tambem', 'ate', 'depois', 'antes', 'agora', 'hoje',
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'you', 'your', 'are', 'was',
]);

/** Termos que nunca ativam uma skill sozinhos. */
const GENERIC_TERMS = new Set([
  'dados', 'sistema', 'ajuda', 'ajudar', 'coisa', 'coisas', 'problema', 'duvida',
  'informacao', 'informacoes', 'conteudo', 'exemplo', 'favor', 'obrigado',
  'arquivo', 'arquivos', 'texto', 'tela', 'app', 'api', 'geral',
]);

/** Minúsculas, sem acentos, só letras e números separados por espaço. */
export function normalizeForMatch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tokens úteis para casar prompt e skill. */
export function tokenizeForMatch(text: string): string[] {
  const tokens = normalizeForMatch(text)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length >= 3)
    .filter((token) => !PT_BR_STOPWORDS.has(token) && !GENERIC_TERMS.has(token));
  return Array.from(new Set(tokens));
}

function skillTokens(skill: SkillCandidate): Set<string> {
  const parts = [skill.name, skill.description, skill.when_to_use || '', ...(skill.keywords || [])];
  return new Set(tokenizeForMatch(parts.join(' ')));
}

function keywordHits(promptTokens: Set<string>, skill: SkillCandidate): number {
  const keywords = (skill.keywords || [])
    .flatMap((keyword) => tokenizeForMatch(keyword))
    .filter(Boolean);
  if (keywords.length === 0) return 0;
  const matched = new Set(keywords.filter((keyword) => promptTokens.has(keyword)));
  return matched.size / new Set(keywords).size;
}

/**
 * Compara dois tokens aceitando variação de plural/gênero ("receita" ~ "receitas").
 * Exige radical de pelo menos 5 caracteres para evitar falso positivo.
 */
export function tokensMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 5 && longer.startsWith(shorter) && longer.length - shorter.length <= 2;
}

/** Score determinístico de 0 a 1 para uma skill contra um prompt. */
export function scoreSkillForPrompt(prompt: string, skill: SkillCandidate): number {
  const promptTokens = new Set(tokenizeForMatch(prompt));
  if (promptTokens.size === 0) return 0;

  const candidates = skillTokens(skill);
  if (candidates.size === 0) return 0;

  const candidateList = Array.from(candidates);
  const matched = Array.from(promptTokens).filter(
    (token) => candidates.has(token) || candidateList.some((candidate) => tokensMatch(token, candidate))
  ).length;
  if (matched === 0) return 0;

  const overlap = Math.min(1, matched / Math.min(promptTokens.size, 8));
  const bonus = keywordHits(promptTokens, skill);
  return Math.round((0.6 * overlap + 0.4 * bonus) * 1000) / 1000;
}

/** Escolhe as skills ativas da mensagem. Função pura e sem I/O. */
export function activateSkills(input: SkillActivationInput): SkillActivationResult {
  const skills = Array.isArray(input.skills) ? input.skills.filter((skill) => skill && skill.slug) : [];
  const maxActive = Math.max(1, Math.min(5, Number(input.maxActive ?? DEFAULT_MAX_ACTIVE_SKILLS) || DEFAULT_MAX_ACTIVE_SKILLS));
  const minScore = Number.isFinite(input.minScore) ? Number(input.minScore) : DEFAULT_ACTIVATION_MIN_SCORE;
  const explicit = String(input.explicitSlug || '').trim().toLowerCase();

  if (skills.length === 0) return { active: [], suppressed: [] };

  const explicitSkill = explicit ? skills.find((skill) => skill.slug.toLowerCase() === explicit) : undefined;
  if (explicitSkill) {
    const others = skills
      .filter((skill) => skill !== explicitSkill)
      .map((skill) => ({ slug: skill.slug, score: scoreSkillForPrompt(input.prompt, skill) }))
      .sort((a, b) => b.score - a.score);
    return {
      active: [{ slug: explicitSkill.slug, score: 1, reason: 'explicit' }],
      suppressed: others,
    };
  }

  const scored = skills
    .map((skill) => ({
      slug: skill.slug,
      score: scoreSkillForPrompt(input.prompt, skill),
      specificity: String(skill.when_to_use || skill.description || '').length,
    }))
    .sort((a, b) => b.score - a.score || b.specificity - a.specificity || a.slug.localeCompare(b.slug));

  const active: ActivatedSkill[] = [];
  const suppressed: Array<{ slug: string; score: number }> = [];
  for (const item of scored) {
    if (active.length < maxActive && item.score >= minScore) {
      active.push({ slug: item.slug, score: item.score, reason: 'match' });
    } else {
      suppressed.push({ slug: item.slug, score: item.score });
    }
  }

  return { active, suppressed };
}
