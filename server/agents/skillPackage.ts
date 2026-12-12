/**
 * Pacote de Skill (`SKILL.md`) — parser, serializador e validador.
 *
 * A especificação aberta de Agent Skills (agentskills.io) define um diretório com
 * `SKILL.md` (frontmatter YAML + corpo Markdown) e recursos opcionais em `references/`.
 * Este módulo é puro (sem I/O) e concentra o contrato usado pelo runtime, pelo
 * repositório SQLite e pelas rotas HTTP.
 *
 * O parser YAML é intencionalmente pequeno: cobre os campos da especificação
 * (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`),
 * escalares simples, strings com aspas, block scalars (`|`, `>`, com chomping) e
 * listas de escalares. Não é um parser YAML completo.
 */

import { createHash } from 'node:crypto';

export const MAX_SKILL_BODY_LINES = 250;
export const MAX_SKILL_BODY_CHARS = 32_000;
export const MAX_DESCRIPTION_CHARS = 1_024;
export const MAX_NAME_CHARS = 64;
export const MAX_REFERENCE_BYTES = 256 * 1024;
export const MAX_REFERENCES_PER_AGENT = 20;
export const MAX_REFERENCE_LINES = 300;

export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const REFERENCE_PATH_PATTERN = /^references\/[a-z0-9][a-z0-9._-]{0,63}\.md$/;

export interface SkillFrontmatter {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string[];
}

export interface SkillPackage {
  frontmatter: SkillFrontmatter;
  body: string;
  /** Caminhos `references/<slug>.md` citados no corpo, normalizados e únicos. */
  references: string[];
  /** Indica se o bloco `--- ... ---` foi encontrado. */
  frontmatterFound: boolean;
}

export interface SkillValidationOptions {
  expectedName?: string;
  maxBodyLines?: number;
  maxDescriptionChars?: number;
  availableReferences?: string[];
  requireReferencesCited?: boolean;
  forbidTodos?: boolean;
}

export interface SkillValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const KNOWN_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
  'allowed_tools',
]);

