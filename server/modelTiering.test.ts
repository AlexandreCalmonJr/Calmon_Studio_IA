import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPromptComplexity,
  resolveAutoTierModel,
} from './hybridAiEngine.ts';

test('classifyPromptComplexity trata saudações curtas como simple', () => {
  assert.equal(classifyPromptComplexity('Oi'), 'simple');
  assert.equal(classifyPromptComplexity('Bom dia!'), 'simple');
  assert.equal(classifyPromptComplexity('Ok'), 'simple');
});

test('classifyPromptComplexity usa standard para pedidos médios sem sinais complexos', () => {
  const prompt =
    'Preciso de um resumo curto sobre a reunião de ontem com a equipe de produto, ' +
    'destacando os três próximos passos combinados e quem ficou responsável por cada um deles.';
  assert.equal(classifyPromptComplexity(prompt), 'standard');
});

test('classifyPromptComplexity detecta sinais de complexidade', () => {
  assert.equal(
    classifyPromptComplexity(
      'Por favor, refatore o módulo de autenticação e implemente testes de integração para o fluxo de login.'
    ),
    'complex'
  );
  assert.equal(classifyPromptComplexity('x'.repeat(1201)), 'complex');
});

test('resolveAutoTierModel mapeia cada tier para o modelo correto', () => {
  assert.equal(resolveAutoTierModel('Oi'), 'gemini-3.1-flash-lite');
  assert.equal(
    resolveAutoTierModel(
      'Escreva uma descrição breve do novo painel administrativo para a documentação interna da equipe.'
    ),
    'gemini-4-hydrogen'
  );
  assert.equal(
    resolveAutoTierModel(
      'Audite a segurança do backend, procure vulnerabilidades OWASP e proponha um plano de correção.'
    ),
    'gemini-4-carbon'
  );
});
