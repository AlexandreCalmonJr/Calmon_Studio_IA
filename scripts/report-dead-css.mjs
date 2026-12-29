#!/usr/bin/env node
/**
 * Inventário de CSS global potencialmente morto.
 *
 * Para cada classe definida em src/styles/*.css (exceto *.module.css e
 * tokens.css), procura o nome literal em todo o código-fonte (src, server,
 * index.html, scripts). Ausência de qualquer referência é candidata a remoção
 * — nomes montados dinamicamente exigem verificação manual antes de apagar.
 *
 * Uso: node scripts/report-dead-css.mjs [--json caminho.json]
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const STYLES = path.join(root, 'frontend-antigo', 'styles');
const IGNORED_STYLE_FILES = new Set(['tokens.css', 'tailwind.css']);

function walk(dir, accept, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== 'test-results') {
        walk(full, accept, out);
      }
    } else if (accept(full)) {
      out.push(full);
    }
  }
  return out;
}

/** Remove comentários e extrai apenas o texto de seletores (antes de cada `{`). */
function selectorsOf(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  const rule = /([^{}]+)\{/g;
  let match;
  while ((match = rule.exec(clean))) selectors.push(match[1]);
  return selectors.join('\n');
}

function classesOf(css) {
  const found = new Set();
  for (const match of selectorsOf(css).matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
    found.add(match[1]);
  }
  return found;
}

const corpusFiles = [
  ...walk(path.join(root, 'frontend-antigo'), (file) => /\.(ts|tsx)$/.test(file)),
  ...walk(path.join(root, 'server'), (file) => /\.(ts|tsx)$/.test(file)),
  ...walk(path.join(root, 'scripts'), (file) => /\.(mjs|ts)$/.test(file)),
  ...walk(path.join(root, 'tests'), (file) => /\.(ts|tsx)$/.test(file)),
  path.join(root, 'server.ts'),
  path.join(root, 'index.html'),
].filter((file) => fs.existsSync(file));

const corpus = corpusFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Referência literal, respeitando fronteira de nome (`btn` não casa `btn-xs`). */
const usedLiteral = (name) =>
  new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(corpus);

/**
 * Nome montado em runtime: `ds-btn--${size}`, `calmon-orb--${state}`,
 * `'btn-' + size`. Devolve o prefixo que casou, ou null.
 */
const dynamicPrefix = (name) => {
  const prefixes = new Set();
  for (let index = 0; index < name.length; index += 1) {
    if (name[index] === '-') prefixes.add(name.slice(0, index + 1));
  }
  for (const prefix of prefixes) {
    // Só prefixos com separador forte: `calmon-${x}` é amplo demais para
    // provar que toda a família calmon-* está viva.
    if (!prefix.endsWith('--') && !prefix.endsWith('__')) continue;
    if (corpus.includes(`${prefix}\${`) || corpus.includes(`${prefix}' +`)) return prefix;
  }
  return null;
};

const report = {};
let total = 0;
for (const file of fs.readdirSync(STYLES).sort()) {
  if (!file.endsWith('.css') || file.endsWith('.module.css') || IGNORED_STYLE_FILES.has(file)) {
    continue;
  }
  const classes = classesOf(fs.readFileSync(path.join(STYLES, file), 'utf8'));
  const dead = [];
  const dynamic = [];
  for (const name of [...classes].sort()) {
    if (usedLiteral(name)) continue;
    const prefix = dynamicPrefix(name);
    if (prefix) {
      dynamic.push({ name, prefix });
      continue;
    }
    dead.push(name);
  }
  report[file] = { defined: classes.size, dead, dynamic };
  total += dead.length;
}

for (const [file, data] of Object.entries(report)) {
  console.log(
    `${file}: ${data.dead.length}/${data.defined} mortas, ${data.dynamic.length} dinâmicas`
  );
  for (const name of data.dead) console.log(`  .${name}`);
  for (const { name, prefix } of data.dynamic) console.log(`  (dinâmica) .${name} ← ${prefix}$…`);
}
console.log(`\nTotal de classes sem referência: ${total}`);

const jsonIndex = process.argv.indexOf('--json');
if (jsonIndex >= 0 && process.argv[jsonIndex + 1]) {
  const target = path.resolve(root, process.argv[jsonIndex + 1]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(report, null, 2), 'utf8');
  console.log(`Relatório em ${target}`);
}
