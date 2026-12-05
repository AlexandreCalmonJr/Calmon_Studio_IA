import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Fase 1 — contratos P0/P1 da auditoria de integração.
 *
 * Cobre, de ponta a ponta:
 *  - F-01 troca de senha: a rota correta existe e a antiga não;
 *  - F-02 aprendizado: `POST /learning/progress` com `completed_modules`;
 *  - F-03 relatório executivo: `intelligence/*` responde 200 com dados reais;
 *  - F-04 mobile companion: pareamento e diagnóstico em `/api/v1/...`;
 *  - gate do `/remote`: admin vê o módulo, developer recebe bloqueio explícito
 *    sem chamar a API e tomar 403.
 */

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

const ORIGIN = 'http://127.0.0.1:3099';

async function adminLogin(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(res.status(), 'login admin').toBe(200);
  const state = await request.storageState();
  const csrf = state.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  return {
    cookies: state.cookies,
    headers: { Origin: ORIGIN, 'x-csrf-token': csrf },
  };
}

async function dismissOnboarding(page: Page): Promise<void> {
  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  // O HUD do assistente pode montar o modal alguns instantes depois do
  // `domcontentloaded`; aguarda um pouco antes de desistir.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (await skip.isVisible().catch(() => false)) break;
    await page.waitForTimeout(150);
  }
  if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
  await page
    .locator('.calmon-hud-onboarding-backdrop')
    .waitFor({ state: 'hidden', timeout: 3000 })
    .catch(() => {});
}

