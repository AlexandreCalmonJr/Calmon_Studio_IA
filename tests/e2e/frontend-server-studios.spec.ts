import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Demais estúdios do frontend novo contra o backend real.
 *
 * Requer o `frontend-server` (Vite) em 127.0.0.1:5174 e o backend em
 * 127.0.0.1:3000. Sem o dev server do frontend, o teste é pulado.
 *
 * Cada estúdio é validado pela API que carrega e por uma interação segura
 * (consulta SQL somente leitura, modal, troca de aba) — nunca por geração de
 * mídia ou IA, que é cara e depende de provedor.
 */

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath =
      typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

test.describe('Frontend novo → backend: demais estúdios', () => {
  test('cada estúdio carrega sua API real e responde a uma interação segura', async ({ page }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    // --- Escritório: agentes + estado do escritório ---
    {
      const agents = waitForApi(page, 'GET', '/api/v1/agents');
      const office = waitForApi(page, 'GET', '/api/v1/office/state');
      await sidebar.getByRole('button', { name: 'Escritório', exact: true }).click();
      expect((await agents).status(), 'GET /agents').toBe(200);
      expect((await office).status(), 'GET /office/state').toBe(200);
      await expect(page.getByRole('heading', { name: 'Escritório', exact: true })).toBeVisible();
      await expect(page.getByText('Estações por departamento')).toBeVisible();
    }

    // --- Backend Studio: bancos reais + console SQL somente leitura ---
    {
      const databases = waitForApi(
        page,
        'GET',
        '/api/v1/backend-studio/databases/workspace'
      );
      const inspect = waitForApi(page, 'POST', '/api/v1/backend-studio/sql/inspect');
      await sidebar.getByRole('button', { name: 'Backend Studio', exact: true }).click();
      expect((await databases).status(), 'GET /backend-studio/databases').toBe(200);
      expect((await inspect).status(), 'POST /backend-studio/sql/inspect').toBe(200);
      await expect(
        page.getByRole('heading', { name: 'Entidades do Projeto', exact: true })
      ).toBeVisible();

      const query = waitForApi(page, 'POST', '/api/v1/backend-studio/sql/query');
      await page.getByRole('textbox', { name: 'Consulta SQL' }).fill(
        'SELECT name, type FROM sqlite_master LIMIT 5;'
      );
      await page.getByRole('button', { name: 'Executar', exact: true }).click();
      expect((await query).status(), 'POST /backend-studio/sql/query').toBe(200);
      await expect(page.getByText(/\d+ linhas · \d+ ms/)).toBeVisible();
    }

    // --- Aplicativos: lista do construtor real ---
    {
      const apps = waitForApi(page, 'GET', '/api/v1/apps');
      await sidebar.getByRole('button', { name: 'Estúdio de Aplicativos', exact: true }).click();
      expect((await apps).status(), 'GET /apps').toBe(200);
      await expect(
        page.getByRole('heading', { name: 'Estúdio de Aplicativos', exact: true })
      ).toBeVisible();
    }

    // --- Apresentações: decks do backend + aba de layouts ---
    {
      const decks = waitForApi(page, 'GET', '/api/v1/presentations');
      await sidebar
        .getByRole('button', { name: 'Estúdio de Apresentações', exact: true })
        .click();
      expect((await decks).status(), 'GET /presentations').toBe(200);
      await expect(page.getByText('Slides', { exact: true }).first()).toBeVisible();
      await page.getByRole('tab', { name: 'Layout', exact: true }).click();
      await expect(page.getByText('Layouts do Slide')).toBeVisible();
    }

    // --- Voz & Áudio: catálogo real + modal de vozes ---
    {
      const engines = waitForApi(page, 'GET', '/api/v1/voice/engines');
      await sidebar
        .getByRole('button', { name: 'Estúdio de Voz e Áudio', exact: true })
        .click();
      expect((await engines).status(), 'GET /voice/engines').toBe(200);
      await expect(
        page.getByRole('heading', { name: 'Estúdio de Voz e Áudio', exact: true })
      ).toBeVisible();
      await page.getByRole('button', { name: 'Adicionar Voz' }).click();
      const catalog = page.getByRole('dialog');
      await expect(catalog.getByText('Catálogo de vozes')).toBeVisible();
      await catalog.getByLabel('Fechar').click();
      await expect(catalog).toHaveCount(0);
    }

    // --- Pacotes: brand kits do backend ---
    {
      const kits = waitForApi(page, 'GET', '/api/v1/brand-kits');
      await sidebar.getByRole('button', { name: 'Estúdio de Pacotes', exact: true }).click();
      expect((await kits).status(), 'GET /brand-kits').toBe(200);
      await expect(
        page.getByRole('heading', { name: 'Estúdio de Pacotes', exact: true })
      ).toBeVisible();
    }

    // --- Conhecimento: painel de Ontologia (sidecar opcional) ---
    {
      const status = waitForApi(page, 'GET', '/api/v1/ontology/status');
      await sidebar.getByRole('button', { name: 'Conhecimento', exact: true }).click();
      await page.getByRole('tab', { name: 'Ontologia', exact: true }).click();
      expect((await status).status(), 'GET /ontology/status').toBe(200);
      await expect(page.getByText('Ontology Anything', { exact: false }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Atualizar', exact: true })).toBeVisible();
    }

    expect(pageErrors, 'erros JS nos estúdios').toEqual([]);
  });
});
