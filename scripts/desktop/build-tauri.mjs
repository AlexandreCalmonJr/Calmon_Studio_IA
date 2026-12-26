import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bundles = process.argv[2];

if (!bundles) {
  console.error('Uso: node scripts/desktop/build-tauri.mjs <bundles-tauri>');
  process.exit(2);
}

function run(command, args, extraEnv = {}) {
  console.log(`\n[desktop:tauri] ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('npm', ['run', 'build']);
run('npm', ['run', 'build:server:standalone']);
run('cargo', ['build', '--release', '-p', 'calmon-api', '--manifest-path', 'src-rust/Cargo.toml']);

const sidecarEnv = process.platform === 'win32' ? {} : { CALMON_SKIP_PYTHON_RUNTIME: '1' };
run('npm', ['run', 'desktop:tauri:prepare-sidecar'], sidecarEnv);
run('npm', ['run', 'desktop:tauri:build', '--', '--bundles', bundles], sidecarEnv);
