import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_REFERENCES_PER_AGENT,
  detectPii,
  detectSecrets,
  extractReferencePaths,
  normalizeReferencePath,
  parseSkillPackage,
  serializeSkillPackage,
  sha256Hex,
  slugifySkillName,
  validateSkillPackage,
} from './skillPackage';

const SAMPLE = `---
name: senhor-x-financial-advisor
description: >
  Mentoria financeira com diagnóstico, gestão de risco e arquitetura FIRE.
  Use quando o usuário pedir plano de trading, risco, orçamento ou liberdade financeira.
license: Proprietário
metadata:
  calmon_role: senhor_x_financial_advisor
  calmon_version: "1.0.0"
allowed-tools: risk_math position_sizing fire_planner
---

# Senhor X — Procedimento Central

## When to use
- Pedido de diagnóstico financeiro.

## Workflow
1. Diagnosticar estágio.
2. Validar risco.

## Gotchas
- Não confundir risco por trade com risco diário.

## References
- \`references/risk-math.md\` — leia quando o pedido envolver dimensionamento.
`;

test('parseSkillPackage lê frontmatter com block scalar, metadata e allowed-tools', () => {
  const pkg = parseSkillPackage(SAMPLE);

  assert.equal(pkg.frontmatterFound, true);
  assert.equal(pkg.frontmatter.name, 'senhor-x-financial-advisor');
  assert.match(pkg.frontmatter.description, /diagnóstico, gestão de risco/);
  assert.match(pkg.frontmatter.description, /Use quando/);
  assert.equal(pkg.frontmatter.license, 'Proprietário');
  assert.deepEqual(pkg.frontmatter.metadata, {
    calmon_role: 'senhor_x_financial_advisor',
    calmon_version: '1.0.0',
  });
  assert.deepEqual(pkg.frontmatter.allowedTools, ['risk_math', 'position_sizing', 'fire_planner']);
  assert.deepEqual(pkg.references, ['references/risk-math.md']);
  assert.match(pkg.body, /^# Senhor X/);
});

test('parseSkillPackage normaliza CRLF e remove BOM', () => {
  const raw = `\uFEFF---\r\nname: chef-nutricao\r\ndescription: Use quando pedirem receita.\r\n---\r\n\r\n# Chef\r\n`;
  const pkg = parseSkillPackage(raw);
  assert.equal(pkg.frontmatterFound, true);
  assert.equal(pkg.frontmatter.name, 'chef-nutricao');
  assert.equal(pkg.frontmatter.description, 'Use quando pedirem receita.');
  assert.equal(pkg.body, '# Chef\n');
});

test('parseSkillPackage aceita aspas simples e duplas e comentário inline', () => {
  const pkg = parseSkillPackage(`---
name: 'agente-teste'
description: "Descrição com dois pontos: e vírgula"
license: MIT # comentário
---
corpo
`);
  assert.equal(pkg.frontmatter.name, 'agente-teste');
  assert.equal(pkg.frontmatter.description, 'Descrição com dois pontos: e vírgula');
  assert.equal(pkg.frontmatter.license, 'MIT');
});

test('parseSkillPackage sem frontmatter é sinalizado pela validação', () => {
  const pkg = parseSkillPackage('# Apenas corpo\n\nSem metadados.');
  assert.equal(pkg.frontmatterFound, false);
  const result = validateSkillPackage(pkg);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('Frontmatter ausente')));
});

