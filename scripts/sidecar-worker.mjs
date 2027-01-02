#!/usr/bin/env node
/**
 * Sobe o Worker Python (FastAPI/Uvicorn) usando o interpretador do projeto.
 *
 * Ordem de resolução do interpretador (igual ao contrato de testes):
 *   1. `PYTHON_BIN` (explícito)
 *   2. `.venv` do projeto
 *   3. `python` no Windows / `python3` no POSIX
 *
 * Uso: `npm run sidecar:worker`
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WINDOWS = process.platform === 'win32';
const VENV_PYTHON = IS_WINDOWS
  ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
  : path.join(ROOT, '.venv', 'bin', 'python3');
const WORKER_DIR = path.join(ROOT, 'services', 'python-worker');

function resolvePython() {
  const explicit = (process.env.PYTHON_BIN || '').trim();
  if (explicit) return { command: explicit, args: [] };
  if (fs.existsSync(VENV_PYTHON)) return { command: VENV_PYTHON, args: [] };
  return IS_WINDOWS
    ? { command: 'python', args: [] }
    : { command: 'python3', args: [] };
}

const python = resolvePython();
const port = (process.env.PYTHON_WORKER_PORT || '8001').trim() || '8001';
const child = spawn(
  python.command,
  [
    ...python.args,
    '-m',
    'uvicorn',
    'app.main:app',
    '--host',
    '127.0.0.1',
    '--port',
    port,
  ],
  { cwd: WORKER_DIR, env: process.env, stdio: 'inherit' }
);

child.on('error', (error) => {
  console.error(`Falha ao iniciar o Worker Python (${python.command}): ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
