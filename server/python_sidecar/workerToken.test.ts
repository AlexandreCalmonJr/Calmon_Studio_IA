import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureWorkerToken,
  pythonWorkerDataDir,
  readWorkerToken,
  workerTokenPath,
} from './workerToken.ts';

function withTempRoot(run: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-worker-token-'));
  const previous = process.env.INTERNAL_WORKER_TOKEN;
  delete process.env.INTERNAL_WORKER_TOKEN;
  try {
    run(root);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_WORKER_TOKEN;
    else process.env.INTERNAL_WORKER_TOKEN = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('ensureWorkerToken cria, persiste e publica o token', () => {
  withTempRoot((root) => {
    assert.equal(readWorkerToken(root), null);

    const token = ensureWorkerToken(root);
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(process.env.INTERNAL_WORKER_TOKEN, token);

    // Idempotente: segunda chamada reaproveita o mesmo arquivo.
    assert.equal(ensureWorkerToken(root), token);
    assert.equal(fs.readFileSync(workerTokenPath(root), 'utf8').trim(), token);
    assert.equal(workerTokenPath(root), path.join(pythonWorkerDataDir(root), '.worker-token'));
  });
});

test('readWorkerToken lê o arquivo criado pelo processo Python', () => {
  withTempRoot((root) => {
    const filePath = workerTokenPath(root);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'token-do-python\n', 'utf8');

    assert.equal(readWorkerToken(root), 'token-do-python');
    // ensure não sobrescreve o token já existente.
    assert.equal(ensureWorkerToken(root), 'token-do-python');
  });
});

test('env INTERNAL_WORKER_TOKEN tem precedência sobre o arquivo', () => {
  withTempRoot((root) => {
    const filePath = workerTokenPath(root);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'do-arquivo', 'utf8');

    process.env.INTERNAL_WORKER_TOKEN = 'do-ambiente';
    assert.equal(readWorkerToken(root), 'do-ambiente');
  });
});
