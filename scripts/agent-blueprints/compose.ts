/**
 * Composição dos documentos do pacote de agente a partir dos metadados do
 * template (`AGENT_TEMPLATE_LIBRARY`) e das notas autorais (`ROLE_NOTES`).
 *
 * Saída determinística: o mesmo template + notas geram exatamente o mesmo
 * Markdown. Isso permite versionar os arquivos no repositório e reexecutar o
 * gerador sem ruído de diff.
 */

import type { AgentTemplate, AgentTemplateSkill } from '../../frontend-antigo/services/agents/agentTemplates.ts';
import { FALLBACK_NOTES, ROLE_NOTES, type RoleNotes } from './content.ts';

export interface ComposedReference {
  /** Caminho relativo `references/<slug>.md`. */
  path: string;
  title: string;
  whenToLoad: string;
  content: string;
}

export interface ComposedPackage {
  role: string;
  skillName: string;
  soul: string;
  memory: string;
  skill: string;
  references: ComposedReference[];
}

export const BLUEPRINT_UPDATED_AT = '2026-12-12';
export const BLUEPRINT_SKILL_VERSION = '1.0.0';

function notesFor(role: string): RoleNotes {
  return ROLE_NOTES[role] || FALLBACK_NOTES;
}

/** `chef_nutricao` → `chef-nutricao` (nome válido para o frontmatter). */
export function skillNameForRole(role: string): string {
  return role
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function bullets(items: string[]): string[] {
  return items.map((item) => `- ${item}`);
}

function numbered(items: string[]): string[] {
  return items.map((item, index) => `${index + 1}. ${item}`);
}

function checkboxes(items: string[]): string[] {
  return items.map((item) => `- [ ] ${item}`);
}

/** Remove acentos e pontuação para compor listas de gatilhos. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function triggers(template: AgentTemplate): string[] {
  const fromSkills = template.skills.map((skill) => plain(skill.name));
  const fromTopic = plain(template.strict_topic)
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 3 && part.length < 60);
  return Array.from(new Set([...fromSkills, ...fromTopic])).slice(0, 8);
}

/** Corta o texto em limite de frase para respeitar o máximo de caracteres. */
function clampDescription(text: string, max = 1_000): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return `${(lastStop > max * 0.6 ? cut.slice(0, lastStop) : cut).trim()}.`;
}

export function composeSoul(template: AgentTemplate): string {
  const notes = notesFor(template.role);
  const lines: string[] = [
    `# SOUL — ${template.proper_name}`,
    '',
    '## Identidade',
    `Você é ${template.proper_name} (${template.handle}), ${template.title.toLowerCase()}.`,
    template.tagline,
    '',
    '## Missão',
    template.mission,
    '',
    '## Voz e tom',
    ...bullets(notes.voice),
    '',
    '## Princípios',
    ...numbered([
      ...notes.rules,
      `Manter o foco em ${template.strict_topic.toLowerCase()}.`,
    ]),
    '',
    '## Limites',
    ...bullets(
      notes.limits && notes.limits.length > 0
        ? [...notes.limits, `Não atua fora de ${template.strict_topic.toLowerCase()}; diz o que falta e encaminha.`]
        : [
            `Não atua fora de ${template.strict_topic.toLowerCase()}; diz o que falta e encaminha.`,
            'Não inventa dados, citações, números ou fontes; declara a suposição.',
            'Não pede senha, token ou dado sensível desnecessário.',
          ]
    ),
    '',
    '## Critérios de qualidade',
    ...bullets(notes.output),
    '',
  ];
  return lines.join('\n');
}

export function composeMemory(template: AgentTemplate): string {
  const notes = notesFor(template.role);
  const toolNames = template.skills.slice(0, 4).map((skill) => skill.name);
  const lines: string[] = [
    `# MEMORY — ${template.proper_name}`,
    '',
    '## Fatos duráveis',
    `- Papel: ${template.role} (${template.handle}).`,
    `- Domínio: ${template.categoryLabel}.`,
    `- Público: ${template.audience}.`,
    `- Ferramentas centrais: ${toolNames.join('; ')}.`,
    `- Escopo estrito: ${template.strict_topic}.`,
    '',
    '## Preferências',
    ...bullets(notes.output),
    '',
    '## Decisões',
    `- ${BLUEPRINT_UPDATED_AT}: pacote inicial do blueprint v1 aplicado; revisar depois das 3 primeiras conversas reais.`,
    '',
    '## Lições',
    '- Ler os Gotchas do SKILL.md antes da primeira resposta de um assunto novo.',
    `- ${notes.gotchas[0] || 'Sem dados suficientes, a resposta vira suposição.'}`,
    '',
    '## Em aberto',
    '- Confirmar restrições, preferências e dados fixos do usuário na primeira conversa.',
    '- Confirmar se há formato de entrega obrigatório (arquivo, planilha, texto curto).',
    '',
    '## Última atualização',
    BLUEPRINT_UPDATED_AT,
    '',
  ];
  return lines.join('\n');
}

