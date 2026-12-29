import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { TAB_PATHS } from '../../frontend-antigo/router';

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../test-results/frontend-responsive',
);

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

const DESKTOP_ROUTE_ENTRIES = Object.entries(TAB_PATHS).filter(
  ([tab]) => tab !== 'mobile_companion',
);

const VIEWPORTS = [
  { name: 'desktop-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'desktop-1920', width: 1920, height: 1080 },
] as const;

type LayoutResult = {
  module: string;
  route: string;
  viewport: string;
  width: number;
  contentLength: number;
  horizontalOverflow: boolean;
  documentWidth: number;
  pageErrors: string[];
};

async function authenticate(request: APIRequestContext) {
  const response = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(response.status(), 'login da conta administrativa E2E').toBe(200);

  const initialState = await request.storageState();
  const csrf = initialState.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  const headers = {
    Origin: 'http://127.0.0.1:3099',
    'x-csrf-token': csrf,
  };

  for (const packId of ALL_PACKS) {
    const installed = await request.post('/api/v1/packs/' + packId + '/install', {
      headers,
      data: {},
    });
    expect(installed.status(), 'instalar pacote E2E ' + packId).toBe(200);
  }

  return request.storageState();
}

async function prepareDesktopPage(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.includes('experience_mode')) {
        localStorage.setItem(key, 'engineering');
      }
    }
    localStorage.setItem('jarvis_models_ui_mode', 'advanced');
  });
}

async function settleDesktopPage(page: Page): Promise<void> {
  await page.locator('#root').waitFor({ state: 'visible' });

  const dismissWelcome = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await dismissWelcome.isVisible().catch(() => false)) {
    await dismissWelcome.click();
  }

  await page.waitForFunction(
    () => {
      const root = document.getElementById('root');
      return Boolean(root && (root.innerText || '').trim().length > 100);
    },
    undefined,
    { timeout: 15_000 },
  );

  // Axe e as capturas devem observar os estilos finais, não os frames de entrada.
  await page.evaluate(async () => {
    const finiteAnimations = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return Boolean(timing && Number.isFinite(timing.endTime));
    });
    await Promise.all(finiteAnimations.map((animation) => animation.finished.catch(() => undefined)));
  });
  // Dados assíncronos podem remontar blocos e reiniciar animações de entrada
  // entre o settle e o axe (ex.: hero do AI Studio): congela antes de medir.
  await page.addStyleTag({
    content:
      '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; }',
  });
  await page.waitForTimeout(80);
}

test('todas as páginas mantêm conteúdo utilizável nas quatro resoluções desktop', async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(360_000);

  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await prepareDesktopPage(page);

  const results: LayoutResult[] = [];
  let pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    for (const [module, route] of DESKTOP_ROUTE_ENTRIES) {
      pageErrors = [];
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await settleDesktopPage(page);

      const metrics = await page.evaluate(() => {
        const root = document.getElementById('root');
        return {
          contentLength: (root?.innerText || '').trim().length,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        };
      });

      const result: LayoutResult = {
        module,
        route,
        viewport: viewport.name,
        width: viewport.width,
        contentLength: metrics.contentLength,
        horizontalOverflow: metrics.documentWidth > metrics.viewportWidth + 2,
        documentWidth: metrics.documentWidth,
        pageErrors: [...new Set(pageErrors)],
      };
      results.push(result);

      if (viewport.name === 'desktop-1440') {
        const screenshotDir = path.resolve(OUT_DIR, 'screenshots');
        fs.mkdirSync(screenshotDir, { recursive: true });
        await page.screenshot({
          path: path.join(screenshotDir, module + '.png'),
          fullPage: true,
        });
      }

      if (result.horizontalOverflow || result.contentLength <= 100 || result.pageErrors.length > 0) {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(OUT_DIR, module + '-' + viewport.name + '.png'),
          fullPage: false,
        });
      }
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, 'desktop-layout-report.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        viewportMatrix: VIEWPORTS,
        totalRoutes: DESKTOP_ROUTE_ENTRIES.length,
        totalChecks: results.length,
        results,
      },
      null,
      2,
    ),
    'utf8',
  );

  const overflow = results.filter((result) => result.horizontalOverflow);
  const blank = results.filter((result) => result.contentLength <= 100);
  const errors = results.filter((result) => result.pageErrors.length > 0);

  console.log(
    JSON.stringify(
      {
        routes: DESKTOP_ROUTE_ENTRIES.length,
        viewports: VIEWPORTS.map((viewport) => viewport.name),
        checks: results.length,
        horizontalOverflow: overflow.map(
          (item) => item.route + ' @ ' + item.viewport + ' (' + item.documentWidth + 'px)',
        ),
        blankPages: blank.map((item) => item.route + ' @ ' + item.viewport),
        pageErrors: errors.map((item) => ({
          route: item.route,
          viewport: item.viewport,
          errors: item.pageErrors,
        })),
      },
      null,
      2,
    ),
  );

  expect(blank, 'páginas vazias em alguma resolução desktop').toEqual([]);
  expect(errors, 'exceções JavaScript ao abrir páginas desktop').toEqual([]);
  expect(overflow, 'scroll horizontal do documento em desktop').toEqual([]);
});