const SECRET_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'chave NVIDIA (nvapi-)', pattern: /\bnvapi-[A-Za-z0-9_-]{16,}/ },
  { label: 'chave OpenAI (sk-)', pattern: /\bsk-[A-Za-z0-9]{20,}/ },
  { label: 'token GitHub (ghp_/gho_/ghs_)', pattern: /\bgh[pous]_[A-Za-z0-9]{20,}/ },
  { label: 'chave AWS (AKIA)', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'chave Google (AIza)', pattern: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { label: 'token Slack (xox)', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { label: 'chave privada PEM', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { label: 'JWT', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: 'senha em texto claro', pattern: /(?:password|senha|passwd)\s*[:=]\s*["']?[^\s"']{8,}/i },
];

const PII_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'e-mail', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { label: 'CPF', pattern: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/ },
  { label: 'telefone', pattern: /\b(?:\+?55\s?)?\(?\d{2}\)?\s?\d{4,5}-?\d{4}\b/ },
];

/**
 * Extrai o bloco de frontmatter e o corpo. Aceita BOM, CRLF e ausência de
 * frontmatter (retorna `frontmatterFound: false`).
 */
export function parseSkillPackage(raw: string): SkillPackage {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) {
    return {
      frontmatter: { name: '', description: '' },
      body: text.trim(),
      references: extractReferencePaths(text),
      frontmatterFound: false,
    };
  }

  const record = parseFrontmatterBlock(match[1]);
  const body = match[2].replace(/^\n+/, '');
  const frontmatter: SkillFrontmatter = {
    name: asString(record.name).trim(),
    description: asString(record.description).trim(),
  };

  const license = asString(record.license).trim();
  if (license) frontmatter.license = license;

  const compatibility = asString(record.compatibility).trim();
  if (compatibility) frontmatter.compatibility = compatibility;

  if (isPlainObject(record.metadata)) {
    const metadata: Record<string, string> = {};
    for (const [key, value] of Object.entries(record.metadata)) {
      const clean = asString(value).trim();
      if (clean) metadata[key] = clean;
    }
    if (Object.keys(metadata).length > 0) frontmatter.metadata = metadata;
  }

  const allowedRaw = record['allowed-tools'] ?? record.allowed_tools;
  const allowedTools = asStringList(allowedRaw);
  if (allowedTools.length > 0) frontmatter.allowedTools = allowedTools;

  return {
    frontmatter,
    body,
    references: extractReferencePaths(body),
    frontmatterFound: true,
  };
}

/** Serializa um pacote de skill em Markdown canônico (frontmatter + corpo). */
export function serializeSkillPackage(pkg: SkillPackage): string {
  const fm = pkg.frontmatter;
  const lines: string[] = ['---'];
  lines.push(`name: ${serializeScalar(fm.name)}`);
  lines.push(...serializeDescription(fm.description));
  if (fm.license) lines.push(`license: ${serializeScalar(fm.license)}`);
  if (fm.compatibility) lines.push(`compatibility: ${serializeScalar(fm.compatibility)}`);
  if (fm.metadata && Object.keys(fm.metadata).length > 0) {
    lines.push('metadata:');
    for (const [key, value] of Object.entries(fm.metadata)) {
      lines.push(`  ${key}: ${serializeScalar(value)}`);
    }
  }
  if (fm.allowedTools && fm.allowedTools.length > 0) {
    lines.push(`allowed-tools: ${fm.allowedTools.join(' ')}`);
  }
  lines.push('---');
  lines.push('');
  const body = pkg.body.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  return `${lines.join('\n')}\n${body}\n`;
}

/** Valida o pacote contra a especificação e as regras internas do Calmon. */
export function validateSkillPackage(
  pkg: SkillPackage,
  options: SkillValidationOptions = {}
): SkillValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fm = pkg.frontmatter;
  const maxDescriptionChars = options.maxDescriptionChars ?? MAX_DESCRIPTION_CHARS;
  const maxBodyLines = options.maxBodyLines ?? MAX_SKILL_BODY_LINES;

  if (!pkg.frontmatterFound) {
    errors.push('Frontmatter ausente: o arquivo deve começar com um bloco --- ... ---.');
  }

  const name = fm.name.trim();
  if (!name) {
    errors.push('Campo obrigatório ausente: name.');
  } else {
    if (name.length > MAX_NAME_CHARS) {
      errors.push(`name excede ${MAX_NAME_CHARS} caracteres.`);
    }
    if (!SKILL_NAME_PATTERN.test(name)) {
      errors.push('name deve usar apenas minúsculas, números e hífens (sem hífen duplo ou nas pontas).');
    }
  }

  if (options.expectedName && name && name !== options.expectedName) {
    errors.push(`name "${name}" divergente do slug esperado "${options.expectedName}".`);
  }

  const description = fm.description.trim();
  if (!description) {
    errors.push('Campo obrigatório ausente: description.');
  } else if (description.length > maxDescriptionChars) {
    errors.push(`description excede ${maxDescriptionChars} caracteres.`);
  } else if (!/\b(use|usar|quando|sempre que|para)\b/i.test(description)) {
    warnings.push('description não contém gatilho explícito ("Use quando…").');
  }

  if (!pkg.body.trim()) {
    errors.push('Corpo do SKILL.md vazio.');
  } else {
    const bodyLines = pkg.body.split('\n').length;
    if (bodyLines > maxBodyLines) {
      errors.push(`Corpo com ${bodyLines} linhas excede o limite de ${maxBodyLines}.`);
    }
    if (pkg.body.length > MAX_SKILL_BODY_CHARS) {
      errors.push(`Corpo com ${pkg.body.length} caracteres excede o limite de ${MAX_SKILL_BODY_CHARS}.`);
    }
    if (!/^##?\s+/m.test(pkg.body)) {
      warnings.push('Corpo sem títulos Markdown (##).');
    }
    if (!/\bgotcha/i.test(pkg.body)) {
      warnings.push('Corpo sem seção "Gotchas" — fatos que o modelo erraria sozinho.');
    }
  }

  if (options.availableReferences) {
    const available = new Set(options.availableReferences.map((p) => normalizeReferencePath(p) || p));
    const cited = new Set(pkg.references);
    for (const ref of pkg.references) {
      if (!available.has(ref)) {
        errors.push(`Referência citada não existe: ${ref}.`);
      }
    }
    if (options.requireReferencesCited) {
      for (const ref of available) {
        if (!cited.has(ref)) {
          errors.push(`Referência disponível não citada no SKILL.md: ${ref}.`);
        }
      }
    }
  }

  const allText = `${description}\n${pkg.body}`;
  for (const secret of detectSecrets(allText)) {
    errors.push(`Possível segredo detectado: ${secret}.`);
  }
  for (const pii of detectPii(allText)) {
    warnings.push(`Possível dado pessoal (${pii}) — revise antes de publicar.`);
  }

  if (/\bTODO\b|\bFIXME\b/.test(pkg.body)) {
    const message = 'SKILL.md contém TODO/FIXME.';
    if (options.forbidTodos) errors.push(message);
    else warnings.push(message);
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Extrai seções `## ...` do corpo do `SKILL.md` cujo título começa com um dos
 * nomes pedidos. Sem correspondência, usa as `fallbackCount` primeiras seções.
 */
export function extractSkillSections(
  skillMarkdown: string,
  headings: string[],
  fallbackCount = 2
): string {
  const { body } = parseSkillPackage(skillMarkdown || '');
  const blocks = String(body || '')
    .split(/^##\s+/m)
    .map((block) => block.trim())
    .filter(Boolean);
  if (blocks.length === 0) return '';
  const wanted = blocks.filter((block) =>
    headings.some((heading) => block.toLowerCase().startsWith(String(heading).toLowerCase()))
  );
  const selected = wanted.length > 0 ? wanted : blocks.slice(0, Math.max(0, fallbackCount));
  return selected.map((block) => `## ${block}`).join('\n\n').trim();
}

/** Normaliza um caminho de referência. Retorna `null` quando inválido. */
export function normalizeReferencePath(raw: string): string | null {
  const clean = String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .toLowerCase();
  if (!REFERENCE_PATH_PATTERN.test(clean)) return null;
  return clean;
}

/** Extrai caminhos de referência citados em um texto Markdown. */
export function extractReferencePaths(text: string): string[] {
  const found = new Set<string>();
  const re = /\breferences\/[A-Za-z0-9][A-Za-z0-9._-]*\.md\b/g;
  for (const match of String(text ?? '').matchAll(re)) {
    const normalized = normalizeReferencePath(match[0]);
    if (normalized) found.add(normalized);
  }
  return Array.from(found).sort();
}

/** Detecta padrões de segredo e retorna apenas os rótulos (nunca o valor). */
export function detectSecrets(text: string): string[] {
  const hits: string[] = [];
  for (const { label, pattern } of SECRET_PATTERNS) {
    if (pattern.test(text)) hits.push(label);
  }
  return hits;
}

/** Detecta PII provável e retorna rótulos. */
export function detectPii(text: string): string[] {
  const hits: string[] = [];
  for (const { label, pattern } of PII_PATTERNS) {
    if (pattern.test(text)) hits.push(label);
  }
  return hits;
}

/** Hash SHA-256 hexadecimal de um conteúdo. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

/** Gera um `name` compatível com a especificação a partir de um rótulo livre. */
export function slugifySkillName(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_CHARS);
}

// ==================== Parser YAML reduzido ====================

function parseFrontmatterBlock(block: string): Record<string, unknown> {
  const lines = block.split('\n');
  const record: Record<string, unknown> = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(line)) {
      // Linha indentada órfã: ignora (frontmatter malformado é reportado pela validação).
      i += 1;
      continue;
    }

    const keyMatch = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2];
    const restTrimmed = rest.trim();

    if (/^[|>][+-]?$/.test(restTrimmed)) {
      const { value, nextIndex } = parseBlockScalar(restTrimmed, lines, i + 1);
      record[key] = value;
      i = nextIndex;
      continue;
    }

    if (restTrimmed === '') {
      const { value, nextIndex } = parseNestedBlock(lines, i + 1);
      if (value !== undefined) record[key] = value;
      i = nextIndex;
      continue;
    }

    record[key] = parseScalar(restTrimmed);
    i += 1;
  }

  return record;
}

