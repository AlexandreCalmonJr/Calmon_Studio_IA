import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Estúdio de Vídeo do frontend novo contra o backend real (`/media/videos`).
 *
 * Requer o `frontend-server` (Vite) em 127.0.0.1:5174 e o backend em
 * 127.0.0.1:3000. Sem o dev server do frontend, o teste é pulado.
 *
 * Não dispara geração real de vídeo (custosa e dependente de provedor): cobre a
 * carga da galeria, o estado inicial do formulário e o painel de configurações.
 */

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath =
      typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

test.describe('Frontend novo → backend: Estúdio de Vídeo', () => {
  test('carrega os vídeos e mantém a geração bloqueada sem prompt', async ({ page }) => {
    test.setTimeout(90_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const sidebar = page.locator('aside').first();
    const galleryResponse = waitForApi(page, 'GET', '/api/v1/media/assets');
    await sidebar.getByRole('button', { name: 'Estúdio de Vídeo', exact: true }).click();
    expect((await galleryResponse).status(), 'GET /media/assets').toBe(200);

    await expect(
      page.getByRole('heading', { name: 'Estúdio de Vídeo', exact: true })
    ).toBeVisible();
    await expect(page.getByLabel('Prompt de vídeo')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Gerar Vídeo', exact: true })).toBeDisabled();

    // Configurações reais de geração: modelo, proporção, duração e resolução.
    await expect(page.getByLabel('Modelo de Vídeo')).toBeVisible();
    await expect(page.getByLabel('Duração')).toBeVisible();
    await expect(page.getByLabel('Resolução de saída')).toBeVisible();
    await expect(page.getByLabel('Movimento de câmera')).toBeVisible();

    expect(pageErrors, 'erros JS na página de vídeo').toEqual([]);
  });
});
