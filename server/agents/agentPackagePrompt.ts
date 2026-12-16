/**
 * Montagem das seções do pacote de agente para o prompt (disclosure progressivo).
 *
 * Nível 0 (sempre): SOUL, MEMORY priorizada, índice de skills e trecho essencial
 * do SKILL.md. Nível 1 (sob demanda): corpo completo do SKILL.md quando a
 * ativação determinística escolhe ao menos uma skill. Nível 2 (ferramenta):
 * referências lidas por `read_agent_reference`.
 *
 * O módulo é puro: recebe o conteúdo já carregado e devolve seções prontas.
 */

import { AGENT_CONTEXT_LIMITS, estimateTokens, truncateSection } from './contextBudget.ts';
import { extractSkillSections, parseSkillPackage } from './skillPackage.ts';
import {
  activateSkills,
  DEFAULT_MAX_ACTIVE_SKILLS,
  type ActivatedSkill,
  type SkillCandidate,
} from './skillActivation.ts';

export interface AgentPackageReferenceInput {
  path: string;
  title: string;
  when_to_load: string;
}

export interface AgentPackagePromptInput {
  prompt: string;
  soul_markdown?: string | null;
  memory_markdown?: string | null;
  skill_markdown?: string | null;
  references?: AgentPackageReferenceInput[];
  skills?: SkillCandidate[];
  explicitSlug?: string | null;
  maxActiveSkills?: number;
}

export interface AgentPackagePromptResult {
  sections: string[];
  activated: ActivatedSkill[];
  referencesAvailable: AgentPackageReferenceInput[];
  tokensEstimated: number;
}

/**
 * Visão do pacote sobre a fonte única `AGENT_CONTEXT_LIMITS`. Mantida como
 * alias nomeado para os consumidores históricos; não redefine valores.
 */
export const AGENT_PACKAGE_LIMITS = {
  soulChars: AGENT_CONTEXT_LIMITS.soulChars,
  memoryChars: AGENT_CONTEXT_LIMITS.memoryChars,
  skillIndexChars: AGENT_CONTEXT_LIMITS.skillIndexChars,
  skillEssentialsChars: AGENT_CONTEXT_LIMITS.skillEssentialsChars,
  skillBodyChars: AGENT_CONTEXT_LIMITS.skillBodyChars,
  referencesIndexChars: AGENT_CONTEXT_LIMITS.referencesIndexChars,
  maxActiveSkills: DEFAULT_MAX_ACTIVE_SKILLS,
} as const;

const MEMORY_PRIORITY = ['fatos duraveis', 'preferencias'];

function truncate(text: string, maxChars: number, note?: string): string {
  return truncateSection(text, maxChars, note);
}

function memorySections(memory: string): Array<{ title: string; body: string }> {
  const blocks = String(memory || '')
    .split(/^##\s+/m)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks.map((block) => {
    const [firstLine, ...rest] = block.split('\n');
    return { title: firstLine.trim(), body: rest.join('\n').trim() };
  });
}

