import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Sub-rota do Terminal dentro da aba coding (agregador Development).
 * `/coding/terminal` é deep link: abre a superfície do terminal do agente
 * sem criar um tab novo (pacotes/permissões intactos) e reflete a escolha
 * do Segmented de volta na URL.
 */

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

async function authenticate(request: APIRequestContext) {
  const response = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(response.status(), 'login da conta administrativa E2E').toBe(200);

  // `coding` é entregue pelo pacote fullstack_dev; sem ele a rota fica bloqueada.
  const initialState = await request.storageState();
  const csrf = initialState.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  const installed = await request.post('/api/v1/packs/fullstack_dev/install', {
    headers: { Origin: 'http://127.0.0.1:3099', 'x-csrf-token': csrf },
    data: {},
  });
  expect(installed.status(), 'instalar pacote fullstack_dev no E2E').toBe(200);

  return request.storageState();
}

async function preparePage(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.includes('experience_mode')) {
        localStorage.setItem(key, 'engineering');
      }
    }
  });
}

test('a sub-rota /coding/terminal abre o terminal e sincroniza a URL com o Segmented', async ({
  page,
  request,
  context,
}) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await preparePage(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/coding/terminal', { waitUntil: 'domcontentloaded' });
  await page.locator('#root').waitFor({ state: 'visible' });
  const dismissWelcome = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await dismissWelcome.isVisible().catch(() => false)) {
    await dismissWelcome.click();
  }

  await expect(page.getByRole('heading', { name: 'Code Studio' })).toBeVisible({
    timeout: 15_000,
  });
  const terminalTab = page.getByRole('tab', { name: 'Terminal do Agente' });
  const ideTab = page.getByRole('tab', { name: 'IDE · Diff & Checkpoints' });
  await expect(terminalTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/coding\/terminal$/);

  await ideTab.click();
  await expect(ideTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/coding$/);

  await page.goto('/coding', { waitUntil: 'domcontentloaded' });
  await expect(ideTab).toHaveAttribute('aria-selected', 'true');

  expect(pageErrors, 'exceções JavaScript na sub-rota do terminal').toEqual([]);
});
