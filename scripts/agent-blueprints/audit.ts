/**
 * Auditoria dos pacotes de agente.
 *
 * Verifica cobertura (templates ↔ blueprints), limites de tamanho, frontmatter,
 * links bidirecionais, segredos, PII e marcadores TODO. Sai com código 1 quando
 * há erro; avisos não bloqueiam.
 *
 * Uso: `npm run audit:agents`
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TEMPLATE_LIBRARY } from '../../frontend-antigo/services/agents/agentTemplates.ts';
import {
  detectPii,
  detectSecrets,
  MAX_REFERENCE_BYTES,
  MAX_REFERENCE_LINES,
  MAX_REFERENCES_PER_AGENT,
  parseSkillPackage,
  validateSkillPackage,
} from '../../server/agents/skillPackage.ts';
import { ROLE_NOTES } from './content.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const BLUEPRINTS_DIR = path.join(ROOT, 'agent-blueprints');

const MAX_SOUL_CHARS = 24_000;
const MAX_MEMORY_LINES = 200;

interface Finding {
  role: string;
  message: string;
}

const errors: Finding[] = [];
const warnings: Finding[] = [];
const stats = { roles: 0, references: 0, draftReferences: 0, longReferences: 0 };

function error(role: string, message: string): void {
  errors.push({ role, message });
}

function warn(role: string, message: string): void {
  warnings.push({ role, message });
}

function read(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

function checkText(role: string, label: string, text: string): void {
  for (const secret of detectSecrets(text)) error(role, `${label}: possível segredo (${secret}).`);
  const pii = detectPii(text);
  if (pii.length > 0) warn(role, `${label}: possível dado pessoal (${pii.join(', ')}).`);
  if (/\bTODO\b|\bFIXME\b/.test(text)) error(role, `${label}: contém TODO/FIXME.`);
}

function main(): void {
  if (!fs.existsSync(BLUEPRINTS_DIR)) {
    console.error('[audit:agents] pasta agent-blueprints/ não existe.');
    process.exit(1);
  }

  const folders = new Set(
    fs
      .readdirSync(BLUEPRINTS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
      .map((entry) => entry.name)
  );

  const templateRoles = new Set(AGENT_TEMPLATE_LIBRARY.map((template) => template.role));
  for (const role of templateRoles) {
    if (!folders.has(role)) error(role, 'blueprint ausente para o template do catálogo.');
  }
  for (const role of folders) {
    if (!templateRoles.has(role)) warn(role, 'blueprint sem template correspondente no catálogo.');
  }

  for (const template of AGENT_TEMPLATE_LIBRARY) {
    const role = template.role;
    if (!folders.has(role)) continue;
    stats.roles += 1;

    if (!ROLE_NOTES[role]) warn(role, 'sem notas autorais em content.ts (usou fallback genérico).');

    const dir = path.join(BLUEPRINTS_DIR, role);
    const soulPath = path.join(dir, 'SOUL.md');
    const memoryPath = path.join(dir, 'MEMORY.md');
    const skillPath = path.join(dir, 'SKILL.md');

    for (const [label, filePath] of [
      ['SOUL.md', soulPath],
      ['MEMORY.md', memoryPath],
      ['SKILL.md', skillPath],
    ] as const) {
      if (!fs.existsSync(filePath)) error(role, `${label} ausente.`);
    }
    if (!fs.existsSync(soulPath) || !fs.existsSync(memoryPath) || !fs.existsSync(skillPath)) continue;

    const soul = read(soulPath);
    const memory = read(memoryPath);
    const skillMarkdown = read(skillPath);
    checkText(role, 'SOUL.md', soul);
    checkText(role, 'MEMORY.md', memory);
    checkText(role, 'SKILL.md', skillMarkdown);

    if (soul.length > MAX_SOUL_CHARS) error(role, `SOUL.md com ${soul.length} caracteres.`);
    const soulSections = ['## Identidade', '## Missão', '## Voz e tom', '## Princípios', '## Limites'];
    for (const section of soulSections) {
      if (!soul.includes(section)) error(role, `SOUL.md sem seção ${section.replace('## ', '')}.`);
    }

    const memoryLines = memory.split('\n').length;
    if (memoryLines > MAX_MEMORY_LINES) {
      error(role, `MEMORY.md com ${memoryLines} linhas (máx. ${MAX_MEMORY_LINES}).`);
    }

    const referencesDir = path.join(dir, 'references');
    const referenceFiles = fs.existsSync(referencesDir)
      ? fs.readdirSync(referencesDir).filter((file) => file.endsWith('.md')).sort()
      : [];
    if (referenceFiles.length === 0) error(role, 'nenhuma referência encontrada.');
    if (referenceFiles.length > MAX_REFERENCES_PER_AGENT) {
      error(role, `${referenceFiles.length} referências (máx. ${MAX_REFERENCES_PER_AGENT}).`);
    }

    const available = referenceFiles.map((file) => `references/${file}`);
    const parsed = parseSkillPackage(skillMarkdown);
    const validation = validateSkillPackage(parsed, {
      expectedName: role.replace(/_/g, '-'),
      availableReferences: available,
      requireReferencesCited: true,
      forbidTodos: true,
    });
    for (const message of validation.errors) error(role, message);
    for (const message of validation.warnings) warn(role, message);

    const declaredTools = template.skills.map((skill) => skill.toolId);
    for (const toolId of new Set(declaredTools)) {
      const matches = referenceFiles.some(
        (file) => file === `${toolId}.md` || file.startsWith(`${toolId}-`)
      );
      if (!matches) error(role, `habilidade declarada "${toolId}" sem referência.`);
    }

    for (const file of referenceFiles) {
      const content = read(path.join(referencesDir, file));
      stats.references += 1;
      checkText(role, `references/${file}`, content);
      if (!content.startsWith('# ')) error(role, `references/${file}: sem título (# ...).`);
      if (!/Quando carregar/i.test(content)) {
        warn(role, `references/${file}: sem bloco "Quando carregar".`);
      }
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_REFERENCE_BYTES) error(role, `references/${file}: ${bytes} bytes.`);
      const lines = content.split('\n').length;
      if (lines > MAX_REFERENCE_LINES) error(role, `references/${file}: ${lines} linhas.`);
      if (lines < 60) {
        stats.draftReferences += 1;
        warn(role, `references/${file}: ${lines} linhas (rascunho; meta ≥60).`);
      } else {
        stats.longReferences += 1;
      }
    }
  }

  const report = [
    '',
    '[audit:agents] Resumo',
    `  agentes com pacote: ${stats.roles}/${AGENT_TEMPLATE_LIBRARY.length}`,
    `  referências: ${stats.references} (${stats.longReferences} com ≥60 linhas, ${stats.draftReferences} rascunho)`,
    `  erros: ${errors.length}`,
    `  avisos: ${warnings.length}`,
  ];
  console.log(report.join('\n'));

  for (const finding of errors.slice(0, 60)) console.error(`  ERRO  ${finding.role}: ${finding.message}`);
  for (const finding of warnings.slice(0, 30)) console.warn(`  AVISO ${finding.role}: ${finding.message}`);

  if (errors.length > 0) process.exit(1);
}

main();
