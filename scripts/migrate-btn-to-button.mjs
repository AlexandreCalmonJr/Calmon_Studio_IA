// Migra `<button className="btn ...">` para o `Button` do design system.
//
// Uso:
//   node scripts/migrate-btn-to-button.mjs            -> simula e lista o que mudaria
//   node scripts/migrate-btn-to-button.mjs --write    -> grava as mudanças
//
// Trata dois formatos:
//   1. className literal: "btn btn-primary btn-xs"
//   2. className em template com um ternário: `btn btn-xs ${cond ? 'btn-primary' : 'btn-ghost'}`
//
// Botão sem `type` dentro de <form> recebe `type="submit"` para manter o
// comportamento do HTML antigo. Casos fora desses dois formatos ficam no
// relatório para migração manual.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const write = process.argv.includes('--write');
const roots = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const targets = roots.length ? roots : ['frontend-antigo'];

const VARIANT = {
  'btn-primary': 'primary',
  'btn-secondary': 'secondary',
  'btn-outline': 'outline',
  'btn-ghost': 'ghost',
  'btn-danger': 'danger',
  'btn-danger-ghost': 'danger-ghost',
  'btn-success': 'success',
};

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      await walk(full, out);
    } else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      out.push(full);
    }
  }
  return out;
}

function formRanges(src) {
  const ranges = [];
  const stack = [];
  const re = /<form\b|\/form>/g;
  let match;
  while ((match = re.exec(src))) {
    if (match[0] === '<form') stack.push(match.index);
    else {
      const start = stack.pop();
      if (start !== undefined) ranges.push([start, match.index]);
    }
  }
  return ranges;
}

function findTagEnd(src, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (ch === '>' && depth === 0) return i;
  }
  return -1;
}

function parseClasses(classes) {
  let variant = null;
  let hasVariant = false;
  let size = null;
  let block = false;
  let icon = false;
  const extra = [];
  for (const cls of classes) {
    if (VARIANT[cls]) {
      variant = VARIANT[cls];
      hasVariant = true;
    }
    else if (cls === 'btn-xs') size = 'xs';
    else if (cls === 'btn-sm') size = 'sm';
    else if (cls === 'btn-lg') size = 'lg';
    else if (cls === 'btn-icon') {
      icon = true;
      size = size ?? 'sm';
    } else if (cls === 'btn-icon-sm') {
      icon = true;
      size = 'xs';
    } else if (cls === 'btn-icon-lg') {
      icon = true;
      size = 'lg';
    } else if (cls === 'btn-block') block = true;
    else if (cls === 'btn-start') extra.push('ds-btn--start');
    else if (cls === 'btn-between') extra.push('ds-btn--between');
    else if (cls === 'btn-pill') extra.push('ds-btn--pill');
    else extra.push(cls);
  }
  if (icon) extra.unshift('ds-btn--icon');
  return { variant, hasVariant, size, block, extra };
}

function splitTemplate(tpl) {
  // Localiza um único ${...} e devolve o texto antes, o conteúdo e o depois.
  const start = tpl.indexOf('${');
  if (start === -1) return null;
  let depth = 0;
  let i = start + 1;
  for (; i < tpl.length; i += 1) {
    if (tpl[i] === '{') depth += 1;
    else if (tpl[i] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) return null;
  return { before: tpl.slice(0, start), inner: tpl.slice(start + 2, i), after: tpl.slice(i + 1) };
}

function countOutsideQuotes(text, symbol) {
  let count = 0;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === symbol) {
      const next = text[i + 1];
      // Ignora optional chaining (?. e ??) na condição.
      if (symbol === '?' && (next === '.' || next === '?')) continue;
      count += 1;
    }
  }
  return count;
}

function parseTernary(inner) {
  if (countOutsideQuotes(inner, '?') !== 1) return null;
  const match = inner.match(/^([\s\S]*?)\?\s*'([^']*)'\s*:\s*'([^']*)'\s*$/);
  if (!match) return null;
  return { cond: match[1].trim(), a: match[2], b: match[3] };
}

function buildAttrs(where, fixedClasses, info, warn) {
  const fixed = parseClasses(fixedClasses);
  if (!info) {
    if (!fixed.hasVariant) warn.push(`${where}: sem variante em "btn ${fixedClasses.join(' ')}"`);
    const attrs = [`variant="${fixed.hasVariant ? fixed.variant : 'ghost'}"`];
    if (fixed.size) attrs.push(`size="${fixed.size}"`);
    if (fixed.block) attrs.push('block');
    if (fixed.extra.length) attrs.push(`className="${fixed.extra.join(' ')}"`);
    return attrs;
  }
  const a = parseClasses(info.a.split(/\s+/).filter(Boolean));
  const b = parseClasses(info.b.split(/\s+/).filter(Boolean));
  if (a.size && b.size && a.size !== b.size) return null;
  const size = fixed.size ?? a.size ?? b.size;
  let variantAttr;
  if (fixed.hasVariant) variantAttr = `variant="${fixed.variant}"`;
  else if (a.hasVariant && b.hasVariant) variantAttr = `variant={${info.cond} ? '${a.variant}' : '${b.variant}'}`;
  else {
    warn.push(`${where}: sem variante em "btn ${fixedClasses.join(' ')} ${info.cond} ? ${info.a} : ${info.b}"`);
    return null;
  }
  const attrs = [variantAttr];
  if (size) attrs.push(`size="${size}"`);
  if (fixed.block || a.block || b.block) attrs.push('block');
  const extraA = [...fixed.extra, ...a.extra].join(' ');
  const extraB = [...fixed.extra, ...b.extra].join(' ');
  if (extraA === extraB) {
    if (extraA) attrs.push(`className="${extraA}"`);
  } else {
    const left = extraA || 'undefined';
    const right = extraB || 'undefined';
    attrs.push(`className={${info.cond} ? ${extraA ? `'${extraA}'` : left} : ${extraB ? `'${extraB}'` : right}}`);
  }
  return attrs;
}

