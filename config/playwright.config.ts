import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '..');
const FRONTEND_PORT = 3099;
const BACKEND_PORT = 3000;
const DATA_DIR = path.join(os.tmpdir(), `calmon-e2e-${Date.now()}`);
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!';
// Token fixo do E2E compartilhado entre o Axum e o Worker Python.
const WORKER_TOKEN = '0123456789abcdef'.repeat(4);
const VENV_PYTHON =
  process.platform === 'win32'
    ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, '.venv', 'bin', 'python3');
const PYTHON_BIN = process.env.CALMON_PYTHON_BIN || (fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : '');
// Todos os domínios de escrita nativos habilitados, como no desktop empacotado.
const RUST_WRITES =
  'skills,notebooks,workflows,workspace,knowledge,packs,maestro,remote-control,studios,studio-extensions,agents,chat,security,auth,voice,assistant,brain,integrations,models,brand-kits,presentations';

// Specs do frontend oficial usam FRONTEND_URL (default 5174); no harness E2E
// o Vite do frontend-server roda em 3099.
process.env.FRONTEND_SERVER_URL ||= `http://127.0.0.1:${FRONTEND_PORT}`;

export default defineConfig({
  testDir: '../tests/e2e',
  timeout: 45_000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${FRONTEND_PORT}`,
    headless: true,
  },
  webServer: [
    {
      // Backend único do produto: binário Rust/Axum com SQLite novo por execução.
      command: 'cargo run -p calmon-api --manifest-path src-rust/Cargo.toml',
      cwd: ROOT,
      url: `http://127.0.0.1:${BACKEND_PORT}/api/v1/system/health`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        CALMON_AXUM_PORT: String(BACKEND_PORT),
        CALMON_AXUM_STANDALONE: '1',
        CALMON_SQLITE_AUTO_MIGRATE: '1',
        // O Axum sobe o Worker Python no boot e só abre a porta depois do /health.
        CALMON_ENABLE_PYTHON_WORKER: '1',
        CALMON_PYTHON_WORKER_ROOT: ROOT,
        // Isola token e dados do Worker no diretório temporário do E2E.
        CALMON_APP_ROOT: DATA_DIR,
        INTERNAL_WORKER_TOKEN: WORKER_TOKEN,
        PYTHON_SIDECAR_URL: 'http://127.0.0.1:8001',
        ...(PYTHON_BIN ? { CALMON_PYTHON_BIN: PYTHON_BIN } : {}),
        CALMON_RUST_WRITES: RUST_WRITES,
        SQLITE_DATA_DIR: DATA_DIR,
        ADMIN_PASSWORD,
        JWT_SECRET: '0123456789abcdef'.repeat(4),
        KEYVAULT_MASTER_KEY: 'fedcba9876543210'.repeat(4),
      },
    },
    {
      // Frontend Vite de desenvolvimento com proxy /api e /ws para o Axum.
      command: `npx vite --host 127.0.0.1 --port ${FRONTEND_PORT} --strictPort`,
      cwd: path.join(ROOT, 'frontend-server'),
      url: `http://127.0.0.1:${FRONTEND_PORT}`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${BACKEND_PORT}`,
      },
    },
  ],
});
