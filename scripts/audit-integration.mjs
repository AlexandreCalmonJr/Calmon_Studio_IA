#!/usr/bin/env node
/**
 * Inventário estático de integração Frontend ↔ Backend.
 *
 * Uso:
 *   node scripts/audit-integration.mjs          # relatório legível
 *   node scripts/audit-integration.mjs --json   # saída JSON
 *
 * Heurística: compara método + path normalizado. URLs montadas em runtime
 * (ternário, variável, wrapper) podem gerar falso positivo — ver
 * docs/referencia/AUDITORIA_INTEGRACAO_FRONTEND_BACKEND_2026-12-05.md §7.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-server', '.git', '.venv', 'release', 'build']);
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// ---------- Backend ----------
const backend = [];
const routeFiles = [
  ...walk(path.join(ROOT, 'server', 'routes')),
  path.join(ROOT, 'server', 'brain', 'brainRouter.ts'),
  path.join(ROOT, 'server', 'control-plane', 'controlPlaneRouter.ts'),
];

for (const file of routeFiles) {
  if (!fs.existsSync(file) || !file.endsWith('.ts')) continue;
  const text = fs.readFileSync(file, 'utf8');
  const prefix = file.endsWith(path.join('brain', 'brainRouter.ts')) ? '/api/v1/brain' : '/api/v1';
  const re = /\b(?:router|app)\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g;
  let m;
  while ((m = re.exec(text))) {
    if (!m[3].startsWith('/')) continue;
    backend.push({ method: m[1].toUpperCase(), path: prefix + m[3], file: rel(file), line: lineOf(text, m.index) });
  }
}

const serverFile = path.join(ROOT, 'server.ts');
if (fs.existsSync(serverFile)) {
  const text = fs.readFileSync(serverFile, 'utf8');
  const re = /\bapp\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g;
  let m;
  while ((m = re.exec(text))) {
    backend.push({ method: m[1].toUpperCase(), path: m[3], file: 'server.ts', line: lineOf(text, m.index) });
  }
}

// ---------- Frontend ----------
const frontend = [];
const TEMPLATE_BASE = /\$\{(?:API_BASE|getApiBase\(\)|apiBase|baseUrl|serverBase)\}/g;
const CONCAT_CALL = /\b(?:API_BASE|getApiBase\(\))\s*\+\s*(['"])(\/[^'"]*)\1/g;
const PAIRED_HOST = /\$\{pairedHost\}(\/api\/[^'"`\n]*)/g;
const LITERAL_CALL = /\b(apiFetch|fetch|getJson|postJson|putJson|patchJson|deleteJson|requestJson)\(\s*(['"`])(\/[^'"`\n]*)\2/g;
const HELPER_METHOD = {
  getJson: 'GET', postJson: 'POST', putJson: 'PUT', patchJson: 'PATCH', deleteJson: 'DELETE',
  apiFetch: null, fetch: null, requestJson: null,
};

/** Recorta a chamada que contém `index` para ler `method:` no mesmo escopo. */
function callSlice(text, index) {
  const atIdentifier = /[A-Za-z_]/.test(text[index] || '');
  let open = atIdentifier ? text.indexOf('(', index) : -1;
  if (open < 0 || open - index > 80) open = text.lastIndexOf('(', index);
  if (open < 0 || index - open > 300) return text.slice(index, index + 200);
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    if (ch === ')' || ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return text.slice(open, Math.min(text.length, open + 400));
}

for (const file of walk(path.join(ROOT, 'frontend-antigo'))) {
  const text = fs.readFileSync(file, 'utf8');
  const filePath = rel(file);
  if (filePath.includes('brainArchitectureEngine')) continue; // catálogo documental

  const push = (method, fullPath, index) => {
    frontend.push({ method: method.toUpperCase(), path: fullPath, file: filePath, line: lineOf(text, index) });
  };
  const methodAt = (index) => {
    const match = callSlice(text, index).match(/method:\s*['"](\w+)['"]/);
    return match ? match[1].toUpperCase() : 'GET';
  };
  const cleanPath = (raw) => {
    let value = raw.split('?')[0].split('#')[0];
    value = value.replace(/(?<!\/)\$\{[^}]*\}?/g, '');
    return value;
  };

  for (const [regex, kind] of [[TEMPLATE_BASE, 'base'], [CONCAT_CALL, 'concat']]) {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(text))) {
      const raw = kind === 'base'
        ? (text.slice(m.index + m[0].length).match(/^[^'"`\n]*/) || [''])[0]
        : m[2];
      const cleaned = cleanPath(raw);
      if (!cleaned.startsWith('/')) continue;
      push(methodAt(m.index), cleaned.startsWith('/api/') ? cleaned : `/api/v1${cleaned}`, m.index);
    }
  }

  PAIRED_HOST.lastIndex = 0;
  let pm;
  while ((pm = PAIRED_HOST.exec(text))) {
    push(methodAt(pm.index), `LEGACY_PAIRED${cleanPath(pm[1])}`, pm.index);
  }

  LITERAL_CALL.lastIndex = 0;
  let lm;
  while ((lm = LITERAL_CALL.exec(text))) {
    const cleaned = cleanPath(lm[3]);
    if (!cleaned.startsWith('/')) continue;
    const helper = lm[1];
    if (cleaned.startsWith('/api/')) push(methodAt(lm.index), cleaned, lm.index);
    else if (HELPER_METHOD[helper] !== null) push(HELPER_METHOD[helper], `/api/v1${cleaned}`, lm.index);
    // fetch('/health') = raiz, não API
  }
}

// ---------- Diff ----------
const normalize = (value) => value
  .replace(/\$\{[^}]*\}?/g, ':p')
  .replace(/:[A-Za-z0-9_]+/g, ':p')
  .replace(/\/+$/, '')
  .toLowerCase();
const keyOf = (item) => `${item.method} ${normalize(item.path)}`;

function groupBy(items) {
  const map = new Map();
  for (const item of items) {
    if (!map.has(keyOf(item))) map.set(keyOf(item), []);
    map.get(keyOf(item)).push(item);
  }
  return map;
}

const backendMap = groupBy(backend);
const frontendMap = groupBy(frontend);
const seen = new Set();
const backendOnly = backend.filter((item) => {
  if (frontendMap.has(keyOf(item)) || seen.has(keyOf(item))) return false;
  seen.add(keyOf(item));
  return true;
});
const seenFront = new Set();
const frontendOnly = frontend.filter((item) => {
  if (backendMap.has(keyOf(item)) || seenFront.has(keyOf(item))) return false;
  seenFront.add(keyOf(item));
  return true;
});

// ---------- API exports sem consumidor ----------
const srcFiles = walk(path.join(ROOT, 'frontend-antigo'));
const apiExports = [];
for (const file of srcFiles) {
  const filePath = rel(file);
  if (!filePath.startsWith('frontend-antigo/services/api/')) continue;
  const text = fs.readFileSync(file, 'utf8');
  const re = /export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g;
  let m;
  while ((m = re.exec(text))) apiExports.push({ name: m[1], file: filePath, line: lineOf(text, m.index) });
}
const used = new Set();
for (const file of srcFiles) {
  const filePath = rel(file);
  if (filePath.startsWith('frontend-antigo/services/api/')) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const item of apiExports) {
    if (new RegExp(`\\b${item.name}\\b`).test(text)) used.add(item.name);
  }
}
const unusedApi = apiExports.filter((item) => !used.has(item.name));

const byDomain = (items) => {
  const out = {};
  for (const item of items) {
    const domain = item.path.split('/')[3] || '(root)';
    (out[domain] ||= []).push(item);
  }
  return out;
};

const result = {
  counts: {
    backend: backend.length,
    backendUnique: backendMap.size,
    frontendCalls: frontend.length,
    frontendUnique: frontendMap.size,
    backendOnly: backendOnly.length,
    frontendOnly: frontendOnly.length,
    apiExports: apiExports.length,
    unusedApiExports: unusedApi.length,
  },
  backendOnly,
  frontendOnly,
  unusedApi,
  backendOnlyByDomain: byDomain(backendOnly),
  frontendOnlyByDomain: byDomain(frontendOnly),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

console.log(JSON.stringify(result.counts, null, 2));
console.log('\n=== BACKEND SEM CHAMADA ===');
for (const [domain, items] of Object.entries(result.backendOnlyByDomain).sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n[${domain}] ${items.length}`);
  for (const item of items) console.log(`  ${item.method.padEnd(6)} ${item.path}  (${item.file}:${item.line})`);
}
console.log('\n=== FRONTEND SEM ROTA ===');
for (const [domain, items] of Object.entries(result.frontendOnlyByDomain)) {
  console.log(`\n[${domain}] ${items.length}`);
  for (const item of items) console.log(`  ${item.method.padEnd(6)} ${item.path}  (${item.file}:${item.line})`);
}
console.log('\n=== API EXPORTS SEM CONSUMIDOR ===');
for (const item of unusedApi) console.log(`  ${item.name}  (${item.file}:${item.line})`);
