import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Aba Trabalho do frontend novo contra o backend real: Projetos e Explorador
 * de arquivos (as demais páginas já são cobertas pelo smoke de rotas).
 *
 * Requer `frontend-server` em 127.0.0.1:5174 e o backend em 127.0.0.1:3000.
 */

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath =
      typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

test.describe('Frontend novo → backend: aba Trabalho', () => {
  test('Projetos: lista, importa e exclui uma pasta do workspace', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();

    const listResponse = waitForApi(page, 'GET', '/api/v1/workspace/projects');
    await sidebar.getByRole('button', { name: 'Projetos', exact: true }).click();
    expect((await listResponse).status(), 'GET /workspace/projects').toBe(200);

    const projectName = `E2E Docs ${Date.now()}`;
    await page.getByRole('button', { name: 'Novo Projeto', exact: true }).click();
    await page.getByLabel('Caminho relativo da pasta').fill('docs');
    await page.getByLabel('Nome (opcional)').fill(projectName);

    const importResponse = waitForApi(page, 'POST', '/api/v1/workspace/import');
    await page.getByRole('button', { name: 'Importar projeto' }).click();
    const imported = await importResponse;
    expect(imported.status(), 'POST /workspace/import').toBe(201);
    const created = (await imported.json()) as { id: string; name: string };
    await expect(page.getByText(created.name).first()).toBeVisible();

    // O projeto importado abre arquivos reais no Explorador (regressão do
    // caminho duplicado: `path` + prefixo da pasta em `files`).
    await sidebar.getByRole('button', { name: 'Arquivos', exact: true }).click();
    await page.getByRole('tab', { name: 'Explorador' }).click();
    await page.getByRole('button', { name: new RegExp(created.name) }).first().click();
    const importedRow = page.locator('tbody tr').first();
    await expect(importedRow).toBeVisible({ timeout: 15_000 });
    const importedFileResponse = waitForApi(
      page,
      'GET',
      /^\/api\/v1\/workspace\/projects\/[^/]+\/file$/
    );
    await importedRow.click();
    expect((await importedFileResponse).status(), 'arquivo do projeto importado').toBe(200);

    // Volta para Projetos e exclui o projeto importado.
    await sidebar.getByRole('button', { name: 'Projetos', exact: true }).click();
    await expect(
      page.getByRole('button', { name: `Excluir projeto ${created.name}` })
    ).toBeVisible({ timeout: 15_000 });
    const deleteResponse = waitForApi(
      page,
      'DELETE',
      `/api/v1/workspace/projects/${created.id}`
    );
    await page.getByRole('button', { name: `Excluir projeto ${created.name}` }).click();
    await page.getByRole('button', { name: 'Excluir', exact: true }).click();
    expect((await deleteResponse).status(), 'DELETE /workspace/projects/:id').toBe(200);
    await expect(page.getByRole('button', { name: `Excluir projeto ${created.name}` })).toHaveCount(0);
  });

  test('Explorador: abre o conteúdo real de um arquivo do projeto', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();

    const projectsResponse = waitForApi(page, 'GET', '/api/v1/workspace/projects');
    await sidebar.getByRole('button', { name: 'Arquivos', exact: true }).click();
    await page.getByRole('tab', { name: 'Explorador' }).click();
    expect((await projectsResponse).status(), 'GET /workspace/projects').toBe(200);

    const textRow = page
      .locator('tbody tr')
      .filter({ hasText: /\.(tsx|ts|json|md|css)\b/ })
      .first();
    await expect(textRow).toBeVisible({ timeout: 15_000 });

    const fileResponse = waitForApi(
      page,
      'GET',
      /^\/api\/v1\/workspace\/projects\/[^/]+\/file$/
    );
    await textRow.click();
    expect((await fileResponse).status(), 'GET /workspace/projects/:id/file').toBe(200);
    await expect(page.getByText('Pré-visualização do conteúdo')).toBeVisible({ timeout: 15_000 });
  });
});
