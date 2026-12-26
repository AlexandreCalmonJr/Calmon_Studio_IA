#!/usr/bin/env node
/**
 * Sobe o Calmon Studio com o Rust (Axum) como servidor backend principal.
 *
 * Topologia (Fase 4b, "frontdoor"):
 *
 *   frontend (5174) ──► Axum :3000   porta pública; rotas migradas são dele
 *                          └─ proxy ──► Express :3001   backend interno
 *
 * Uso:
 *   npm run dev:frontdoor
 *
 * Portas: `PUBLIC_PORT` (default 3000) e `INTERNAL_PORT` (default 3001).
 * O restante do ambiente é herdado como no `npm run dev` (incluindo `.env`,
 * `SQLITE_DATA_DIR` etc.), então os dois processos leem o mesmo SQLite.
 *
 * O binário do Axum vem de `src-rust/target/{release,debug}/calmon-api`.
 * Recompile com `cargo build -p calmon-api` (ou `--release`) depois de mudar o Rust.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const PUBLIC_PORT = Number(process.env.PUBLIC_PORT || 3000);
const INTERNAL_PORT = Number(process.env.INTERNAL_PORT || 3001);

// O Express carrega `.env` por conta própria; o Axum lê process.env direto,
// então o mesmo arquivo é aplicado aqui antes de herdar o ambiente.
try {
  if (process.env.NODE_ENV !== 'test' && fs.existsSync(path.join(ROOT, '.env'))) {
    process.loadEnvFile?.(path.join(ROOT, '.env'));
  }
} catch {
  // .env opcional
}

function axumBinary() {
  const exe = process.platform === 'win32' ? 'calmon-api.exe' : 'calmon-api';
  const candidates = [
    path.join(RUST_ROOT, 'target', 'release', exe),
    path.join(RUST_ROOT, 'target', 'debug', exe),
  ]
    .filter((candidate) => fs.existsSync(candidate))
    // O mais recente vence: um release antigo não pode esconder um debug novo.
    .map((candidate) => ({ candidate, mtime: fs.statSync(candidate).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (candidates.length === 0) {
    console.error(
      '[frontdoor] binário do Axum não encontrado em src-rust/target/{release,debug}.\n' +
        '[frontdoor] rode: cargo build -p calmon-api --manifest-path src-rust/Cargo.toml'
    );
    process.exit(1);
  }
  return candidates[0].candidate;
}

const children = [];
function start(name, command, args, options) {
  const child = spawn(command, args, { stdio: 'inherit', ...options });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[frontdoor] ${name} saiu com código ${code}; encerrando os demais.`);
      shutdown(code);
    }
  });
  children.push({ name, child });
  return child;
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    try {
      child.kill();
    } catch {
      // já encerrado
    }
  }
  process.exitCode = code;
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function waitForHttp(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) throw new Error('encerrado');
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // ainda subindo
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timeout esperando ${label} (${url})`);
}

async function main() {
  const internalBase = `http://127.0.0.1:${INTERNAL_PORT}`;
  const publicBase = `http://127.0.0.1:${PUBLIC_PORT}`;
  // O Axum roda com cwd em src-rust: o caminho default do SQLite relativo ao
  // projeto precisa ser explícito para os dois processos lerem o mesmo banco.
  const dataDir = process.env.SQLITE_DATA_DIR || path.join(ROOT, '.calmon-brain');
  const sqlitePath = process.env.CALMON_SQLITE_PATH || path.join(dataDir, 'brain.db');

  // Express primeiro: é o backend interno que o Axum proxiará.
  start('express', process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: process.env.HOST || '127.0.0.1',
      // PORT é a porta pública: é ela que o frontend descobre.
      PORT: String(PUBLIC_PORT),
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: sqlitePath,
      CALMON_EXPRESS_INTERNAL_PORT: String(INTERNAL_PORT),
      CALMON_AXUM_FRONTDOOR: '1',
      CALMON_USE_AXUM: '0',
      CALMON_BACKEND_ONLY: '1',
    },
  });
  await waitForHttp(`${internalBase}/livez`, 120_000, 'Express interno');

  start('axum', axumBinary(), [], {
    cwd: RUST_ROOT,
    env: {
      ...process.env,
      SQLITE_DATA_DIR: dataDir,
      CALMON_SQLITE_PATH: sqlitePath,
      CALMON_AXUM_PORT: String(PUBLIC_PORT),
      CALMON_AXUM_FRONTDOOR: '1',
      CALMON_EXPRESS_INTERNAL_URL: internalBase,
    },
  });
  await waitForHttp(`${publicBase}/api/v1/system/update-check`, 60_000, 'Axum frontdoor');

  console.log(
    `[frontdoor] Axum (Rust) na porta pública ${publicBase} · Express interno ${internalBase}\n` +
      '[frontdoor] frontend: http://127.0.0.1:5174 (Ctrl+C encerra os dois processos)'
  );
}

main().catch((err) => {
  console.error(`[frontdoor] ${err instanceof Error ? err.message : String(err)}`);
  shutdown(1);
});
