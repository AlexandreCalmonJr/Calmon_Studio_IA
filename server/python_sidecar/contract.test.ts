/**
 * Teste de contrato Node ↔ Python (estático).
 *
 * Garante que os artefatos gerados (`openapi.json` + tipos TS) refletem o
 * worker real e que o cliente Node só usa rotas declaradas. Mudanças no
 * FastAPI que não passarem por `npm run contract:gen` quebram aqui e em
 * `npm run contract:check`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import openapi from '../../services/python-worker/openapi.json' with { type: 'json' };
import { PYTHON_WORKER_CONTRACT_VERSION } from '../../frontend-antigo/shared/contracts/pythonWorker.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES_FILE = path.join(ROOT, 'src', 'shared', 'contracts', 'pythonWorker.ts');

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

function openApiRoutes(): Array<{ path: string; method: string }> {
  return Object.entries(openapi.paths).flatMap(([route, operations]) =>
    Object.keys(operations as Record<string, unknown>)
      .filter((method) => (HTTP_METHODS as readonly string[]).includes(method))
      .map((method) => ({ path: route, method: method.toUpperCase() }))
  );
}

function typedRoutes(): Array<{ path: string; method: string }> {
  const source = fs.readFileSync(TYPES_FILE, 'utf8');
  const block = source.slice(
    source.indexOf('export interface PythonWorkerRoutes'),
    source.indexOf('export type PythonWorkerRoute')
  );
  const routes: Array<{ path: string; method: string }> = [];
  for (const match of block.matchAll(
    /"([^"]+)":\s*\{\s*method:\s*"([A-Z]+)";/g
  )) {
    routes.push({ path: match[1], method: match[2] });
  }
  return routes;
}

test('openapi.json é JSON válido com versão e título', () => {
  assert.equal(typeof openapi.openapi, 'string');
  assert.ok(openapi.openapi.startsWith('3.'));
  assert.equal(openapi.info.version, PYTHON_WORKER_CONTRACT_VERSION);
  assert.ok(openapi.info.title.length > 0);
});

test('versão do contrato bate com o pacote Python', () => {
  const initPy = fs.readFileSync(
    path.join(ROOT, 'services', 'python-worker', 'app', '__init__.py'),
    'utf8'
  );
  const match = initPy.match(/__version__\s*=\s*["']([^"']+)["']/);
  assert.ok(match, '__version__ não encontrado em app/__init__.py');
  assert.equal(match![1], PYTHON_WORKER_CONTRACT_VERSION);
});

test('tipos TS e OpenAPI declaram exatamente as mesmas rotas', () => {
  const fromOpenApi = openApiRoutes()
    .map((route) => `${route.method} ${route.path}`)
    .sort();
  const fromTypes = typedRoutes()
    .map((route) => `${route.method} ${route.path}`)
    .sort();

  assert.deepEqual(fromTypes, fromOpenApi);
});

test('rotas usadas pelo cliente Node estão declaradas', () => {
  const known = new Set(
    openApiRoutes().map((route) => `${route.method} ${route.path}`)
  );

  const consumers = [
    'server/routes/workspaceRouter.ts',
    'server/routes/voiceCompanionRouter.ts',
    'server/routes/modelsRouter.ts',
    'server/routes/systemRouter.ts',
  ];

  const used = new Set<string>();
  for (const relative of consumers) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    for (const match of source.matchAll(/callPythonWorker(?:Json<[^>]*>|Route)?\(\s*'([^']+)'/g)) {
      used.add(match[1]);
    }
  }

  assert.ok(used.size > 0, 'nenhuma chamada ao worker encontrada nos consumidores');
  for (const route of used) {
    assert.ok(
      [...known].some((entry) => entry.endsWith(` ${route}`)),
      `rota ${route} chamada pelo Node não existe no contrato`
    );
  }
});

test('endpoints críticos têm request/response tipados', () => {
  const schemas = openapi.components.schemas as Record<string, unknown>;
  for (const name of [
    'EmbeddingRequest',
    'EmbeddingsResponse',
    'TtsRequest',
    'TtsResponse',
    'VoiceTranscribeRequest',
    'VoiceTranscribeResponse',
  ]) {
    assert.ok(name in schemas, `schema ${name} ausente`);
  }

  const embeddings = openapi.paths['/embeddings'].post;
  assert.ok(embeddings.requestBody);
  assert.ok(embeddings.responses['200']);
});