test.describe('Fase 1 — contratos P0/P1', () => {
  test.describe.configure({ mode: 'serial' });

  test('F-01: troca de senha usa /auth/change-password', async ({ request }) => {
    const { headers } = await adminLogin(request);
    const payload = {
      current_password: 'senha-atual-incorreta-para-teste',
      new_password: 'NovaSenhaDeTeste123!',
    };

    const legacy = await request.post('/api/v1/auth/password/change', {
      headers,
      data: payload,
    });
    expect(legacy.status(), 'rota antiga /auth/password/change deve inexistir').toBe(404);

    const current = await request.post('/api/v1/auth/change-password', {
      headers,
      data: payload,
    });
    expect(current.status(), 'rota correta deve existir e validar a senha atual').toBe(401);
    const body = await current.json();
    expect(body.code).toBe('invalid_current_password');
  });

  test('F-02: aprendizado persiste via POST + completed_modules', async ({
    page,
    request,
    context,
  }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    // Contrato do backend: POST grava, GET devolve o mesmo formato.
    const marker = `guide_e2e_${Date.now()}`;
    const post = await request.post('/api/v1/learning/progress', {
      headers: { Origin: ORIGIN, 'x-csrf-token': cookies.find((c) => c.name === 'calmon_csrf')?.value ?? '' },
      data: { completed_modules: [marker] },
    });
    expect(post.status(), 'POST /learning/progress').toBe(200);
    const postBody = await post.json();
    expect(postBody.completed_modules).toContain(marker);

    const get = await request.get('/api/v1/learning/progress');
    expect(get.status()).toBe(200);
    const getBody = await get.json();
    expect(getBody.completed_modules).toContain(marker);

    // Contrato do frontend: a UI envia POST com `completed_modules`.
    await page.goto('/learning', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);
    await page.getByRole('button', { name: /^Guias Rápidos/ }).first().click();
    await page.getByRole('button', { name: 'Ler guia →' }).first().click();

    const requestPromise = page.waitForRequest(
      (req) => new URL(req.url()).pathname === '/api/v1/learning/progress' && req.method() === 'POST',
      { timeout: 15_000 },
    );
    const responsePromise = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/v1/learning/progress' && res.request().method() === 'POST',
      { timeout: 15_000 },
    );

    const markButton = page.getByRole('button', { name: /Concluído|Marcar como Concluído/ }).first();
    await expect(markButton).toBeVisible();
    await markButton.click();

    const sent = await requestPromise;
    const sentBody = JSON.parse(sent.postData() || '{}');
    expect(sentBody.completed_ids, 'payload antigo não deve ser enviado').toBeUndefined();
    expect(Array.isArray(sentBody.completed_modules)).toBe(true);

    const response = await responsePromise;
    expect(response.status(), 'POST disparado pela UI').toBe(200);
  });

  test('F-03: relatório executivo recebe dados reais de intelligence/*', async ({
    page,
    request,
    context,
  }) => {
    const { cookies, headers } = await adminLogin(request);
    await context.addCookies(cookies);

    // `/executive-report` pertence ao pacote engineering_architecture.
    const installed = await request.post('/api/v1/packs/engineering_architecture/install', {
      headers,
      data: {},
    });
    expect([200, 409], 'instalar engineering_architecture').toContain(installed.status());

    // Contratos diretos.
    const roi = await request.get('/api/v1/intelligence/productivity-roi', { headers });
    expect(roi.status(), 'GET productivity-roi').toBe(200);
    const roiBody = await roi.json();
    expect(typeof roiBody.total_tasks_completed).toBe('number');
    expect(typeof roiBody.cost_saved_usd).toBe('number');

    const debt = await request.get('/api/v1/intelligence/tech-debt/calmon-ai-hub');
    expect(debt.status(), 'GET tech-debt').toBe(200);
    const debtBody = await debt.json();
    expect(debtBody.metrics.total_files).toBeGreaterThan(0);
    expect(Array.isArray(debtBody.recommendations)).toBe(true);
    expect(['workspace_files', 'ide_store', 'metadata']).toContain(debtBody.source);

    const report = await request.get('/api/v1/intelligence/executive-report?project_id=calmon-ai-hub');
    expect(report.status(), 'GET executive-report').toBe(200);
    const reportBody = await report.json();
    expect(reportBody.markdown).toContain('# Relatório Executivo');

    // UI: nenhuma chamada 4xx e relatório renderizado.
    const intelligenceStatuses: string[] = [];
    page.on('response', (res) => {
      const path = new URL(res.url()).pathname;
      if (path.startsWith('/api/v1/intelligence/')) {
        intelligenceStatuses.push(`${res.status()} ${path}`);
      }
    });

    await page.goto('/executive-report', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    await expect(page.getByRole('heading', { name: /Relatório Executivo Consolidado/i })).toBeVisible();
    await expect(page.locator('pre').first()).toContainText('# Relatório Executivo', {
      timeout: 20_000,
    });

    expect(intelligenceStatuses.filter((entry) => !entry.startsWith('200 '))).toEqual([]);
  });

  test('F-04: mobile companion chama somente /api/v1', async ({ page, request, context }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    const legacyCalls: string[] = [];
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (path.startsWith('/api/') && !path.startsWith('/api/v1/')) legacyCalls.push(path);
    });

    await page.route('**/api/v1/assistant/mobile/pair/exchange', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, deviceToken: 'e2e-device-token' }),
      }),
    );
    await page.route('**/api/v1/assistant/system/diagnostics', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          report: {
            networkOnline: true,
            diskHealth: 'OK',
            signedDriversNote: 'Assinados',
            wingetAvailable: true,
          },
        }),
      }),
    );

    await page.goto('/mobile-companion', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    await page.getByRole('button', { name: 'Conectar ao Calmon Studio' }).click();
    await page.getByLabel('Endereço do Calmon Studio').fill(ORIGIN);
    await page.getByLabel('Código de pareamento').fill('E2E-CODE');

    const pairRequest = page.waitForRequest(
      (req) => new URL(req.url()).pathname === '/api/v1/assistant/mobile/pair/exchange',
      { timeout: 15_000 },
    );
    await page.getByRole('button', { name: 'Parear Dispositivo' }).click();
    await pairRequest;

    await expect(page.getByText(/Conectado ao Studio/)).toBeVisible({ timeout: 10_000 });

    const diagnosticsRequest = page.waitForRequest(
      (req) => new URL(req.url()).pathname === '/api/v1/assistant/system/diagnostics',
      { timeout: 15_000 },
    );
    await page.getByTitle('Saúde do PC remoto').click();
    await diagnosticsRequest;
    await expect(page.getByText('Disco:')).toBeVisible({ timeout: 10_000 });

    expect(legacyCalls, 'nenhuma chamada deve usar /api/... sem /v1').toEqual([]);
  });

  test('gate do /remote: admin vê o módulo e developer recebe bloqueio explícito', async ({
    browser,
    page,
    request,
    context,
  }) => {
    const { cookies, headers } = await adminLogin(request);
    await context.addCookies(cookies);

    // Admin enxerga o módulo.
    await page.goto('/remote', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);
    await expect(page.getByRole('heading', { name: /Controle Remoto & KDE Connect/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Acesso não disponível' })).toHaveCount(0);

    // Cria um developer via API de admin (sem depender do rate limit de registro).
    const suffix = Date.now().toString(36);
    const developer = {
      username: `dev_e2e_${suffix}`,
      display_name: `Developer E2E ${suffix}`,
      password: 'DeveloperE2EPassword123!',
      role: 'developer',
    };
    const created = await request.post('/api/v1/auth/users', { headers, data: developer });
    expect([201, 409]).toContain(created.status());

    const devContext = await browser.newContext({ baseURL: ORIGIN });
    const devLogin = await devContext.request.post('/api/v1/auth/password-login', {
      data: { username: developer.username, password: developer.password },
    });
    expect(devLogin.status(), 'login developer').toBe(200);

    const devPage = await devContext.newPage();
    const remoteApiCalls: string[] = [];
    devPage.on('response', (res) => {
      const path = new URL(res.url()).pathname;
      if (path.startsWith('/api/v1/remote')) remoteApiCalls.push(`${res.status()} ${path}`);
    });

    await devPage.goto('/remote', { waitUntil: 'domcontentloaded' });
    await expect(devPage.getByRole('heading', { name: 'Acesso não disponível' })).toBeVisible();
    expect(
      remoteApiCalls.filter((entry) => entry.startsWith('403')),
      'developer não deve chamar a API admin do /remote',
    ).toEqual([]);

    await devContext.close();
  });
});
