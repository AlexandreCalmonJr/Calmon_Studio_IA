import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

/**
 * Variante desktop do E2E do Modo Assistente.
 *
 * O processo Electron sobe o servidor embarcado e abre a janela. Em
 * `CALMON_E2E=1` a janela fica oculta, o tray/updater/atalho global não sobem e
 * os dados vão para uma pasta temporária (nada toca o perfil real do usuário).
 */

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!';

test('app desktop: sobe o servidor, carrega a UI e expõe o bridge nativo', async () => {
  test.setTimeout(180_000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-electron-e2e-'));

  const app = await electron.launch({
    args: [path.join(process.cwd(), '.')],
    env: {
      ...process.env,
      CALMON_E2E: '1',
      CALMON_USER_DATA_DIR: dataDir,
      CALMON_ENABLE_PYTHON_WORKER: '0',
      CALMON_DISABLE_GPU: '1',
      NODE_ENV: 'production',
      ADMIN_PASSWORD,
    },
  });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForURL(/127\.0\.0\.1:\d+/, { timeout: 120_000 });
    const baseUrl = new URL(page.url()).origin;
    const request = app.context().request;

    // 1. O servidor embarcado responde.
    const health = await request.get(`${baseUrl}/api/v1/system/health`);
    expect(health.ok()).toBe(true);

    // 2. O preload instala o bridge que só existe no desktop (F5).
    const bridgeKeys = await page.evaluate(() => {
      const bridge = (window as unknown as { calmonDesktop?: Record<string, unknown> }).calmonDesktop;
      return bridge ? Object.keys(bridge) : [];
    });
    expect(bridgeKeys.length).toBeGreaterThan(0);

    // 3. Login e HUD do assistente carregam dentro do app.
    const login = await request.post(`${baseUrl}/api/v1/auth/password-login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    expect(login.status(), 'login admin no servidor embarcado').toBe(200);
    await page.goto(`${baseUrl}/assistente`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Ativar microfone' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText(/Voz: (Live|Navegador)/)).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