const report = [];
const warn = [];
const leftovers = [];
let total = 0;
const touchedFiles = [];

for (const root of targets) {
  for (const full of await walk(root)) {
    let src = await readFile(full, 'utf8');
    const forms = formRanges(src);
    let index = 0;
    let changed = 0;
    while ((index = src.indexOf('<button', index)) !== -1) {
      const after = src[index + 7];
      if (after && !/[\s>]/.test(after)) {
        index += 7;
        continue;
      }
      const end = findTagEnd(src, index + 7);
      if (end === -1) break;
      const tag = src.slice(index, end + 1);
      const literal = tag.match(/className="([^"]*)"/);
      const template = tag.match(/className=\{`([^`]*)`\}/s);
      const ternary = tag.match(/className=\{\s*([^{}`]+?)\s*\?\s*'([^']*)'\s*:\s*'([^']*)'\s*\}/s);
      let classes;
      let attrs;
      if (literal) {
        classes = literal[1].split(/\s+/).filter(Boolean);
        if (classes[0] !== 'btn') {
          index = end + 1;
          continue;
        }
        attrs = buildAttrs(full, classes.slice(1), null, warn);
      } else if (template) {
        const parts = splitTemplate(template[1]);
        if (!parts) {
          leftovers.push(full);
          index = end + 1;
          continue;
        }
        const before = parts.before.split(/\s+/).filter(Boolean);
        if (before[0] !== 'btn') {
          index = end + 1;
          continue;
        }
        const info = parseTernary(parts.inner);
        if (!info) {
          leftovers.push(full);
          index = end + 1;
          continue;
        }
        const afterClasses = parts.after.split(/\s+/).filter(Boolean);
        attrs = buildAttrs(full, [...before.slice(1), ...afterClasses], info, warn);
        if (!attrs) {
          leftovers.push(full);
          index = end + 1;
          continue;
        }
      } else if (ternary) {
        const legA = ternary[2].split(/\s+/).filter(Boolean);
        const legB = ternary[3].split(/\s+/).filter(Boolean);
        if (legA[0] !== 'btn' || legB[0] !== 'btn') {
          index = end + 1;
          continue;
        }
        attrs = buildAttrs(full, [], { cond: ternary[1].trim(), a: legA.slice(1).join(' '), b: legB.slice(1).join(' ') }, warn);
        if (!attrs) {
          leftovers.push(full);
          index = end + 1;
          continue;
        }
      } else {
        index = end + 1;
        continue;
      }
      const close = src.indexOf('</button>', end);
      if (close === -1) {
        report.push(`${full}: <button> sem fechamento`);
        index = end + 1;
        continue;
      }
      const inForm = forms.some(([start, stop]) => index > start && index < stop);
      if (inForm && !/\stype=/.test(tag)) attrs.unshift('type="submit"');

      const lineStart = src.lastIndexOf('\n', index) + 1;
      const baseIndent = (src.slice(lineStart, index).match(/^[ \t]*/) || [''])[0];
      const pad = `${baseIndent}  `;
      const newTag = tag
        .replace(/^<button/, '<Button')
        .replace(/\s*className=(?:"[^"]*"|\{`[\s\S]*?`\}|\{[^{}]*\})/, `\n${pad}${attrs.join(`\n${pad}`)}`);
      src = src.slice(0, index) + newTag + src.slice(end + 1, close) + '</Button>' + src.slice(close + 9);
      changed += 1;
      total += 1;
      index += newTag.length;
    }

    if (changed) {
      const rel = path.relative(path.dirname(full), 'frontend-antigo/components/ui').split(path.sep).join('/');
      const spec = rel.startsWith('.') ? rel : `./${rel}`;
      if (!new RegExp(`import\\s+\\{[^}]*\\bButton\\b[^}]*\\}\\s+from\\s+'${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`).test(src)) {
        const existing = src.match(/import\s+\{([^}]*)\}\s+from\s+'([^']*components\/ui)';/);
        if (existing && /\bButton\b/.test(existing[1])) {
          // já importa Button
        } else if (existing) {
          const names = existing[1].split(',').map((s) => s.trim()).filter(Boolean);
          names.push('Button');
          src = src.replace(existing[0], `import { ${names.join(', ')} } from '${existing[2]}';`);
        } else {
          const lines = src.split('\n');
          let last = -1;
          for (let i = 0; i < lines.length; i += 1) if (/^import .*;$/.test(lines[i])) last = i;
          lines.splice(last + 1, 0, `import { Button } from '${spec}';`);
          src = lines.join('\n');
        }
      }
      if (write) await writeFile(full, src);
      touchedFiles.push(`${full}: ${changed}`);
    }
  }
}

console.log(touchedFiles.join('\n'));
console.log(`\n${write ? 'MIGRADOS' : 'A MIGRAR'}: ${total} botão(ões) em ${touchedFiles.length} arquivo(s).`);
if (report.length) console.log(`\nAVISOS:\n${report.join('\n')}`);
if (warn.length) console.log(`\nSEM VARIANTE:\n${warn.join('\n')}`);
const uniqueLeft = [...new Set(leftovers)];
if (uniqueLeft.length) console.log(`\nMANUAL (formato não suportado):\n${uniqueLeft.join('\n')}`);