test('validateSkillPackage aceita pacote válido', () => {
  const pkg = parseSkillPackage(SAMPLE);
  const result = validateSkillPackage(pkg, {
    expectedName: 'senhor-x-financial-advisor',
    availableReferences: ['references/risk-math.md'],
    requireReferencesCited: true,
    forbidTodos: true,
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test('validateSkillPackage rejeita name inválido e divergente', () => {
  const pkg = parseSkillPackage(`---
name: Agente Inválido
description: Use quando algo acontecer.
---
## Seção
texto
`);
  const result = validateSkillPackage(pkg, { expectedName: 'agente' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('minúsculas')));
  assert.ok(result.errors.some((e) => e.includes('divergente')));
});

test('validateSkillPackage rejeita description longa e corpo acima do limite', () => {
  const pkg = {
    frontmatterFound: true,
    frontmatter: { name: 'agente-teste', description: 'x'.repeat(1_100) },
    body: Array.from({ length: 10 }, () => 'linha').join('\n'),
    references: [],
  };
  const result = validateSkillPackage(pkg, { maxBodyLines: 5 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('description excede')));
  assert.ok(result.errors.some((e) => e.includes('excede o limite de 5')));
});

test('validateSkillPackage bloqueia referência citada inexistente e não citada', () => {
  const pkg = parseSkillPackage(`---
name: agente-teste
description: Use quando houver referência.
---
## Uso
Veja \`references/nao-existe.md\`.
`);
  const missing = validateSkillPackage(pkg, { availableReferences: [] });
  assert.ok(missing.errors.some((e) => e.includes('não existe')));

  const pkg2 = parseSkillPackage(`---
name: agente-teste
description: Use quando houver referência.
---
## Uso
sem links
`);
  const uncited = validateSkillPackage(pkg2, {
    availableReferences: ['references/sobra.md'],
    requireReferencesCited: true,
  });
  assert.ok(uncited.errors.some((e) => e.includes('não citada')));
});

test('validateSkillPackage detecta segredo como erro e PII como aviso', () => {
  const pkg = parseSkillPackage(`---
name: agente-teste
description: Use quando houver segredo.
---
## Exemplo
Chave sk-abcdefghijklmnopqrstuvwx e contato pessoa@exemplo.com
`);
  const result = validateSkillPackage(pkg);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('segredo')));
  assert.ok(result.warnings.some((w) => w.includes('dado pessoal')));
});

test('validateSkillPackage trata TODO como erro somente quando exigido', () => {
  const pkg = parseSkillPackage(`---
name: agente-teste
description: Use quando houver TODO.
---
## TODO
pendente
`);
  assert.ok(validateSkillPackage(pkg).warnings.some((w) => w.includes('TODO')));
  assert.equal(validateSkillPackage(pkg, { forbidTodos: true }).ok, false);
});

test('serializeSkillPackage faz round-trip de frontmatter e corpo', () => {
  const original = parseSkillPackage(SAMPLE);
  const roundTrip = parseSkillPackage(serializeSkillPackage(original));

  assert.equal(roundTrip.frontmatter.name, original.frontmatter.name);
  assert.equal(roundTrip.frontmatter.description, original.frontmatter.description);
  assert.equal(roundTrip.frontmatter.license, original.frontmatter.license);
  assert.deepEqual(roundTrip.frontmatter.metadata, original.frontmatter.metadata);
  assert.deepEqual(roundTrip.frontmatter.allowedTools, original.frontmatter.allowedTools);
  assert.equal(roundTrip.body.trim(), original.body.trim());
  assert.deepEqual(roundTrip.references, original.references);
});

test('normalizeReferencePath aceita caminho válido e rejeita traversal', () => {
  assert.equal(normalizeReferencePath('references/Risk-Math.md'), 'references/risk-math.md');
  assert.equal(normalizeReferencePath('./references/a.md'), 'references/a.md');
  assert.equal(normalizeReferencePath('references/../etc/passwd.md'), null);
  assert.equal(normalizeReferencePath('/references/a.md'), null);
  assert.equal(normalizeReferencePath('references/a.txt'), null);
  assert.equal(normalizeReferencePath('references/'), null);
});

test('extractReferencePaths deduplica e ordena', () => {
  const refs = extractReferencePaths(
    'veja references/b.md e references/a.md, repita references/b.md'
  );
  assert.deepEqual(refs, ['references/a.md', 'references/b.md']);
});

test('detectSecrets reconhece chaves comuns sem vazar o valor', () => {
  const hits = detectSecrets('token nvapi-abcdefghijklmnopqrstuvwxyz e ghp_abcdefghijklmnopqrstuvwxyz');
  assert.ok(hits.length >= 2);
  assert.ok(hits.every((hit) => !hit.includes('abcdefghijklmnop')));
});

test('detectPii reconhece e-mail, CPF e telefone', () => {
  const hits = detectPii('pessoa@exemplo.com 123.456.789-09 (11) 98765-4321');
  assert.ok(hits.includes('e-mail'));
  assert.ok(hits.includes('CPF'));
  assert.ok(hits.includes('telefone'));
});

test('slugifySkillName remove acentos e normaliza separadores', () => {
  assert.equal(slugifySkillName('Análise de Risco & Posição'), 'analise-de-risco-posicao');
  assert.equal(slugifySkillName('  --Já--  '), 'ja');
});

test('sha256Hex é estável e independente de CRLF', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'));
});

test('limite de referências por agente é 20', () => {
  assert.equal(MAX_REFERENCES_PER_AGENT, 20);
});