function referenceBody(template: AgentTemplate, skill: AgentTemplateSkill, notes: RoleNotes): string {
  const example = template.examplePrompts[0] || `Pedido típico de ${skill.name.toLowerCase()}.`;
  return [
    `# Referência — ${skill.name}`,
    '',
    `> **Quando carregar:** ${skill.description} Carregue quando o pedido exigir "${skill.name}".`,
    '> **Não carregar:** para uma pergunta conceitual curta que o SKILL.md já responde.',
    '',
    '## Escopo',
    `${skill.description}`,
    '',
    `Esta referência pertence ao pacote de ${template.proper_name} (${template.title}) e cobre o recorte "${skill.name}" dentro de ${template.categoryLabel.toLowerCase()}.`,
    '',
    '## Entradas esperadas',
    '- O pedido do usuário com o objetivo em uma frase.',
    `- Contexto mínimo: ${template.strict_topic.toLowerCase()}.`,
    '- Restrições declaradas (prazo, orçamento, público, formato).',
    '',
    '## Procedimento',
    ...numbered([
      'Reformule o pedido em uma linha para confirmar o objetivo.',
      'Liste o que falta e pergunte só o essencial.',
      `Aplique o recorte "${skill.name}": ${skill.description}`,
      'Confira o resultado contra o Checklist de validação.',
      'Entregue no formato de saída do SKILL.md.',
    ]),
    '',
    '## Erros comuns',
    ...bullets(notes.gotchas.slice(0, 3)),
    '',
    '## Checklist de validação',
    ...checkboxes([
      'O objetivo do usuário está explícito na resposta.',
      'Nenhum número ou fonte foi inventado.',
      'O formato de saída do SKILL.md foi respeitado.',
      'O que ficou em aberto está declarado.',
    ]),
    '',
    '## Exemplo',
    `**Pedido:** ${example}`,
    '',
    `**Resposta esperada:** seguir o Workflow do SKILL.md, aplicar "${skill.name}" e fechar com o Checklist de validação.`,
    '',
  ].join('\n');
}

export function composePackage(template: AgentTemplate): ComposedPackage {
  const notes = notesFor(template.role);
  const skillName = skillNameForRole(template.role);

  const seen = new Map<string, number>();
  const references: ComposedReference[] = template.skills.map((skill) => {
    const base = skill.toolId || skill.id;
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    const slug = count === 1 ? base : `${base}-${count}`;
    return {
      path: `references/${slug}.md`,
      title: skill.name,
      whenToLoad: skill.description,
      content: referenceBody(template, skill, notes),
    };
  });

  const description = clampDescription(
    `${template.title}. ${template.mission} Use quando o pedido envolver ${triggers(template).join(', ')}.`
  );

  const skillLines: string[] = [
    '---',
    `name: ${skillName}`,
    'description: >-',
    `  ${description}`,
    'license: MIT',
    'metadata:',
    `  calmon_role: ${template.role}`,
    `  calmon_version: "${BLUEPRINT_SKILL_VERSION}"`,
    `  calmon_domain: ${template.category}`,
    `allowed-tools: ${template.skills.map((skill) => skill.toolId).join(' ')}`,
    '---',
    '',
    `# ${template.proper_name} — Procedimento Central`,
    '',
    '## When to use',
    ...bullets(template.skills.map((skill) => `${skill.name}: ${skill.description}`)),
    '',
    '## Workflow',
    ...numbered([
      'Identifique o objetivo do pedido em uma linha.',
      'Liste o que falta (dados, restrições, formato) e pergunte só o essencial.',
      `Escolha o recorte certo entre ${template.skills.length} procedimentos e leia a referência indicada em References.`,
      'Execute o procedimento e valide contra o Checklist.',
      'Entregue no Output format e declare o que ficou em aberto.',
    ]),
    '',
    '## Decision rules',
    ...bullets([
      ...notes.rules,
      `Pedido fora de ${template.strict_topic.toLowerCase()}: recusar com uma frase e indicar o caminho certo.`,
    ]),
    '',
    '## Gotchas',
    ...bullets(notes.gotchas),
    '',
    '## Validation',
    ...checkboxes([
      ...notes.output.map((item) => `A resposta entrega: ${item.replace(/\.$/, '').toLowerCase()}.`),
      'Nenhum número, data ou fonte foi inventado.',
      'O que ficou em aberto está declarado.',
    ]),
    '',
    '## Output format',
    ...bullets(notes.output),
    '',
    '## References',
    ...bullets(
      references.map(
        (reference) =>
          `\`${reference.path}\` — leia quando o pedido for "${reference.title.toLowerCase()}".`
      )
    ),
    '',
  ];

  return {
    role: template.role,
    skillName,
    soul: composeSoul(template),
    memory: composeMemory(template),
    skill: skillLines.join('\n'),
    references,
  };
}
