#!/usr/bin/env node
/**
 * Auditoria do contrato de intenções do Modo Assistente.
 *
 * Compara as três fontes de verdade:
 *   1. catálogo JSON (src/services/assistant/intents/*.json);
 *   2. regras do detector (intentDetector.ts);
 *   3. handlers do executor (server/routes/assistantIntents/*).
 *
 * Uso:
 *   npm run audit:assistant          # relatório + falha se houver divergência
 *   npm run audit:assistant:strict   # idem (falha mesmo com divergência documentada)
 *   node scripts/audit-assistant-intents.mjs --json
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Executado com `tsx` (npm run audit:assistant), que já resolve os imports .ts.
const root = process.cwd();
const intentDir = path.join(root, 'frontend-antigo/services/assistant/intents');

const catalogModule = await import(pathToFileURL(path.join(intentDir, 'intentCatalog.ts')).href);
const detectorModule = await import(pathToFileURL(path.join(intentDir, 'intentDetector.ts')).href);
const handlersModule = await import(
  pathToFileURL(path.join(root, 'server/routes/assistantIntents/index.ts')).href
);

const catalogNames = catalogModule.ALL_INTENTS.map((intent) => intent.name);
const catalog = new Set(catalogNames);
const detected = new Set(detectorModule.DETECTABLE_INTENT_NAMES);
const handled = new Set(Object.keys(handlersModule.ASSISTANT_INTENT_HANDLERS));

/** Intenções internas: existem no executor, mas não são pedidas pelo usuário. */
const INTERNAL = new Set(['fallback', 'unknown']);

const diff = {
  catalogWithoutRule: [...catalog]
    .filter((name) => !detected.has(name) && !INTERNAL.has(name))
    .sort(),
  catalogWithoutHandler: [...catalog].filter((name) => !handled.has(name)).sort(),
  ruleWithoutCatalog: [...detected].filter((name) => !catalog.has(name)).sort(),
  handlerWithoutRule: [...handled].filter((name) => !detected.has(name) && !INTERNAL.has(name)).sort(),
  duplicateCatalogNames: [...new Set(catalogNames.filter((name, i) => catalogNames.indexOf(name) !== i))],
};

const divergent = Object.values(diff).some((list) => list.length > 0);

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify(
      {
        counts: { catalog: catalog.size, detector: detected.size, handlers: handled.size },
        diff,
      },
      null,
      2
    )
  );
} else {
  const byCategory = catalogModule.INTENT_CATEGORIES.map(
    (category) => `${category.category}: ${category.intents.length}`
  );
  console.log('Catálogo por categoria:');
  for (const line of byCategory) console.log(`  - ${line}`);
  console.log(
    `\nContagem: catálogo=${catalog.size} · detector=${detected.size} · handlers=${handled.size}`
  );
  const sections = {
    'Catálogo sem regra no detector': diff.catalogWithoutRule,
    'Catálogo sem handler no executor': diff.catalogWithoutHandler,
    'Regra do detector sem entrada no catálogo': diff.ruleWithoutCatalog,
    'Handler sem regra (órfão)': diff.handlerWithoutRule,
    'Nomes duplicados no catálogo': diff.duplicateCatalogNames,
  };
  for (const [label, list] of Object.entries(sections)) {
    console.log(`\n${label}: ${list.length === 0 ? 'ok' : list.join(', ')}`);
  }
}

if (divergent) {
  console.error('\nDivergência de contrato encontrada.');
  process.exitCode = 1;
}
