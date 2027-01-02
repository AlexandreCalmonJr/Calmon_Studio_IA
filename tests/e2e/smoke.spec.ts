import { expect, test } from '@playwright/test';

test.describe('Calmon Studio Smoke E2E', () => {
  test('carrega interface principal (frontend oficial) e responde health check', async ({
    page,
    request,
  }) => {
    const health = await request.get('/api/v1/system/health');
    expect(health.status()).toBe(200);
    const body = await health.json();
    expect(body.status).toBe('healthy');

    await page.setViewportSize({ width: 1366, height: 860 });
    await page.context().clearCookies();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    // Sem sessão, o AuthGate abre a tela de entrada do frontend React atual.
    await expect(
      page.getByRole('heading', { name: 'Entrar no Calmon Studio', exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#login-username')).toBeVisible();
    await expect(page.locator('#login-password')).toBeVisible();
  });

  test('rotas protegidas exigem autenticação e workspace symbols degrada graciosamente', async ({
    request,
  }) => {
    const unauthSymbols = await request.post('/api/v1/workspace/symbols', {
      data: { project_path: '.' },
    });
    expect([401, 403]).toContain(unauthSymbols.status());
  });
});
