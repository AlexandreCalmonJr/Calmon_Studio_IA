import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildNodeOpenApiSpec, NODE_OPENAPI_ROUTES } from './nodeOpenApi.ts';

test('docs/openapi/node.json is valid OpenAPI 3.1.0 and matches buildNodeOpenApiSpec()', () => {
  const filePath = path.resolve(process.cwd(), 'docs', 'openapi', 'node.json');
  assert.equal(fs.existsSync(filePath), true, 'docs/openapi/node.json must exist');

  const diskSpec = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const liveSpec = buildNodeOpenApiSpec();

  assert.equal(diskSpec.openapi, '3.1.0');
  // Várias operações podem compartilhar o mesmo path (ex.: GET + DELETE), então
  // comparamos com o conjunto de paths únicos das rotas declaradas.
  const uniquePaths = new Set(NODE_OPENAPI_ROUTES.map((route) => route.path));
  assert.equal(Object.keys(diskSpec.paths).length, uniquePaths.size);
  assert.deepEqual(diskSpec, liveSpec);
});

