/**
 * Token interno compartilhado entre Node e o worker Python.
 *
 * Antes o token era opcional: sem `INTERNAL_WORKER_TOKEN` o worker aceitava
 * qualquer requisição. Agora os dois lados usam o mesmo arquivo
 * (`.calmon-brain/python-worker/.worker-token`), criado sob demanda. Assim o
 * worker funciona fechado por padrão, sem exigir configuração manual, e um
 * start manual (fora do supervisor) continua funcionando.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function pythonWorkerDataDir(appRoot: string = process.cwd()): string {
  return path.join(appRoot, '.calmon-brain', 'python-worker');
}

export function workerTokenPath(appRoot: string = process.cwd()): string {
  return path.join(pythonWorkerDataDir(appRoot), '.worker-token');
}

function readTokenFile(filePath: string): string | null {
  try {
    const value = fs.readFileSync(filePath, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

/** Lê o token efetivo: env tem precedência, depois o arquivo compartilhado. */
export function readWorkerToken(appRoot: string = process.cwd()): string | null {
  const fromEnv = (process.env.INTERNAL_WORKER_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  return readTokenFile(workerTokenPath(appRoot));
}

/**
 * Garante que existe um token e o publica em `process.env.INTERNAL_WORKER_TOKEN`
 * (usado pelo cliente HTTP e herdado pelo processo Python via `spawn`).
 */
export function ensureWorkerToken(appRoot: string = process.cwd()): string {
  const existing = readWorkerToken(appRoot);
  if (existing) {
    if (!(process.env.INTERNAL_WORKER_TOKEN || '').trim()) {
      process.env.INTERNAL_WORKER_TOKEN = existing;
    }
    return existing;
  }

  const token = crypto.randomBytes(32).toString('hex');
  const filePath = workerTokenPath(appRoot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  process.env.INTERNAL_WORKER_TOKEN = token;
  return token;
}
