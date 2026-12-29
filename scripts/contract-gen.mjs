#!/usr/bin/env node
/**
 * Gera o contrato do worker Python a partir do FastAPI.
 *
 *   node scripts/contract-gen.mjs          # grava openapi.json + tipos TS
 *   node scripts/contract-gen.mjs --check  # falha se os artefatos estiverem
 *                                          # desatualizados (gate de CI)
 *
 * Artefatos:
 *   services/python-worker/openapi.json        (fonte, gerada do app)
 *   src/shared/contracts/pythonWorker.ts       (tipos TS gerados)
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_DIR = path.join(ROOT, 'services', 'python-worker');
const OPENAPI_PATH = path.join(WORKER_DIR, 'openapi.json');
const TYPES_PATH = path.join(ROOT, 'frontend-antigo', 'shared', 'contracts', 'pythonWorker.ts');
const IS_WINDOWS = process.platform === 'win32';
const CHECK = process.argv.includes('--check');

function venvPython() {
  const candidate = IS_WINDOWS
    ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, '.venv', 'bin', 'python3');
  return fs.existsSync(candidate) ? candidate : null;
}

function resolvePython() {
  const explicit = (process.env.PYTHON_BIN || '').trim();
  if (explicit) return { command: explicit, args: [] };
  const venv = venvPython();
  if (venv) return { command: venv, args: [] };
  return IS_WINDOWS ? { command: 'py', args: ['-3'] } : { command: 'python3', args: [] };
}

function readOpenApiFromApp() {
  const { command, args } = resolvePython();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-contract-'));
  const script = [
    'import json',
    'from app.main import app',
    'print(json.dumps(app.openapi(), ensure_ascii=True, indent=2, sort_keys=True))',
  ].join('\n');

  const result = spawnSync(command, [...args, '-c', script], {
    cwd: WORKER_DIR,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHON_WORKER_DATA_DIR: dataDir,
    },
  });

  fs.rmSync(dataDir, { recursive: true, force: true });

  if (result.status !== 0) {
    console.error('✖ Não foi possível gerar o OpenAPI do worker Python.');
    console.error((result.stderr || result.stdout || '').trim().slice(-1500));
    console.error('\n  Dica: rode `npm run sidecar:install` antes do contrato.');
    process.exit(1);
  }

  try {
    return JSON.parse(result.stdout);
  } catch {
    console.error('✖ O worker não devolveu JSON válido.');
    console.error(String(result.stdout || '').slice(-800));
    process.exit(1);
  }
}

function refName(ref) {
  return String(ref).split('/').pop();
}

function needsParens(type) {
  return type.includes('|') || type.includes('=>');
}

function typeOf(schema, indent = '  ') {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) return `PythonWorkerSchemas['${refName(schema.$ref)}']`;
  if (Array.isArray(schema.anyOf)) {
    return [...new Set(schema.anyOf.map((item) => typeOf(item, indent)))].join(' | ');
  }
  if (Array.isArray(schema.oneOf)) {
    return [...new Set(schema.oneOf.map((item) => typeOf(item, indent)))].join(' | ');
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  }
  if (Array.isArray(schema.type)) {
    return [...new Set(schema.type.map((type) => typeOf({ ...schema, type }, indent)))].join(' | ');
  }

  switch (schema.type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const item = typeOf(schema.items, indent);
      return needsParens(item) ? `(${item})[]` : `${item}[]`;
    }
    case 'object': {
      if (schema.properties && Object.keys(schema.properties).length > 0) {
        const required = new Set(schema.required || []);
        const lines = Object.keys(schema.properties)
          .sort()
          .map((key) => {
            const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
            const optional = required.has(key) ? '' : '?';
            return `${indent}  ${safeKey}${optional}: ${typeOf(schema.properties[key], `${indent}  `)};`;
          });
        return `{\n${lines.join('\n')}\n${indent}}`;
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        return `Record<string, ${typeOf(schema.additionalProperties, indent)}>`;
      }
      return 'Record<string, unknown>';
    }
    default:
      return 'unknown';
  }
}

function buildTypes(openapi) {
  const version = openapi?.info?.version || 'unknown';
  const schemas = openapi?.components?.schemas || {};
  const paths = openapi?.paths || {};

  const lines = [];
  lines.push('/**');
  lines.push(' * AUTO-GENERATED por scripts/contract-gen.mjs — não edite à mão.');
  lines.push(' * Fonte: services/python-worker/openapi.json (FastAPI).');
  lines.push(' */');
  lines.push('');
  lines.push(`export const PYTHON_WORKER_CONTRACT_VERSION = ${JSON.stringify(version)};`);
  lines.push('');
  lines.push('export interface PythonWorkerSchemas {');

  for (const name of Object.keys(schemas).sort()) {
    lines.push(`  ${name}: ${typeOf(schemas[name], '  ')};`);
  }

  lines.push('}');
  lines.push('');
  lines.push('export interface PythonWorkerRoutes {');

  for (const route of Object.keys(paths).sort()) {
    const operations = paths[route] || {};
    for (const method of Object.keys(operations).sort()) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const operation = operations[method] || {};
      const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
      const responseSchema =
        operation.responses?.['200']?.content?.['application/json']?.schema ||
        operation.responses?.['201']?.content?.['application/json']?.schema;

      lines.push(`  ${JSON.stringify(route)}: {`);
      lines.push(`    method: ${JSON.stringify(method.toUpperCase())};`);
      lines.push(`    request: ${bodySchema ? typeOf(bodySchema, '    ') : 'undefined'};`);
      lines.push(`    response: ${responseSchema ? typeOf(responseSchema, '    ') : 'unknown'};`);
      lines.push('  };');
    }
  }

  lines.push('}');
  lines.push('');
  lines.push('export type PythonWorkerRoute = keyof PythonWorkerRoutes;');
  lines.push("export type PythonWorkerRequest<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['request'];");
  lines.push("export type PythonWorkerResponse<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['response'];");
  lines.push("export type PythonWorkerMethod<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['method'];");
  lines.push('');

  return lines.join('\n');
}

