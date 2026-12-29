// Guardrail do design system.
// Bloqueia cor literal (#hex, rgb, rgba) e estilo inline (style={{) em arquivos .tsx.
// O código antigo fica no baseline. A regra vale para o que é escrito agora.
//
// Uso:
//   node scripts/lint-design-tokens.mjs           -> verifica contra o baseline
//   node scripts/lint-design-tokens.mjs --update  -> regrava o baseline (só quando o número cai)
//
// Escape: um comentário `ds-allow-literal` na linha isenta aquela linha.

import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(process.cwd(), 'frontend-antigo');
const BASELINE = path.resolve(process.cwd(), 'scripts/design-token-baseline.json');
const ALLOW_MARK = 'ds-allow-literal';

const COLOR_PATTERNS = [/#[0-9a-fA-F]{3,8}\b/g, /\brgba?\(/g];
const INLINE_PATTERN = /style=\{\{/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      out.push(full);
    }
  }
  return out;
}

function countMatches(line, pattern) {
  return (line.match(pattern) || []).length;
}

function measure(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let color = 0;
  let inline = 0;
  for (const line of lines) {
    if (line.includes(ALLOW_MARK)) continue;
    color += COLOR_PATTERNS.reduce((sum, p) => sum + countMatches(line, p), 0);
    inline += countMatches(line, INLINE_PATTERN);
  }
  return { color, inline };
}

const update = process.argv.includes('--update');
const files = walk(SRC);
const current = {};

for (const file of files) {
  const rel = path.relative(process.cwd(), file).split(path.sep).join('/');
  const counts = measure(file);
  if (counts.color > 0 || counts.inline > 0) current[rel] = counts;
}

const totals = Object.values(current).reduce(
  (acc, c) => ({ color: acc.color + c.color, inline: acc.inline + c.inline }),
  { color: 0, inline: 0 },
);

if (update) {
  const payload = {
    version: 1,
    note: 'Cor literal e estilo inline que já existem. A lista só pode encolher. Rode com --update depois de reduzir.',
    totals,
    files: current,
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(
    `[lint:tokens] baseline gravado: ${totals.color} cor(es) literal(is), ${totals.inline} estilo(s) inline em ${Object.keys(current).length} arquivo(s).`,
  );
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error('[lint:tokens] baseline ausente. Rode: node scripts/lint-design-tokens.mjs --update');
  process.exit(1);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).files || {};
const violations = [];
const shrinkable = [];

for (const [rel, counts] of Object.entries(current)) {
  const allowed = baseline[rel] || { color: 0, inline: 0 };
  if (counts.color > allowed.color) {
    violations.push(
      `${rel}: ${counts.color} cor(es) literal(is), máximo ${allowed.color}. Use var(--token) ou uma classe ds-*.`,
    );
  }
  if (counts.inline > allowed.inline) {
    violations.push(
      `${rel}: ${counts.inline} estilo(s) inline, máximo ${allowed.inline}. Use uma classe ds-* ou uma classe existente.`,
    );
  }
  if (counts.color < allowed.color || counts.inline < allowed.inline) shrinkable.push(rel);
}

for (const [rel, allowed] of Object.entries(baseline)) {
  if (!current[rel] && (allowed.color > 0 || allowed.inline > 0)) shrinkable.push(rel);
}

if (violations.length > 0) {
  console.error(`[lint:tokens] Padrão quebrado (${violations.length} arquivo(s)):`);
  for (const v of violations) console.error(`  ${v}`);
  console.error('  Se for impossível evitar, justifique no PR. Não edite o baseline para caber.');
  process.exit(1);
}

if (shrinkable.length > 0) {
  console.log(
    `[lint:tokens] ${shrinkable.length} arquivo(s) abaixo do baseline. Rode --update para travar a melhora.`,
  );
}

console.log(
  `[lint:tokens] OK (${files.length} arquivo(s) .tsx, ${totals.color} cor(es) e ${totals.inline} estilo(s) inline dentro do baseline).`,
);
