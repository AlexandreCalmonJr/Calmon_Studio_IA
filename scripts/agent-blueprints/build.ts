/**
 * Compila `agent-blueprints/*` em `server/agents/agentBlueprints.generated.ts`.
 *
 * O runtime não lê disco: os pacotes ficam em um módulo gerado, versionado no
 * repositório. O build valida cada SKILL.md antes de emitir; erro de validação
 * falha o comando e mantém o módulo anterior intacto.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSkillPackage,
  validateSkillPackage,
  MAX_SKILL_BODY_LINES,
} from '../../server/agents/skillPackage.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const BLUEPRINTS_DIR = path.join(ROOT, 'agent-blueprints');
const OUTPUT_FILE = path.join(ROOT, 'server/agents/agentBlueprints.generated.ts');

interface GeneratedReference {
  path: string;
  title: string;
  when_to_load: string;
  content: string;
}

interface GeneratedBlueprint {
  id: string;
  version: number;
  domain: string;
  name: string;
  handle: string;
  soul_markdown: string;
  memory_markdown: string;
  skill_markdown: string;
  references: GeneratedReference[];
}

function read(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

function firstHeading(markdown: string): string {
  const match = markdown.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : '';
}

function whenToLoad(markdown: string, fallback: string): string {
  const match = markdown.match(/>\s*\*\*Quando carregar:\*\*\s*([\s\S]*?)(?:\n>\s*\*\*|$)/);
  const value = (match ? match[1] : '').replace(/\s+/g, ' ').trim();
  return value || fallback;
}

function loadBlueprint(role: string): { blueprint: GeneratedBlueprint; errors: string[] } {
  const dir = path.join(BLUEPRINTS_DIR, role);
  const errors: string[] = [];

  const soulPath = path.join(dir, 'SOUL.md');
  const memoryPath = path.join(dir, 'MEMORY.md');
  const skillPath = path.join(dir, 'SKILL.md');
  for (const filePath of [soulPath, memoryPath, skillPath]) {
    if (!fs.existsSync(filePath)) {
      errors.push(`${role}: arquivo ausente ${path.basename(filePath)}.`);
    }
  }
  if (errors.length > 0) {
    return {
      blueprint: {
        id: role,
        version: 1,
        domain: '',
        name: '',
        handle: '',
        soul_markdown: '',
        memory_markdown: '',
        skill_markdown: '',
        references: [],
      },
      errors,
    };
  }

  const skillMarkdown = read(skillPath);
  const parsed = parseSkillPackage(skillMarkdown);
  const referencesDir = path.join(dir, 'references');
  const referenceFiles = fs.existsSync(referencesDir)
    ? fs.readdirSync(referencesDir).filter((file) => file.endsWith('.md')).sort()
    : [];
  const available = referenceFiles.map((file) => `references/${file}`);

  const validation = validateSkillPackage(parsed, {
    expectedName: role.replace(/_/g, '-'),
    availableReferences: available,
    requireReferencesCited: true,
    forbidTodos: true,
    maxBodyLines: MAX_SKILL_BODY_LINES,
  });
  errors.push(...validation.errors.map((message) => `${role}: ${message}`));

  const references: GeneratedReference[] = referenceFiles.map((file) => {
    const content = read(path.join(referencesDir, file));
    return {
      path: `references/${file}`,
      title: firstHeading(content).replace(/^Referência\s*[—-]\s*/, '') || file.replace(/\.md$/, ''),
      when_to_load: whenToLoad(content, parsed.frontmatter.description),
      content,
    };
  });

  const soul = read(soulPath);
  const nameMatch = soul.match(/^# SOUL\s*[—-]\s*(.+)$/m);

  return {
    blueprint: {
      id: role,
      version: Number.parseInt(parsed.frontmatter.metadata?.calmon_version || '1', 10) || 1,
      domain: parsed.frontmatter.metadata?.calmon_domain || '',
      name: (nameMatch ? nameMatch[1] : role).trim(),
      handle: '',
      soul_markdown: soul,
      memory_markdown: read(memoryPath),
      skill_markdown: skillMarkdown,
      references,
    },
    errors,
  };
}

function main(): void {
  if (!fs.existsSync(BLUEPRINTS_DIR)) {
    console.error('[agent-blueprints] pasta agent-blueprints/ não existe. Rode generate.ts.');
    process.exit(1);
  }

  const roles = fs
    .readdirSync(BLUEPRINTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .sort();

  const blueprints: GeneratedBlueprint[] = [];
  const errors: string[] = [];
  for (const role of roles) {
    const loaded = loadBlueprint(role);
    errors.push(...loaded.errors);
    blueprints.push(loaded.blueprint);
  }

  if (errors.length > 0) {
    console.error(`[agent-blueprints] ${errors.length} erro(s) de validação:`);
    for (const error of errors.slice(0, 40)) console.error(`  - ${error}`);
    process.exit(1);
  }

  const body = blueprints
    .map((blueprint) => `  ${JSON.stringify(blueprint.id)}: ${JSON.stringify(blueprint, null, 2)
      .split('\n')
      .map((line, index) => (index === 0 ? line : `  ${line}`))
      .join('\n')},`)
    .join('\n');

  const header = [
    '/**',
    ' * ARQUIVO GERADO — não edite à mão.',
    ' *',
    ' * Fonte: `agent-blueprints/<role>/{SOUL.md,MEMORY.md,SKILL.md,references/*.md}`.',
    ' * Regenere com `npm run build:agent-blueprints`.',
    ' * Valide com `npm run audit:agents`.',
    ' */',
    '',
    'export interface AgentBlueprintReference {',
    '  path: string;',
    '  title: string;',
    '  when_to_load: string;',
    '  content: string;',
    '}',
    '',
    'export interface AgentBlueprint {',
    '  id: string;',
    '  version: number;',
    '  domain: string;',
    '  name: string;',
    '  handle: string;',
    '  soul_markdown: string;',
    '  memory_markdown: string;',
    '  skill_markdown: string;',
    '  references: AgentBlueprintReference[];',
    '}',
    '',
    `export const AGENT_BLUEPRINT_COUNT = ${blueprints.length};`,
    '',
    'export const AGENT_BLUEPRINTS: Record<string, AgentBlueprint> = {',
    body,
    '};',
    '',
    'export function getAgentBlueprint(role: string): AgentBlueprint | null {',
    '  return AGENT_BLUEPRINTS[role] || null;',
    '}',
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, header, 'utf8');

  const referenceCount = blueprints.reduce((total, item) => total + item.references.length, 0);
  console.log(
    `[agent-blueprints] ${blueprints.length} blueprint(s) e ${referenceCount} referência(s) em ${path.relative(
      ROOT,
      OUTPUT_FILE
    )}.`
  );
}

main();
