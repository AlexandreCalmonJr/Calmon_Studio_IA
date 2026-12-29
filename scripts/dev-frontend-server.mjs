import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontendRoot = path.join(root, 'frontend-server');
const frontendVite = path.join(frontendRoot, 'node_modules', 'vite', 'bin', 'vite.js');

if (!existsSync(frontendVite)) {
  console.error('Dependências do frontend ausentes. Rode: npm ci --prefix frontend-server');
  process.exit(1);
}

const children = [];
let stopping = false;
let exitCode = 0;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  const timer = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }, 3000);
  timer.unref();
}

function launch(args, env = process.env, cwd = root) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit' });
  children.push(child);
  child.once('error', (error) => {
    console.error(error);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    if (stopping) return;
    if (code !== 0) {
      console.error(`Processo encerrou (${signal || code}); parando o ambiente de desenvolvimento.`);
      stop(code ?? 1);
    }
  });
  return child;
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
process.once('exit', () => {
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
});

const backend = launch(['scripts/dev-frontdoor.mjs']);

const deadline = Date.now() + 60_000;
while (!stopping && Date.now() < deadline) {
  try {
    const response = await fetch('http://127.0.0.1:3000/api/v1/system/update-check');
    if (response.ok) break;
  } catch {
    // O backend ainda está inicializando.
  }
  if (backend.exitCode !== null) break;
  await new Promise((resolve) => setTimeout(resolve, 300));
}

if (!stopping && backend.exitCode === null) {
  try {
    const response = await fetch('http://127.0.0.1:3000/api/v1/system/update-check');
    if (response.ok) launch([frontendVite, '--host', '127.0.0.1', '--port', '5174'], process.env, frontendRoot);
    else stop(1);
  } catch {
    stop(1);
  }
}

await new Promise((resolve) => {
  const poll = setInterval(() => {
    if (stopping && children.every((child) => child.exitCode !== null || child.signalCode !== null)) {
      clearInterval(poll);
      resolve();
    }
  }, 100);
});
process.exitCode = exitCode;
