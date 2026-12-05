import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../tests/e2e',
  timeout: 45_000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3099',
    headless: true,
  },
  webServer: {
    command: 'npx tsx server.ts',
    cwd: path.resolve(import.meta.dirname, '..'),
    url: 'http://127.0.0.1:3099/api/v1/system/health',
    timeout: 30_000,
    reuseExistingServer: false,
    env: {
      HOST: '127.0.0.1',
      PORT: '3099',
      NODE_ENV: 'production',
      SQLITE_DATA_DIR: path.join(os.tmpdir(), `calmon-e2e-${Date.now()}`),
      // Conta admin determinística para os testes E2E (sem troca de senha obrigatória).
      ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
    },
  },
});

