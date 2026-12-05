import { expect, test } from '@playwright/test';

const ALL_ROUTES = [
  '/',
  '/chat',
  '/creative_studio',
  '/tasks',
  '/workflows',
  '/agents',
  '/knowledge',
  '/workspace',
  '/coding',
  '/architecture',
  '/app_builder',
  '/github_import',
  '/android_app',
  '/brain_server',
  '/companion',
  '/remote',
  '/security',
  '/approvals',
  '/usage',
  '/backend_studio',
  '/quality',
  '/design',
  '/executive_report',
  '/server_logs',
  '/advisor',
  '/skills',
  '/store',
  '/pack_studio',
  '/learning',
  '/settings',
  '/models',
];

test.describe('Calmon Studio Full Desktop E2E (Modo Avançado)', () => {
  test('autentica admin, verifica 18 agentes + NVIDIA provider e navega pelas 31 rotas sem erros', async ({
    page,
    request,
    context,
  }) => {
    // 1. Registrar/autenticar conta pessoal no servidor de teste
    const reg = await request.post('/api/v1/auth/register-personal', {
      data: {
        username: 'e2eadmin',
        display_name: 'E2E Admin',
        password: 'E2EPassword123!',
      },
    });
    expect([200, 201, 409]).toContain(reg.status());

    if (reg.status() === 409) {
      const login = await request.post('/api/v1/auth/login', {
        data: { username: 'e2eadmin', password: 'E2EPassword123!' },
      });
      expect(login.status()).toBe(200);
    }

    // 2. Verificar endpoint de agentes e provedor nativo NVIDIA NIM
    const agentsRes = await request.get('/api/v1/agents');
    expect(agentsRes.status()).toBe(200);
    const agentsBody = await agentsRes.json();
    const agentsList = Array.isArray(agentsBody) ? agentsBody : agentsBody.agents || [];
    expect(agentsList.length).toBeGreaterThanOrEqual(18);

    const providersRes = await request.get('/api/v1/settings/provider-keys');
    expect(providersRes.status()).toBe(200);
    const providersBody = await providersRes.json();
    const hasNvidia = (providersBody.providers || []).some((p: any) => p.provider === 'nvidia');
    expect(hasNvidia).toBe(true);

    // 3. Sincronizar cookies no browser e ativar Modo Avançado
    const state = await request.storageState();
    if (state.cookies.length > 0) {
      await context.addCookies(state.cookies);
    }

    await page.setViewportSize({ width: 1366, height: 860 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.includes('experience_mode')) {
          localStorage.setItem(k, 'engineering');
        }
      }
      localStorage.setItem('calmon_models_ui_mode', 'advanced');
    });

    const pageErrors: string[] = [];
    const http500s: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
    });

    // 4. Percorrer todas as 31 rotas Desktop
    for (const route of ALL_ROUTES) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(350);

      const metrics = await page.evaluate(() => {
        const root = document.getElementById('root');
        const text = (root?.innerText || '').trim();
        return {
          hasErrorBoundary: text.includes('Algo deu errado neste módulo'),
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
          textLen: text.length,
        };
      });

      expect(metrics.hasErrorBoundary, `ErrorBoundary em ${route}`).toBe(false);
      expect(metrics.overflowX, `Overflow horizontal em ${route}`).toBe(false);
      expect(metrics.textLen, `Conteúdo vazio em ${route}`).toBeGreaterThan(100);
    }

    // 5. Validar fluxo de sub-abas em Configurações > Modelos & Hardware (Modo Avançado)
    await page.goto('/models', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    await expect(page.getByRole('tab', { name: /Melhor Modelo por Agente/i })).toBeVisible();
    await page.getByRole('tab', { name: /Melhor Modelo por Agente/i }).click();
    await expect(page.getByText(/Aplicar em 1 clique/i)).toBeVisible();

    // 6. Validar fluxo de abas horizontais no Estúdio de Pacotes
    await page.goto('/pack_studio', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    await expect(page.getByRole('tab', { name: /1\. Identidade/i })).toBeVisible();
    await page.getByRole('tab', { name: /2\. Módulos/i }).click();
    await expect(page.getByText(/Módulos Desbloqueados/i)).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(http500s).toEqual([]);
  });
});
