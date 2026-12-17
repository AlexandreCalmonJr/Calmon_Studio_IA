import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * AI Studio (Fase 2 do frontend 4.0): a thread AI-native do assistant-ui,
 * aberta pela flag beta em /chat. Cobre abertura, acessibilidade (axe),
 * teclado no composer e layout nas resoluções desktop.
 */

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

const VIEWPORTS = [
  { name: 'desktop-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'desktop-1920', width: 1920, height: 1080 },
] as const;

async function authenticate(request: APIRequestContext) {
  const response = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(response.status(), 'login da conta administrativa E2E').toBe(200);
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

/** Abre /chat e entra na thread beta do assistant-ui. */
async function openThread(page: Page): Promise<void> {
  await page.goto('/ai-studio', { waitUntil: 'domcontentloaded' });
  await page.locator('#root').waitFor({ state: 'visible' });

  const dismissWelcome = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await dismissWelcome.isVisible().catch(() => false)) {
    await dismissWelcome.click();
  }

  await page.getByRole('button', { name: 'Nova thread (beta)' }).click();
  await expect(
    page.getByRole('region', { name: 'Thread AI-native do Calmon Studio' })
  ).toBeVisible({ timeout: 15_000 });
}

test('a thread beta do AI Studio abre com estrutura acessível e sem violações graves', async ({
  page,
  request,
  context,
}) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await preparePage(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openThread(page);

  await expect(page.getByRole('heading', { name: 'Nova thread' })).toBeVisible();
  await expect(page.getByText('beta · assistant-ui')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Histórico de conversas' })).toBeVisible();

  const composer = page.getByRole('textbox', { name: 'Mensagem para o assistente' });
  await expect(composer).toBeVisible();

  // Teclado: o composer recebe foco, aceita texto e habilita o envio.
  await composer.focus();
  await expect(composer).toBeFocused();
  const send = page.getByRole('button', { name: 'Enviar' });
  await expect(send).toBeDisabled();
  await composer.fill('oi');
  await expect(send).toBeEnabled();
  await composer.fill('');

  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const blockers = results.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.length,
    }));
  expect(blockers, 'violações WCAG críticas ou graves na thread beta').toEqual([]);
});

test('a thread beta mantém layout utilizável nas quatro resoluções desktop', async ({
  page,
  request,
  context,
}) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await preparePage(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openThread(page);

  const panel = page.getByRole('region', { name: 'Thread AI-native do Calmon Studio' });
  const composer = page.getByRole('textbox', { name: 'Mensagem para o assistente' });

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(panel, `thread visível em ${viewport.name}`).toBeVisible();
    await expect(composer, `composer visível em ${viewport.name}`).toBeVisible();

    const metrics = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(
      metrics.documentWidth,
      `scroll horizontal em ${viewport.name} (${metrics.documentWidth}px > ${metrics.viewportWidth}px)`
    ).toBeLessThanOrEqual(metrics.viewportWidth + 2);
  }
});

test('fechar a thread beta volta ao chat clássico', async ({ page, request, context }) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await preparePage(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openThread(page);

  await page.getByRole('button', { name: 'Fechar nova thread beta' }).click();
  await expect(page.getByRole('button', { name: 'Nova thread (beta)' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Thread AI-native do Calmon Studio' })
  ).toBeHidden();
});
