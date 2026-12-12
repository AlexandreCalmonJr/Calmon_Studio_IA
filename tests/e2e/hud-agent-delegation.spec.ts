import { expect, test } from '@playwright/test';

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

async function loginAndOpenHud(page: any, request: any, context: any) {
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status(), 'login admin').toBe(200);
  const state = await request.storageState();
  await context.addCookies(state.cookies);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });

  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  await skip.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.locator('.calmon-hud-onboarding-backdrop').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

  const expand = page.getByRole('button', { name: /Mais/i });
  if (await expand.isVisible().catch(() => false)) await expand.click();
}

test('HUD: agente inexistente mostra lista disponível', async ({ page, request, context }) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await loginAndOpenHud(page, request, context);

  const composer = page.getByPlaceholder(/Converse com .* comando/i);
  await composer.fill('agente agente_inexistente_xyz teste');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByText(/Agente agente_inexistente_xyz não encontrado/)).toBeVisible({ timeout: 30_000 });
  expect(pageErrors, 'exceções JS no HUD').toEqual([]);
});

test('HUD: falha ao carregar agentes é tratada sem quebrar', async ({ page, request, context }) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.route('**/api/v1/agents', (route) => route.abort());

  await loginAndOpenHud(page, request, context);

  const composer = page.getByPlaceholder(/Converse com .* comando/i);
  await composer.fill('agente lucas_financas teste');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByText('Não consegui carregar seus agentes agora.')).toBeVisible({ timeout: 30_000 });
  expect(pageErrors, 'exceções JS no HUD').toEqual([]);
});