test('o título do navegador acompanha o módulo ativo e a marca Calmon Studio', async ({
  page,
  request,
  context,
}) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await prepareDesktopPage(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/overview', { waitUntil: 'domcontentloaded' });
  await page.locator('#root').waitFor({ state: 'visible' });
  await expect(page).toHaveTitle('Visão Geral • Calmon Studio', { timeout: 15_000 });

  await page
    .getByRole('navigation', { name: 'Navegação Principal' })
    .getByRole('button', { name: 'Tarefas' })
    .click();
  await expect(page).toHaveURL(new RegExp('tasks$'));
  await expect(page).toHaveTitle('Tarefas • Calmon Studio', { timeout: 15_000 });
});

test('a sidebar desktop recolhe e expande sem cobrir a área de trabalho', async ({
  page,
  request,
  context,
}) => {
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await prepareDesktopPage(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/overview', { waitUntil: 'domcontentloaded' });

  const sidebar = page.getByRole('navigation', { name: 'Navegação Principal' });
  await expect(sidebar).toBeVisible();

  const initialWidth = (await sidebar.boundingBox())?.width ?? 0;
  await sidebar.getByRole('button', { name: 'Recolher barra lateral' }).click();
  await expect(sidebar).toHaveClass(/is-collapsed/);
  await expect
    .poll(async () => (await sidebar.boundingBox())?.width ?? 999)
    .toBeLessThan(initialWidth);

  await sidebar.getByRole('button', { name: 'Expandir barra lateral' }).click();
  await expect(sidebar).not.toHaveClass(/is-collapsed/);
  await expect(sidebar).toBeVisible();
});

test('a auditoria de acessibilidade percorre todos os módulos desktop', async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(300_000);
  const state = await authenticate(request);
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  await prepareDesktopPage(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  const audit: Array<{
    module: string;
    route: string;
    violations: Array<{
      id: string;
      impact: string;
      description: string;
      help: string;
      nodes: Array<{
        target: string[];
        html: string;
        failureSummary?: string;
      }>;
    }>;
  }> = [];

  for (const [module, route] of DESKTOP_ROUTE_ENTRIES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await settleDesktopPage(page);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

    audit.push({
      module,
      route,
      violations: results.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact || 'unknown',
        description: violation.description,
        help: violation.help,
        nodes: violation.nodes.map((node) => ({
          target: node.target,
          html: node.html,
          failureSummary: node.failureSummary,
        })),
      })),
    });
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, 'accessibility-report.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), modules: audit }, null, 2),
    'utf8',
  );

  const blockers = audit.flatMap((item) =>
    item.violations
      .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
      .map((violation) => ({
        module: item.module,
        route: item.route,
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.length,
        help: violation.help,
      })),
  );
  const summary = audit.flatMap((item) =>
    item.violations.map((violation) => ({
      module: item.module,
      route: item.route,
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.length,
    })),
  );

  console.log(
    JSON.stringify(
      {
        modulesAudited: audit.length,
        totalViolations: summary.length,
        seriousOrCritical: blockers,
        byImpact: {
          critical: summary.filter((item) => item.impact === 'critical').length,
          serious: summary.filter((item) => item.impact === 'serious').length,
          moderate: summary.filter((item) => item.impact === 'moderate').length,
          minor: summary.filter((item) => item.impact === 'minor').length,
        },
      },
      null,
      2,
    ),
  );

  expect(blockers, 'violações WCAG críticas ou graves nas páginas desktop').toEqual([]);
});
