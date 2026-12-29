import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { TAB_PATHS } from '../../frontend-antigo/router';

/**
 * Verificação ampla do frontend: percorre todas as rotas canônicas do SPA,
 * coleta erros de console, exceções, respostas 4xx/5xx e telas vazias, e grava
 * um relatório em `test-results/frontend-verification.json`.
 *
 * Também confirma, via API, os contratos quebrados documentados em
 * `docs/referencia/AUDITORIA_INTEGRACAO_FRONTEND_BACKEND_2026-12-05.md`.
 */

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../test-results/frontend-verification',
);

const ROUTES = Array.from(new Set(Object.values(TAB_PATHS)));

type RouteResult = {
  tab: string;
  route: string;
  textLen: number;
  hasErrorBoundary: boolean;
  overflowX: boolean;
  apiFailures: string[];
  consoleErrors: string[];
  pageErrors: string[];
  requestFailures: string[];
};

type StorageState = Awaited<ReturnType<APIRequestContext['storageState']>>;

// Conta admin semeada pelo servidor (ADMIN_PASSWORD definido em playwright.config.ts).
const ADMIN_CREDENTIALS = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

let cachedState: StorageState | null = null;

async function authenticate(request: APIRequestContext): Promise<StorageState> {
  if (cachedState) return cachedState;
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN_CREDENTIALS });
  expect(login.status(), 'login com a conta admin de teste').toBe(200);
  const body = await login.json();
  expect(body.role, 'conta de teste deve ser admin').toBe('admin');
  cachedState = await request.storageState();
  return cachedState;
}

async function csrfHeaders(context: APIRequestContext): Promise<Record<string, string>> {
  const state = await context.storageState();
  const csrf = state.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  return { Origin: 'http://127.0.0.1:3099', 'x-csrf-token': csrf };
}

async function preparePage(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.includes('experience_mode')) localStorage.setItem(key, 'engineering');
    }
    localStorage.setItem('calmon_models_ui_mode', 'advanced');
  });
}

