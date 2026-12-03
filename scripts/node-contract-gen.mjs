#!/usr/bin/env node
/**
 * Gera e verifica o contrato OpenAPI da API Node a partir dos schemas Zod.
 *
 *   tsx scripts/node-contract-gen.mjs          # grava docs/openapi/node.json
 *   tsx scripts/node-contract-gen.mjs --check  # falha se estiver desatualizado
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNodeOpenApiSpec } from '../server/security/nodeOpenApi.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_PATH = path.join(ROOT, 'docs', 'openapi', 'node.json');
const CHECK = process.argv.includes('--check');

function normalizeJson(value) {
  return JSON.stringify(value, null, 2);
}

function main() {
  const spec = buildNodeOpenApiSpec();
  const specText = `${normalizeJson(spec)}\n`;
  const routeCount = Object.keys(spec.paths || {}).length;
  const schemaCount = Object.keys(spec.components?.schemas || {}).length;

  if (CHECK) {
    let current = null;
    try {
      current = fs.readFileSync(OUTPUT_PATH, 'utf8');
    } catch {
      current = null;
    }
    if (current === null || normalizeJson(JSON.parse(current)) !== normalizeJson(spec)) {
      console.error('✖ Contrato OpenAPI do Node desatualizado ou ausente (docs/openapi/node.json).');
      console.error('  Rode `npm run contract:node:gen` e faça commit do arquivo.');
      process.exit(1);
    }
    console.log(`✔ Contrato Node OpenAPI em dia (${routeCount} rotas, ${schemaCount} schemas).`);
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, specText, 'utf8');
  console.log(`✔ Contrato Node OpenAPI gerado: ${routeCount} rotas, ${schemaCount} schemas.`);
  console.log(`  ${path.relative(ROOT, OUTPUT_PATH)}`);
}

main();

