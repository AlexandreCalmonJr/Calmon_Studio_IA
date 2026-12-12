import path from 'node:path';
import { defineConfig } from '@playwright/test';

/**
 * E2E do app desktop (Electron). Diferente do config do navegador, aqui não há
 * `webServer`: o próprio processo Electron sobe o servidor embarcado.
 */
export default defineConfig({
  testDir: '../tests/e2e-electron',
  timeout: 180_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    trace: 'off',
  },
});
