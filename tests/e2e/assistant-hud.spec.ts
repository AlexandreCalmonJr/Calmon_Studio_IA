import { expect, test } from '@playwright/test';

/**
 * Passada profunda na página `/assistente`: onboarding, painel de conversas,
 * envio de comando e troca para o Modo Studio. Complementa a varredura de
 * rotas (`frontend-verification.spec.ts`), que só verifica render/erros.
 */

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

test('HUD do Modo Assistente: conversas, comando e troca para Studio', async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(120_000);
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status(), 'login admin').toBe(200);
  const state = await request.storageState();
  await context.addCookies(state.cookies);

  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });

  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  await skip.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.locator('.calmon-hud-onboarding-backdrop').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

  await expect(page.getByRole('region', { name: /Modo Assistente/i })).toBeVisible();

  // O HUD abre em modo foco; a telemetria (inclui o selo do Cérebro) só aparece
  // na densidade completa.
  const expand = page.getByRole('button', { name: /Mais/i });
  if (await expand.isVisible().catch(() => false)) await expand.click();

  await expect(page.getByText('Cérebro: Sincronizado')).toBeVisible();
  await expect(page.getByText('AÇÕES RÁPIDAS')).toBeVisible();

  // Painel de conversas recentes
  await page.getByRole('button', { name: 'Conversas', exact: true }).click();
  const sessionsPanel = page.getByRole('dialog', { name: 'Conversas recentes' });
  await expect(sessionsPanel).toBeVisible();
  await page.getByRole('button', { name: 'Conversas', exact: true }).click();
  await expect(sessionsPanel).toBeHidden();

  // Envio de comando pelo compositor
  const composer = page.getByPlaceholder(/Converse com .* comando/i);
  await composer.fill('Olá, tudo bem?');
  const [commandResponse] = await Promise.all([
    page.waitForResponse((res) => res.url().includes('/api/v1/assistant/command'), { timeout: 60_000 }),
    page.getByRole('button', { name: 'Enviar mensagem' }).click(),
  ]);
  expect(commandResponse.status(), 'POST /assistant/command').toBeLessThan(400);
  await expect(page.getByText(/Você\s*:?\s*Olá, tudo bem\?/)).toBeVisible({ timeout: 30_000 });

  expect(pageErrors, 'exceções JS no HUD').toEqual([]);

  // Troca para o Modo Studio completo
  await page.getByRole('button', { name: /Modo Studio/i }).click();
  await expect(page).toHaveURL(/\/ai-studio$/);
});
