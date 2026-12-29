import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), 'frontend-antigo');

function walkCss(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkCss(full, out);
    } else if (entry.name.endsWith('.css')) {
      out.push(full);
    }
  }
  return out;
}

const cssFiles = walkCss(ROOT);
const violations = [];

for (const file of cssFiles) {
  const rel = path.relative(process.cwd(), file).split(path.sep).join('/');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (/!important\b/i.test(line)) {
      violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
    }
  });
}

if (violations.length > 0) {
  console.error(`[lint:css] Proibido uso de !important em CSS (${violations.length} ocorrência(s)):`);
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}

console.log(`[lint:css] OK (${cssFiles.length} arquivo(s) CSS verificados, 0 !important).`);