function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/** Compara conteúdo independente de CRLF/LF (Windows vs. checkout do git). */
function normalizeEol(text) {
  return text.replace(/\r\n?/g, '\n');
}

function normalizeJson(value) {
  return JSON.stringify(value, null, 2);
}

function main() {
  const openapi = readOpenApiFromApp();
  const openapiText = `${normalizeJson(openapi)}\n`;
  const typesText = buildTypes(openapi);

  const routeCount = Object.keys(openapi.paths || {}).length;
  const schemaCount = Object.keys(openapi.components?.schemas || {}).length;

  if (CHECK) {
    const currentOpenapi = readIfExists(OPENAPI_PATH);
    const currentTypes = readIfExists(TYPES_PATH);
    const problems = [];

    if (currentOpenapi === null) {
      problems.push('services/python-worker/openapi.json ausente');
    } else if (normalizeJson(JSON.parse(currentOpenapi)) !== normalizeJson(openapi)) {
      problems.push('openapi.json desatualizado');
    }

    if (currentTypes === null) {
      problems.push('frontend-antigo/shared/contracts/pythonWorker.ts ausente');
    } else if (normalizeEol(currentTypes).trim() !== normalizeEol(typesText).trim()) {
      problems.push('tipos TS desatualizados');
    }

    if (problems.length > 0) {
      console.error(`✖ Contrato Node ↔ Python divergente: ${problems.join('; ')}`);
      console.error('  Rode `npm run contract:gen` e faça commit dos artefatos.');
      process.exit(1);
    }

    console.log(`✔ Contrato em dia (${routeCount} rotas, ${schemaCount} schemas).`);
    return;
  }

  fs.mkdirSync(path.dirname(TYPES_PATH), { recursive: true });
  fs.writeFileSync(OPENAPI_PATH, openapiText, 'utf8');
  fs.writeFileSync(TYPES_PATH, typesText, 'utf8');
  console.log(`✔ Contrato gerado: ${routeCount} rotas, ${schemaCount} schemas.`);
  console.log(`  ${path.relative(ROOT, OPENAPI_PATH)}`);
  console.log(`  ${path.relative(ROOT, TYPES_PATH)}`);
}

main();
