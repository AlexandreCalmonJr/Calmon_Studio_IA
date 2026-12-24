import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Estúdio de Mídias do frontend novo contra o backend real (`/media`).
 *
 * Requer o `frontend-server` (Vite) em 127.0.0.1:5174 e o backend em
 * 127.0.0.1:3000 (o proxy `/api` do Vite aponta para ele). Sem o dev server do
 * frontend, o teste é pulado em vez de falhar.
 *
 * A geração de imagem não é disparada no e2e (depende de provedor configurado e
 * de custo real); o teste cobre a carga da galeria, os estados locais e os
 * diálogos, que são o caminho comum da página.
 */

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath =
      typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

test.describe('Frontend novo → backend: Estúdio de Mídias', () => {
  test('carrega a galeria e abre histórico e configurações avançadas', async ({ page }) => {
    test.setTimeout(90_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const sidebar = page.locator('aside').first();
    const galleryResponse = waitForApi(page, 'GET', '/api/v1/media/assets');
    await sidebar.getByRole('button', { name: 'Estúdio de Mídias', exact: true }).click();
    expect((await galleryResponse).status(), 'GET /media/assets').toBe(200);

    await expect(
      page.getByRole('heading', { name: 'Estúdio de Mídias', exact: true })
    ).toBeVisible();
    await expect(page.getByLabel('Prompt de criação')).toBeVisible();

    // Sem prompt, a geração fica bloqueada em vez de chamar o backend.
    await expect(page.getByRole('button', { name: 'Gerar Mídia', exact: true })).toBeDisabled();

    // O histórico lê a mesma galeria do backend (vazia ou com itens da sessão).
    await page.getByRole('button', { name: 'Histórico de Mídias' }).click();
    const historyDialog = page.getByRole('dialog');
    await expect(historyDialog.getByText('Histórico de Mídias')).toBeVisible();
    await historyDialog.getByRole('button', { name: 'Fechar' }).click();
    await expect(historyDialog).toHaveCount(0);

    // Configurações avançadas expõem modelo, resolução e status real do provedor.
    await page.getByRole('button', { name: 'Configurações avançadas' }).click();
    const advancedDialog = page.getByRole('dialog');
    await expect(advancedDialog.getByText('Provedor Gemini:')).toBeVisible();
    await expect(advancedDialog.getByLabel('Modelo de imagem')).toBeVisible();
    await advancedDialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await expect(advancedDialog).toHaveCount(0);

    // Artefatos locais (Python): com o worker online, gera um PNG real sem IA.
    await expect(
      page.getByRole('heading', { name: 'Artefatos locais (Python)', exact: true })
    ).toBeVisible();
    const pythonOnline = await page
      .getByText('Python online', { exact: true })
      .first()
      .isVisible()
      .catch(() => false);
    if (pythonOnline) {
      const imageResponse = waitForApi(page, 'POST', '/api/v1/python/artifacts/image');
      await page.getByRole('button', { name: 'Imagem PNG', exact: true }).click();
      expect((await imageResponse).status(), 'POST /python/artifacts/image').toBe(200);
      await expect(page.getByText(/gerado pelo Python/).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Baixar', exact: true })).toBeVisible();
    }

    expect(pageErrors, 'erros JS na página de mídias').toEqual([]);
  });
});
