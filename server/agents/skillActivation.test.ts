import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateSkills,
  normalizeForMatch,
  scoreSkillForPrompt,
  tokenizeForMatch,
  tokensMatch,
  type SkillCandidate,
} from './skillActivation.ts';

const SKILLS: SkillCandidate[] = [
  {
    slug: 'recipe_planner',
    name: 'Receitas com a Geladeira',
    description: 'Sugere pratos rápidos com ingredientes disponíveis.',
    when_to_use: 'Quando o usuário pedir receita com o que tem em casa.',
    keywords: ['receita', 'ingredientes', 'jantar'],
  },
  {
    slug: 'grocery_list_builder',
    name: 'Lista de Compras Inteligente',
    description: 'Agrupa itens de supermercado por setor.',
    when_to_use: 'Quando o pedido for lista de compras.',
    keywords: ['supermercado', 'compras', 'mercado'],
  },
  {
    slug: 'nutrition_estimator',
    name: 'Estimativa Nutricional',
    description: 'Calcula calorias e proteínas aproximadas.',
    when_to_use: 'Quando pedirem calorias ou macros.',
    keywords: ['calorias', 'proteina', 'macros'],
  },
];

test('normalizeForMatch remove acentos, caixa e pontuação', () => {
  assert.equal(normalizeForMatch('Cardápio SEMANAL: proteína!'), 'cardapio semanal proteina');
});

test('tokenizeForMatch descarta stopwords e termos genéricos', () => {
  const tokens = tokenizeForMatch('Preciso de ajuda com dados do sistema para o cardápio');
  assert.ok(tokens.includes('cardapio'));
  assert.ok(!tokens.includes('ajuda'));
  assert.ok(!tokens.includes('dados'));
  assert.ok(!tokens.includes('sistema'));
  assert.ok(!tokens.includes('para'));
});

test('score sobe quando o prompt casa termos da skill', () => {
  const strong = scoreSkillForPrompt('Monte uma receita com os ingredientes da geladeira', SKILLS[0]);
  const weak = scoreSkillForPrompt('Explique o que é juros compostos', SKILLS[0]);
  assert.ok(strong > weak);
  assert.equal(weak, 0);
});

test('ativa no máximo 2 skills e ignora prompt genérico', () => {
  const result = activateSkills({
    prompt: 'Preciso de receita com ingredientes para o jantar e uma lista de compras do supermercado',
    skills: SKILLS,
  });
  assert.equal(result.active.length, 2);
  assert.ok(result.active.every((item) => item.score >= 0.35));
  assert.ok(result.active.some((item) => item.slug === 'recipe_planner'));

  const generic = activateSkills({ prompt: 'Me ajuda com isso?', skills: SKILLS });
  assert.equal(generic.active.length, 0);
});

test('skill explícita vence com score 1 e motivo explicit', () => {
  const result = activateSkills({
    prompt: 'Quero uma receita rápida',
    skills: SKILLS,
    explicitSlug: 'grocery_list_builder',
  });
  assert.equal(result.active.length, 1);
  assert.equal(result.active[0].slug, 'grocery_list_builder');
  assert.equal(result.active[0].reason, 'explicit');
  assert.equal(result.active[0].score, 1);
});

test('empate é resolvido por slug em ordem alfabética', () => {
  const twins: SkillCandidate[] = [
    { slug: 'beta', name: 'Relatório', description: 'Relatório de vendas.' },
    { slug: 'alfa', name: 'Relatório', description: 'Relatório de vendas.' },
  ];
  const result = activateSkills({ prompt: 'relatório de vendas', skills: twins, maxActive: 1 });
  assert.equal(result.active[0].slug, 'alfa');
});

test('tokensMatch aceita plural próximo e rejeita radical curto', () => {
  assert.equal(tokensMatch('receita', 'receitas'), true);
  assert.equal(tokensMatch('gastos', 'gasto'), true);
  assert.equal(tokensMatch('dados', 'data'), false);
  assert.equal(tokensMatch('api', 'apis'), false);
});

test('match por plural ativa skill com termo no singular', () => {
  const result = activateSkills({
    prompt: 'Sugira receita nova para o jantar com ingredientes simples',
    skills: [SKILLS[0]],
  });
  assert.equal(result.active[0]?.slug, 'recipe_planner');
});

test('lista vazia de skills devolve resultado vazio', () => {
  assert.deepEqual(activateSkills({ prompt: 'qualquer coisa', skills: [] }), {
    active: [],
    suppressed: [],
  });
});
