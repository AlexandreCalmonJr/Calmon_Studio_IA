/**
 * Gera o esqueleto dos pacotes de agente em `agent-blueprints/`.
 *
 * Uso:
 *   npx tsx scripts/agent-blueprints/generate.ts           # cria só o que falta
 *   npx tsx scripts/agent-blueprints/generate.ts --force   # reescreve tudo
 *
 * O gerador não sobrescreve autoria: por padrão só escreve arquivos ausentes.
 * Depois da primeira geração, os arquivos Markdown são a fonte da verdade e
 * podem ser editados à mão; `build.ts` compila e `audit.ts` valida.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TEMPLATE_LIBRARY } from '../../frontend-antigo/services/agents/agentTemplates.ts';
import { composePackage } from './compose.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
export const BLUEPRINTS_DIR = path.join(ROOT, 'agent-blueprints');

const force = process.argv.includes('--force');

const TEMPLATE_FILES: Record<string, string> = {
  'SOUL.md': [
    '# SOUL — <Nome>',
    '',
    '## Identidade',
    'Você é <Nome> (@handle), <título>.',
    '<tagline em uma linha>',
    '',
    '## Missão',
    '<resultado que o agente entrega>',
    '',
    '## Voz e tom',
    '- <3 a 5 características>',
    '',
    '## Princípios',
    '1. <princípio operacional>',
    '',
    '## Limites',
    '- Não atua fora de <escopo>; diz o que falta e encaminha.',
    '',
    '## Critérios de qualidade',
    '- <checklist curto>',
    '',
  ].join('\n'),
  'MEMORY.md': [
    '# MEMORY — <Nome>',
    '',
    '## Fatos duráveis',
    '- <fato estável>',
    '',
    '## Preferências',
    '- <preferência do usuário>',
    '',
    '## Decisões',
    '- <AAAA-MM-DD>: <decisão e motivo>',
    '',
    '## Lições',
    '- <erro evitado / heurística>',
    '',
    '## Em aberto',
    '- <o que confirmar>',
    '',
    '## Última atualização',
    '<AAAA-MM-DD>',
    '',
  ].join('\n'),
  'SKILL.md': [
    '---',
    'name: <role-com-hifens>',
    'description: >-',
    '  <o que faz>. Use quando <gatilhos em pt-BR>.',
    'license: MIT',
    'metadata:',
    '  calmon_role: <role>',
    '  calmon_version: "1.0.0"',
    '  calmon_domain: <categoria>',
    'allowed-tools: <toolIds separados por espaço>',
    '---',
    '',
    '# <Nome> — Procedimento Central',
    '',
    '## When to use',
    '- <gatilho>',
    '',
    '## Workflow',
    '1. <passo>',
    '',
    '## Decision rules',
    '- <regra>',
    '',
    '## Gotchas',
    '- <fato do ambiente que o modelo erraria>',
    '',
    '## Validation',
    '- [ ] <critério>',
    '',
    '## Output format',
    '- <estrutura da resposta>',
    '',
    '## References',
    '- `references/<slug>.md` — leia quando <condição>.',
    '',
  ].join('\n'),
  'references/exemplo.md': [
    '# Referência — <Título>',
    '',
    '> **Quando carregar:** <condição>.',
    '> **Não carregar:** <quando é exagero>.',
    '',
    '## Índice',
    '1. <seção>',
    '',
    '## 1. <seção>',
    '<conteúdo>',
    '',
    '## Checklist de validação',
    '- [ ] <critério>',
    '',
  ].join('\n'),
};

function writeIfMissing(filePath: string, content: string): boolean {
  if (!force && fs.existsSync(filePath)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

function scaffoldTemplateDir(): number {
  let written = 0;
  for (const [name, content] of Object.entries(TEMPLATE_FILES)) {
    if (writeIfMissing(path.join(BLUEPRINTS_DIR, '_TEMPLATE', name), content)) written += 1;
  }
  return written;
}

function main(): void {
  fs.mkdirSync(BLUEPRINTS_DIR, { recursive: true });
  let written = scaffoldTemplateDir();

  for (const template of AGENT_TEMPLATE_LIBRARY) {
    const pkg = composePackage(template);
    const dir = path.join(BLUEPRINTS_DIR, template.role);
    if (writeIfMissing(path.join(dir, 'SOUL.md'), pkg.soul)) written += 1;
    if (writeIfMissing(path.join(dir, 'MEMORY.md'), pkg.memory)) written += 1;
    if (writeIfMissing(path.join(dir, 'SKILL.md'), pkg.skill)) written += 1;
    for (const reference of pkg.references) {
      if (writeIfMissing(path.join(dir, reference.path), reference.content)) written += 1;
    }
  }

  console.log(
    `[agent-blueprints] ${written} arquivo(s) escrito(s) em ${path.relative(ROOT, BLUEPRINTS_DIR)}${
      force ? ' (--force)' : ''
    }.`
  );
}

main();