test.describe('Verificação integral do frontend', () => {
  test('percorre todas as rotas e reporta falhas de render/rede', async ({ page, request, context }) => {
    test.setTimeout(240_000);
    const state = await authenticate(request);
    if (state.cookies.length > 0) await context.addCookies(state.cookies);
    await preparePage(page);

    const results: RouteResult[] = [];
    let consoleErrors: string[] = [];
    let pageErrors: string[] = [];
    let apiFailures: string[] = [];
    let requestFailures: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.url().includes('/api/') && res.status() >= 400) {
        const method = res.request().method();
        apiFailures.push(`${res.status()} ${method} ${new URL(res.url()).pathname}`);
      }
    });
    page.on('requestfailed', (req) => {
      if (req.url().includes('/api/')) {
        const errorText = req.failure()?.errorText || '';
        // Abortos por navegação entre rotas não são falha de contrato.
        if (errorText.includes('ERR_ABORTED')) return;
        requestFailures.push(`${req.method()} ${new URL(req.url()).pathname} — ${errorText}`);
      }
    });

    for (const [tab, route] of Object.entries(TAB_PATHS)) {
      consoleErrors = [];
      pageErrors = [];
      apiFailures = [];
      requestFailures = [];

      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(700);

      const metrics = await page.evaluate(() => {
        const root = document.getElementById('root');
        const text = (root?.innerText || '').trim();
        return {
          textLen: text.length,
          hasErrorBoundary: text.includes('Algo deu errado neste módulo'),
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
        };
      });

      const result: RouteResult = {
        tab,
        route,
        ...metrics,
        apiFailures: [...new Set(apiFailures)],
        consoleErrors: [...new Set(consoleErrors)],
        pageErrors: [...new Set(pageErrors)],
        requestFailures: [...new Set(requestFailures)],
      };
      results.push(result);

      const hasIssue =
        metrics.hasErrorBoundary ||
        metrics.textLen <= 100 ||
        result.pageErrors.length > 0 ||
        result.apiFailures.length > 0 ||
        result.consoleErrors.length > 0 ||
        result.requestFailures.length > 0;
      if (hasIssue) {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(OUT_DIR, `${tab}.png`),
          fullPage: false,
        });
      }
    }

    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(OUT_DIR, 'report.json'),
      JSON.stringify({ generatedAt: new Date().toISOString(), routes: results }, null, 2),
      'utf8',
    );

    const broken = results.filter((item) => item.hasErrorBoundary || item.textLen <= 100);
    const withPageErrors = results.filter((item) => item.pageErrors.length > 0);
    const with5xx = results.filter((item) => item.apiFailures.some((x) => x.startsWith('5')));
    const with4xx = results.filter((item) => item.apiFailures.some((x) => x.startsWith('4')));
    const withConsole = results.filter((item) => item.consoleErrors.length > 0);

    console.log(
      JSON.stringify(
        {
          routes: results.length,
          broken: broken.map((item) => item.route),
          pageErrors: withPageErrors.map((item) => ({ route: item.route, errors: item.pageErrors })),
          api5xx: with5xx.map((item) => ({ route: item.route, failures: item.apiFailures })),
          api4xx: with4xx.map((item) => ({ route: item.route, failures: item.apiFailures })),
          consoleErrors: withConsole.map((item) => ({ route: item.route, errors: item.consoleErrors })),
        },
        null,
        2,
      ),
    );

    expect(broken.map((item) => item.route), 'telas vazias ou com ErrorBoundary').toEqual([]);
    expect(withPageErrors, 'exceções não tratadas').toEqual([]);
    expect(with5xx.map((item) => `${item.route}: ${item.apiFailures.join(', ')}`), 'erros 5xx de API').toEqual([]);
  });

  test('confirma os contratos corrigidos da Fase 1', async ({ request, playwright }) => {
    const state = await authenticate(request);
    const api = await playwright.request.newContext({
      baseURL: 'http://127.0.0.1:3099',
      storageState: state,
    });
    const headers = await csrfHeaders(api);

    // F-01: troca de senha — a UI usa /auth/change-password (rota real).
    const legacyPassword = await api.post('/api/v1/auth/password/change', {
      headers,
      data: { current_password: 'x', new_password: 'y' },
    });
    expect(legacyPassword.status(), 'rota antiga /auth/password/change deve inexistir').toBe(404);
    const rightPassword = await api.post('/api/v1/auth/change-password', {
      headers,
      data: { current_password: 'x', new_password: 'y' },
    });
    expect([400, 401, 422], 'rota real existe e rejeita payload inválido').toContain(rightPassword.status());

    // F-02: progresso de aprendizado — UI usa POST/completed_modules.
    const putLearning = await api.put('/api/v1/learning/progress', {
      headers,
      data: { completed_ids: [] },
    });
    expect([404, 405], 'PUT /learning/progress não existe').toContain(putLearning.status());
    const postLearning = await api.post('/api/v1/learning/progress', {
      headers,
      data: { completed_modules: [] },
    });
    expect(postLearning.status(), 'POST /learning/progress existe').toBe(200);

    // F-03: relatório executivo — três rotas intelligence/* implementadas.
    for (const route of [
      '/api/v1/intelligence/tech-debt/calmon-ai-hub',
      '/api/v1/intelligence/productivity-roi',
      '/api/v1/intelligence/executive-report?project_id=calmon-ai-hub',
    ]) {
      const res = await api.get(route);
      expect(res.status(), `${route} deve responder 200`).toBe(200);
    }

    // F-04: versão versionada da API mobile é a única usada pelo cliente.
    const legacy = await api.get('/api/assistant/system/diagnostics');
    expect(legacy.headers()['content-type'] || '').toContain('text/html');
    const v1 = await api.get('/api/v1/assistant/system/diagnostics');
    expect([200, 401, 403], 'endpoint versionado existe').toContain(v1.status());

    await api.dispose();
  });

  test('F-02 na prática: marcar um guia no /learning usa POST e recebe 200', async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(90_000);
    const state = await authenticate(request);
    if (state.cookies.length > 0) await context.addCookies(state.cookies);
    await preparePage(page);

    await page.goto('/learning', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Guias Rápidos/ }).first().click();
    await page.getByRole('button', { name: /Ler guia/i }).first().click();

    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/learning/progress'), { timeout: 10_000 }),
      page.getByRole('button', { name: /Concluído|Marcar como Concluído/i }).click(),
    ]);

    expect(response.request().method(), 'UI envia POST').toBe('POST');
    expect(response.status(), 'backend aceita o payload novo').toBe(200);
  });
});
