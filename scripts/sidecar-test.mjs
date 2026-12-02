#!/usr/bin/env node
/**
 * Roda a suíte pytest do worker Python.
 *
 * Ordem de resolução do interpretador (igual ao contrato):
 *   1. `PYTHON_BIN` (explícito)
 *   2. `.venv` do projeto
 *   3. `py -3` no Windows / `python3` no POSIX
 *
 * Instala `requirements-dev.txt` automaticamente quando o pytest não existe.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WINDOWS = process.platform === 'win32';
const VENV_PYTHON = IS_WINDOWS
  ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
  : path.join(ROOT, '.venv', 'bin', 'python3');
const WORKER_DIR = path.join(ROOT, 'services', 'python-worker');
const DEV_REQUIREMENTS = path.join(WORKER_DIR, 'requirements-dev.txt');

function fail(message, hint) {
  console.error(`\n✖ ${message}`);
  if (hint) console.error(`  ${hint}`);
  process.exit(1);
}

function resolvePython() {
  const explicit = (process.env.PYTHON_BIN || '').trim();
  if (explicit) return { command: explicit, args: [] };
  if (fs.existsSync(VENV_PYTHON)) return { command: VENV_PYTHON, args: [] };
  return IS_WINDOWS ? { command: 'py', args: ['-3'] } : { command: 'python3', args: [] };
}

const python = resolvePython();

const pytestCheck = spawnSync(python.command, [...python.args, '-m', 'pytest', '--version'], {
  stdio: 'ignore',
});
if (pytestCheck.status !== 0) {
  console.log('▶ instalando dependências de teste do worker...');
  const install = spawnSync(
    python.command,
    [...python.args, '-m', 'pip', 'install', '-r', DEV_REQUIREMENTS],
    { cwd: ROOT, stdio: 'inherit' }
  );
  if (install.status !== 0) {
    fail('Falha ao instalar pytest.', `Verifique ${DEV_REQUIREMENTS}.`);
  }
}

const run = spawnSync(
  python.command,
  [...python.args, '-m', 'pytest', ...process.argv.slice(2)],
  { cwd: WORKER_DIR, stdio: 'inherit' }
);

if (run.error) fail(`Não foi possível executar ${python.command}: ${run.error.message}`);
process.exit(run.status ?? 1);
