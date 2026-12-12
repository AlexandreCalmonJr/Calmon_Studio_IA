import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_PACKAGE_LIMITS,
  buildAgentPackagePrompt,
  buildSkillIndex,
  derivePackageSkills,
  selectMemoryForPrompt,
} from './agentPackagePrompt.ts';

const SOUL = [
  '# SOUL — Chef Gael',
  '',
  '## Identidade',
  'Você é Chef Gael (@gael), especialista em culinária prática.',
].join('\n');

const MEMORY = [
  '# MEMORY — Chef Gael',
  '',
  '## Em aberto',
  '- Confirmar restrições alimentares.',
  '',
  '## Fatos duráveis',
  '- Cozinha para 2 pessoas e tem forno elétrico.',
  '',
  '## Preferências',
  '- Prefere receitas de até 30 minutos.',
].join('\n');

const SKILL = [
  '---',
  'name: chef-nutricao',
  'description: Receitas práticas. Use quando pedir receita.',
  '---',
  '',
  '# Chef Gael — Procedimento Central',
  '',
  '## When to use',
  '- Receita com ingredientes disponíveis.',
  '',
  '## Workflow',
  '1. Identifique restrições e tempo.',
  '',
  '## Decision rules',
  '- Sem tempo informado, assumir 30 minutos.',
  '',
  '## Gotchas',
  '- Forno varia entre aparelhos.',
  '',
  '## References',
  '- `references/recipe_planner.md` — leia quando o pedido for receita.',
  '- `references/grocery_list_builder.md` — leia quando o pedido for lista de compras.',
].join('\n');

const REFERENCES = [
  { path: 'references/recipe_planner.md', title: 'Receitas com a Geladeira', when_to_load: 'Quando faltar repertório de receitas.' },
  { path: 'references/grocery_list_builder.md', title: 'Lista de Compras', when_to_load: 'Quando o pedido for lista de compras.' },
];

test('monta SOUL, MEMORY e trecho essencial sem ativação', () => {
  const result = buildAgentPackagePrompt({
    prompt: 'Explique o que é juros compostos',
    soul_markdown: SOUL,
    memory_markdown: MEMORY,
    skill_markdown: SKILL,
    references: REFERENCES,
  });

  assert.equal(result.activated.length, 0);
  assert.ok(result.sections[0].startsWith('Identidade do Especialista (SOUL.md)'));
  assert.ok(result.sections[1].startsWith('Memória do Especialista (MEMORY.md)'));
  const skillSection = result.sections.find((section) => section.includes('trecho essencial'));
  assert.ok(skillSection);
  assert.match(skillSection as string, /When to use/);
  assert.match(skillSection as string, /Decision rules/);
  assert.ok(!(skillSection as string).includes('Workflow'));
  assert.ok(result.tokensEstimated > 0);
});

test('ativa skill e injeta o corpo completo do SKILL.md com caminho de referência', () => {
  const result = buildAgentPackagePrompt({
    prompt: 'Preciso de repertório de receitas para o jantar de hoje',
    soul_markdown: SOUL,
    memory_markdown: MEMORY,
    skill_markdown: SKILL,
    references: REFERENCES,
  });

  assert.ok(result.activated.length >= 1);
  const skillSection = result.sections.find((section) => section.includes('skills ativadas'));
  assert.ok(skillSection);
  assert.match(skillSection as string, /Workflow/);
  assert.ok(result.sections.some((section) => section.startsWith('Leia com read_agent_reference')));
});

test('skill explícita força o corpo mesmo com prompt curto', () => {
  const result = buildAgentPackagePrompt({
    prompt: 'oi',
    skill_markdown: SKILL,
    references: REFERENCES,
    explicitSlug: 'grocery_list_builder',
  });
  assert.deepEqual(result.activated.map((item) => item.slug), ['grocery_list_builder']);
  assert.ok(result.sections.some((section) => section.includes('skills ativadas')));
});

test('referências entram só como índice e respeitam o limite', () => {
  const result = buildAgentPackagePrompt({
    prompt: 'oi',
    skill_markdown: SKILL,
    references: REFERENCES,
  });
  const index = result.sections.find((section) => section.startsWith('Referências do Pacote'));
  assert.ok(index);
  assert.ok((index as string).length <= AGENT_PACKAGE_LIMITS.referencesIndexChars + 200);
  assert.ok(!(index as string).includes('# Referência'));
  assert.equal(result.referencesAvailable.length, 2);
});

test('MEMORY prioriza Fatos duráveis e Preferências antes de Em aberto', () => {
  const long = [
    '# MEMORY — X',
    '',
    '## Em aberto',
    '- detalhe longo em aberto. '.repeat(60),
    '',
    '## Fatos duráveis',
    '- Cozinha para 2 pessoas.',
    '',
    '## Preferências',
    '- Receitas de 30 minutos.',
  ].join('\n');

  const selected = selectMemoryForPrompt(long, 400);
  assert.match(selected, /Fatos duráveis/);
  assert.match(selected, /Preferências/);
  assert.ok(selected.length <= 520);
});

test('derivePackageSkills usa as referências quando existem', () => {
  const skills = derivePackageSkills({ skillMarkdown: SKILL, references: REFERENCES });
  assert.equal(skills.length, 2);
  assert.equal(skills[0].slug, 'recipe_planner');
  assert.match(skills[0].description, /repertório/i);
});

test('derivePackageSkills lê a seção References quando não há metadados', () => {
  const skills = derivePackageSkills({ skillMarkdown: SKILL });
  assert.deepEqual(skills.map((skill) => skill.slug), ['recipe_planner', 'grocery_list_builder']);
  assert.ok(skills[1].description.includes('lista de compras'));
});

test('buildSkillIndex corta no orçamento de caracteres', () => {
  const skills = Array.from({ length: 40 }, (_, index) => ({
    slug: `skill_${index}`,
    name: `Skill ${index}`,
    description: 'descrição longa para ocupar espaço no índice '.repeat(3),
  }));
  const index = buildSkillIndex(skills, 200);
  assert.ok(index.length <= 200 + 80);
  assert.ok(index.split('\n').length < 40);
});
