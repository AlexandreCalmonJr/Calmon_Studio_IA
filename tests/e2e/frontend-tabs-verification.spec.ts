import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { TAB_PATHS } from '../../frontend-antigo/router';

/**
 * Varredura profunda por página: além de abrir cada rota, clica em todas as
 * abas/sub-abas visíveis (`role=tab` e `.calmon-subnav-btn`) e registra erros
 * de render, exceções, 4xx/5xx e console por aba.
 *
 * Relatório: `test-results/frontend-tabs/tabs.json`.
 */

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../test-results/frontend-tabs',
);

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

class Probe {
  api4xx: string[] = [];
  api5xx: string[] = [];
  consoleErrors: string[] = [];
  pageErrors: string[] = [];

  reset(): void {
    this.api4xx = [];
    this.api5xx = [];
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  snapshot() {
    return {
      api4xx: [...new Set(this.api4xx)],
      api5xx: [...new Set(this.api5xx)],
      consoleErrors: [...new Set(this.consoleErrors)],
      pageErrors: [...new Set(this.pageErrors)],
    };
  }
}

async function login(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(res.status(), 'login admin').toBe(200);
  return request.storageState();
}

test('clica em todas as abas de todas as páginas', async ({ page, request, context }) => {
  test.setTimeout(900_000);
  const state = await login(request);
  await context.addCookies(state.cookies);

  const probe = new Probe();
  page.on('console', (msg) => {
    if (msg.type() === 'error') probe.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => probe.pageErrors.push(err.message));
  page.on('response', (res) => {
    if (!res.url().includes('/api/')) return;
    const status = res.status();
    if (status < 400) return;
    const entry = `${status} ${res.request().method()} ${new URL(res.url()).pathname}`;
    if (status >= 500) probe.api5xx.push(entry);
    else probe.api4xx.push(entry);
  });

  await page.setViewportSize({ width: 1440, height: 900 });

  const report: Array<{
    tab: string;
    route: string;
    tabsFound: number;
    tabs: Array<{
      label: string;
      textLen: number;
      api4xx: string[];
      api5xx: string[];
      consoleErrors: string[];
      pageErrors: string[];
      clickError?: string;
    }>;
    pageIssues: ReturnType<Probe['snapshot']>;
  }> = [];

  for (const [tab, route] of Object.entries(TAB_PATHS)) {
    probe.reset();
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);

    const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
    if (await skip.isVisible().catch(() => false)) {
      await skip.click();
      await page.waitForTimeout(300);
    }

    const loadIssues = probe.snapshot();
    probe.reset();

    const tabResults: (typeof report)[number]['tabs'] = [];
    const seen = new Set<string>();
    let tabsFound = 0;

    // Re-consulta os controles visíveis a cada iteração: a lista muda depois do
    // clique (aba ativa, painéis recolhidos, contadores). Clique via DOM evita
    // timeouts por sobreposição de header/backdrop.
    for (let guard = 0; guard < 40; guard += 1) {
      const visibleTabs = page.locator('[role="tab"]:visible, .calmon-subnav-btn:visible');
      const countNow = await visibleTabs.count();
      let index = -1;
      let label = '';
      for (let i = 0; i < countNow; i += 1) {
        const text = (await visibleTabs.nth(i).innerText().catch(() => '')).trim().replace(/\s+/g, ' ');
        if (text && !seen.has(text)) {
          index = i;
          label = text;
          break;
        }
      }
      if (index < 0) break;

      seen.add(label);
      tabsFound += 1;
      probe.reset();
      try {
        await visibleTabs.nth(index).evaluate((el) => (el as HTMLElement).click());
        await page.waitForTimeout(700);
        const textLen = await page.evaluate(() => (document.getElementById('root')?.innerText || '').trim().length);
        tabResults.push({ label, textLen, ...probe.snapshot() });
      } catch (error) {
        tabResults.push({
          label,
          textLen: 0,
          api4xx: [],
          api5xx: [],
          consoleErrors: [],
          pageErrors: [],
          clickError: (error as Error).message.split('\n')[0],
        });
      }
    }

    report.push({ tab, route, tabsFound, tabs: tabResults, pageIssues: loadIssues });
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, 'tabs.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), pages: report }, null, 2),
    'utf8',
  );

  const tabsWithPageErrors = report.flatMap((p) =>
    p.tabs.filter((t) => t.pageErrors.length > 0).map((t) => ({ route: p.route, ...t })),
  );
  const tabsWith5xx = report.flatMap((p) =>
    p.tabs.filter((t) => t.api5xx.length > 0).map((t) => ({ route: p.route, label: t.label, failures: t.api5xx })),
  );
  const tabsWith4xx = report.flatMap((p) =>
    p.tabs.filter((t) => t.api4xx.length > 0).map((t) => ({ route: p.route, label: t.label, failures: t.api4xx })),
  );
  const emptyTabs = report.flatMap((p) =>
    p.tabs
      .filter((t) => !t.clickError && t.textLen <= 100)
      .map((t) => ({ route: p.route, label: t.label, textLen: t.textLen })),
  );
  const clickErrors = report.flatMap((p) =>
    p.tabs.filter((t) => t.clickError).map((t) => ({ route: p.route, label: t.label, error: t.clickError })),
  );

  console.log(
    JSON.stringify(
      {
        pages: report.length,
        tabsClicked: report.reduce((sum, p) => sum + p.tabs.length, 0),
        pagesWithoutTabs: report.filter((p) => p.tabsFound === 0).map((p) => p.route),
        emptyTabs,
        clickErrors,
        tabsWith4xx,
        tabsWith5xx,
        tabsWithPageErrors,
      },
      null,
      2,
    ),
  );

  expect(tabsWithPageErrors, 'exceções ao trocar de aba').toEqual([]);
  expect(tabsWith5xx, 'erros 5xx ao trocar de aba').toEqual([]);
  expect(emptyTabs, 'abas vazias').toEqual([]);
});