function parseNestedBlock(
  lines: string[],
  startIndex: number
): { value: unknown; nextIndex: number } {
  const collected: Array<{ indent: number; text: string }> = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      collected.push({ indent: Number.POSITIVE_INFINITY, text: '' });
      i += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    collected.push({ indent, text: line.trimStart() });
    i += 1;
  }

  // Remove linhas em branco no fim.
  while (collected.length > 0 && collected[collected.length - 1].text === '') {
    collected.pop();
  }

  if (collected.length === 0) return { value: '', nextIndex: i };

  const listItems = collected
    .filter((entry) => entry.text !== '')
    .every((entry) => entry.text.startsWith('- '));

  if (listItems) {
    return {
      value: collected
        .filter((entry) => entry.text !== '')
        .map((entry) => parseScalar(entry.text.slice(2).trim())),
      nextIndex: i,
    };
  }

  const map: Record<string, unknown> = {};
  for (const entry of collected) {
    if (!entry.text) continue;
    const kv = entry.text.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!kv) continue;
    map[kv[1]] = parseScalar(kv[2].trim());
  }
  return { value: map, nextIndex: i };
}

function parseBlockScalar(
  header: string,
  lines: string[],
  startIndex: number
): { value: string; nextIndex: number } {
  const style = header[0] === '>' ? 'folded' : 'literal';
  const chomp = header[1] || '';

  const raw: string[] = [];
  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      raw.push('');
      i += 1;
      continue;
    }
    if (!/^\s/.test(line)) break;
    raw.push(line);
    i += 1;
  }

  while (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();

  const indent = raw
    .filter((line) => line !== '')
    .reduce((min, line) => Math.min(min, line.length - line.trimStart().length), Number.POSITIVE_INFINITY);

  const content = raw.map((line) => (line === '' ? '' : line.slice(Number.isFinite(indent) ? indent : 0)));

  let value: string;
  if (style === 'folded') {
    const paragraphs: string[] = [];
    let buffer: string[] = [];
    for (const line of content) {
      if (line === '') {
        if (buffer.length > 0) {
          paragraphs.push(buffer.join(' '));
          buffer = [];
        }
        paragraphs.push('');
      } else {
        buffer.push(line);
      }
    }
    if (buffer.length > 0) paragraphs.push(buffer.join(' '));
    value = paragraphs.join('\n');
  } else {
    value = content.join('\n');
  }

  if (chomp === '-') value = value.replace(/\n+$/, '');
  else if (chomp === '+') value = `${value.replace(/\n+$/, '')}\n`;
  else value = value ? `${value.replace(/\n+$/, '')}\n` : '';

  return { value, nextIndex: i };
}

function parseScalar(raw: string): string {
  const value = raw.trim();
  if (!value) return '';

  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }

  // Comentário inline só quando precedido de espaço.
  const commentIndex = value.search(/\s#/);
  return (commentIndex >= 0 ? value.slice(0, commentIndex) : value).trim();
}

function serializeScalar(value: string): string {
  const text = String(value ?? '').trim();
  if (!text) return '""';
  if (/^[A-Za-z0-9][A-Za-z0-9 .,_/()@+-]*$/.test(text) && !/:\s|\s#|^\s|\s$/.test(text)) {
    return text;
  }
  return JSON.stringify(text);
}

function serializeDescription(description: string): string[] {
  const text = String(description ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return ['description: ""'];
  if (text.includes('\n')) {
    return ['description: |-', ...text.split('\n').map((line) => `  ${line}`)];
  }
  const singleLine = serializeScalar(text);
  if (singleLine.length <= 120) return [`description: ${singleLine}`];
  return ['description: |-', `  ${text}`];
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => asString(item).trim()).filter(Boolean);
  }
  const text = asString(value).trim();
  if (!text) return [];
  return text.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isKnownFrontmatterKey(key: string): boolean {
  return KNOWN_FRONTMATTER_KEYS.has(key);
}
