import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PYTHON_WORKER_URL,
  normalizeWorkerUrl,
  resolvePythonWorkerPort,
  resolvePythonWorkerUrl,
} from './workerEndpoint.ts';

test('resolvePythonWorkerUrl aceita as duas variáveis históricas', () => {
  assert.equal(resolvePythonWorkerUrl({}), DEFAULT_PYTHON_WORKER_URL);
  assert.equal(
    resolvePythonWorkerUrl({ PYTHON_SIDECAR_URL: 'http://127.0.0.1:9100/' }),
    'http://127.0.0.1:9100'
  );
  assert.equal(
    resolvePythonWorkerUrl({ PYTHON_WORKER_URL: 'http://127.0.0.1:9200' }),
    'http://127.0.0.1:9200'
  );
  // PYTHON_SIDECAR_URL tem precedência quando as duas existem.
  assert.equal(
    resolvePythonWorkerUrl({
      PYTHON_SIDECAR_URL: 'http://127.0.0.1:9100',
      PYTHON_WORKER_URL: 'http://127.0.0.1:9200',
    }),
    'http://127.0.0.1:9100'
  );
});

test('normalizeWorkerUrl completa esquema e remove barra final', () => {
  assert.equal(normalizeWorkerUrl('127.0.0.1:8001'), 'http://127.0.0.1:8001');
  assert.equal(normalizeWorkerUrl('https://worker.local///'), 'https://worker.local');
  assert.equal(normalizeWorkerUrl('   '), DEFAULT_PYTHON_WORKER_URL);
});

test('resolvePythonWorkerPort extrai a porta efetiva', () => {
  assert.equal(resolvePythonWorkerPort({}), 8001);
  assert.equal(resolvePythonWorkerPort({ PYTHON_WORKER_URL: 'http://127.0.0.1:9123' }), 9123);
  assert.equal(resolvePythonWorkerPort({ PYTHON_WORKER_URL: 'https://worker.local' }), 443);
  assert.equal(resolvePythonWorkerPort({ PYTHON_WORKER_URL: 'http://worker.local' }), 80);
});
