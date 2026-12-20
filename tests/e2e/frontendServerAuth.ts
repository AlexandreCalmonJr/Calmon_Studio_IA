import { expect, type Page } from '@playwright/test';

/**
 * Sessão compartilhada dos specs do frontend novo.
 *
 * Requer `frontend-server` em 127.0.0.1:5174 e o backend em 127.0.0.1:3000.
 * O login local é rate-limitado quando vários testes rodam seguidos; o helper
 * tenta de novo após a janela em vez de falhar.
 */
export const FRONTEND_URL = process.env.FRONTEND_SERVER_URL || 'http://127.0.0.1:5174';

export async function openFrontendApp(page: Page): Promise<boolean> {
  const reachable = await page
    .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!reachable) return false;

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.locator('aside').first();
  const localLogin = page.getByRole('button', { name: 'Entrar localmente' });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await sidebar.isVisible().catch(() => false)) return true;
    if (await localLogin.isVisible().catch(() => false)) {
      await localLogin.click({ timeout: 5_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(attempt === 0 ? 600 : 3_500);
  }

  await expect(sidebar).toBeVisible({ timeout: 15_000 });
  return true;
}