/** Mantém as seções prioritárias da memória e corta o excedente no orçamento. */
export function selectMemoryForPrompt(memory: string, maxChars = AGENT_PACKAGE_LIMITS.memoryChars): string {
  const clean = String(memory || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  // Sem seções `##` não há o que priorizar: corta o texto como veio, sem
  // inventar um título que o runtime avulso não teria.
  if (!/^##\s+/m.test(clean)) return truncate(clean, maxChars);

  const blocks = memorySections(clean);
  if (blocks.length === 0) return truncate(clean, maxChars);

  const normalized = (title: string): string =>
    title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const ordered = [...blocks].sort((a, b) => {
    const aRank = MEMORY_PRIORITY.findIndex((entry) => normalized(a.title).startsWith(entry));
    const bRank = MEMORY_PRIORITY.findIndex((entry) => normalized(b.title).startsWith(entry));
    const rankA = aRank === -1 ? MEMORY_PRIORITY.length : aRank;
    const rankB = bRank === -1 ? MEMORY_PRIORITY.length : bRank;
    return rankA - rankB;
  });

  const kept: string[] = [];
  let used = 0;
  for (const block of ordered) {
    const text = `## ${block.title}\n${block.body}`.trim();
    if (used + text.length > maxChars) {
      const room = maxChars - used;
      if (room > 120) kept.push(truncate(text, room));
      break;
    }
    kept.push(text);
    used += text.length + 2;
  }
  return kept.join('\n\n');
}

/** Lista compacta `slug — descrição` para o índice sempre visível. */
export function buildSkillIndex(skills: SkillCandidate[], maxChars = AGENT_PACKAGE_LIMITS.skillIndexChars): string {
  const lines: string[] = [];
  let used = 0;
  for (const skill of skills) {
    const line = `- ${skill.slug}: ${String(skill.description || skill.name || '').replace(/\s+/g, ' ').trim()}`;
    if (used + line.length > maxChars && lines.length > 0) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/** Converte o corpo do SKILL.md e as referências em candidatos de ativação. */
export function derivePackageSkills(input: {
  skillMarkdown: string;
  references?: AgentPackageReferenceInput[];
}): SkillCandidate[] {
  const { body } = parseSkillPackage(input.skillMarkdown || '');
  const references = Array.isArray(input.references) ? input.references : [];
  if (references.length > 0) {
    return references.map((reference) => ({
      slug: reference.path.replace(/^references\//, '').replace(/\.md$/, ''),
      name: reference.title || reference.path,
      description: reference.when_to_load || reference.title || reference.path,
      when_to_use: reference.when_to_load || '',
      keywords: [reference.title, reference.path.replace(/^references\//, '').replace(/\.md$/, '').replace(/[-_]/g, ' ')]
        .filter(Boolean),
    }));
  }

  const lines = body.match(/^-\s+`references\/[^`]+`[^\n]*$/gm) || [];
  return lines.map((line) => {
    const pathMatch = line.match(/`(references\/[^`]+)`/);
    const path = pathMatch ? pathMatch[1] : '';
    const slug = path.replace(/^references\//, '').replace(/\.md$/, '');
    const condition = line.replace(/^-\s+/, '').replace(/`[^`]*`/, '').replace(/^[—–-]\s*/, '').trim();
    return {
      slug,
      name: slug.replace(/[-_]/g, ' '),
      description: condition || slug,
      when_to_use: condition,
    };
  });
}

/** Monta as seções do pacote para o system instruction. */
export function buildAgentPackagePrompt(input: AgentPackagePromptInput): AgentPackagePromptResult {
  const sections: string[] = [];
  const soul = truncate(input.soul_markdown || '', AGENT_PACKAGE_LIMITS.soulChars);
  const memory = selectMemoryForPrompt(input.memory_markdown || '');
  const skillMarkdown = String(input.skill_markdown || '');
  const references = Array.isArray(input.references) ? input.references : [];
  const skills = Array.isArray(input.skills) && input.skills.length > 0
    ? input.skills
    : derivePackageSkills({ skillMarkdown, references });
  const activation = activateSkills({
    prompt: input.prompt,
    explicitSlug: input.explicitSlug,
    skills,
    maxActive: input.maxActiveSkills ?? AGENT_PACKAGE_LIMITS.maxActiveSkills,
  });

  if (soul) sections.push(`Identidade do Especialista (SOUL.md):\n${soul}`);
  if (memory) sections.push(`Memória do Especialista (MEMORY.md):\n${memory}`);

  const { body } = parseSkillPackage(skillMarkdown);
  if (body.trim()) {
    if (activation.active.length > 0) {
      const fullBody = truncate(body, AGENT_PACKAGE_LIMITS.skillBodyChars);
      const names = activation.active.map((item) => item.slug).join(', ');
      sections.push(
        `Procedimento Central (SKILL.md — skills ativadas: ${names}):\n${fullBody}`
      );
      if (references.length > 0) {
        const paths = activation.active
          .map((item) => references.find((reference) => reference.path.endsWith(`${item.slug}.md`)))
          .filter((reference): reference is AgentPackageReferenceInput => Boolean(reference))
          .map((reference) => `${reference.path} (${reference.title})`);
        if (paths.length > 0) {
          sections.push(
            `Leia com read_agent_reference antes de responder: ${paths.join('; ')}.`
          );
        }
      }
    } else {
      const essentials = extractSkillSections(skillMarkdown, ['When to use', 'Decision rules']);
      const text = truncate(essentials, AGENT_PACKAGE_LIMITS.skillEssentialsChars);
      if (text) sections.push(`Procedimento Central (SKILL.md — trecho essencial):\n${text}`);
    }
  }

  if (references.length > 0) {
    const index = references
      .map((reference) => `- ${reference.path} — ${reference.title}: ${reference.when_to_load}`)
      .join('\n');
    sections.push(
      `Referências do Pacote (só leia com a ferramenta read_agent_reference, quando a condição se aplicar):\n${truncate(
        index,
        AGENT_PACKAGE_LIMITS.referencesIndexChars
      )}`
    );
  }

  const skillIndex = buildSkillIndex(skills);
  if (skillIndex && activation.active.length === 0) {
    sections.push(`Índice de Skills do Especialista:\n${skillIndex}`);
  }

  const joined = sections.join('\n\n');

  return {
    sections,
    activated: activation.active,
    referencesAvailable: references,
    tokensEstimated: estimateTokens(joined),
  };
}
