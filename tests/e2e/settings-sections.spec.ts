import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

const ALL_PACKS = [
  'engineering_architecture',
  'fullstack_dev',
  'security_soc',
  'creative_productivity',
  'voice_mobile_local',
] as const;

async function authenticate(request: APIRequestContext) {
  const response = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(response.status()).toBe(200);
  const initialState = await request.storageState();
  const csrf = initialState.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  const headers = { Origin: 'http://127.0.0.1:3099', 'x-csrf-token': csrf };
  for (const packId of ALL_PACKS) {
    const installed = await request.post(`/api/v1/packs/${packId}/install`, { headers, data: {} });
    expect(installed.status()).toBe(200);
  }
  return request.storageState();
}

async function prepare(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.includes('experience_mode')) localStorage.setItem(key, 'engineering');
    }
  });
}

async function settle(page: Page) {
  await page.locator('#root').waitFor({ state: 'visible' });
  const dismissWelcome = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await dismissWelcome.isVisible().catch(() => false)) await dismissWelcome.click();
  await page.waitForFunction(
    () => {
      const root = document.getElementById('root');
      return Boolean(root && (root.innerText || '').trim().length > 100);
    },
    undefined,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(250);
}

test('subseções migradas de Settings, Logs e Uso renderizam sem erros e sem violações graves', async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(240_000);
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await prepare(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await settle(page);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const steps: Array<{ name: string; run: () => Promise<void> }> = [
    { name: 'Integrações', run: async () => clickNav(page, 'Integrações') },
    { name: 'Assistente', run: async () => clickNav(page, 'Assistente') },
    {
      name: 'Voz & Áudio',
      run: async () => {
        await clickNav(page, 'Voz & Áudio');
        await page.getByRole('tab', { name: /Companion & Áudio Avançado/ }).click();
        await settle(page);
        await page.getByRole('tab', { name: /Voz, STT & TTS/ }).click();
      },
    },
    {
      name: 'Celular & Mobile',
      run: async () => {
        await clickNav(page, 'Celular & Mobile');
        await page.getByRole('tab', { name: /App Mobile \(Android\)/ }).click();
        await settle(page);
        await page.getByRole('tab', { name: /Pareamento QR & LAN/ }).click();
      },
    },
    {
      name: 'Modelos & Provedores',
      run: async () => {
        await clickNav(page, 'Modelos & Provedores');
        for (const tab of ['Provedores & API Keys', 'Cofre de Chaves', 'Modelos & Hardware']) {
          await page.getByRole('tab', { name: tab }).click();
          await settle(page);
        }
      },
    },
    { name: 'Comportamento & Dock', run: async () => clickNav(page, 'Comportamento & Dock') },
    { name: 'Uso do computador', run: async () => clickNav(page, 'Uso do computador') },
    { name: 'Segurança Local', run: async () => clickNav(page, 'Segurança Local') },
    {
      name: 'Logs & Custos',
      run: async () => {
        await clickNav(page, 'Logs & Custos');
        await page.getByRole('tab', { name: /Uso e Custos/ }).click();
        await settle(page);
        await page.getByRole('tab', { name: /Logs & Métricas/ }).click();
      },
    },
  ];

  const violations: Array<{
    step: string;
    id: string;
    impact: string | null;
    nodes: Array<{ target: string[]; html: string; failureSummary?: string }>;
  }> = [];

  for (const step of steps) {
    errors.length = 0;
    await step.run();
    await settle(page);
    expect(errors, `pageerror em ${step.name}`).toEqual([]);

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const violation of results.violations) {
      if (violation.impact === 'critical' || violation.impact === 'serious') {
        violations.push({
          step: step.name,
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.map((node) => ({
            target: node.target,
            html: node.html,
            failureSummary: node.failureSummary,
          })),
        });
      }
    }
  }

  expect(violations, 'violações WCAG graves nas subseções').toEqual([]);
});

async function clickNav(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: 'Seções de configurações' })
    .getByRole('button', { name, exact: true })
    .click();
}
