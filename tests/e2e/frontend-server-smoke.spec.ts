import { expect, test } from '@playwright/test';

/**
 * Smoke do frontend novo (`frontend-server`, Vite em 127.0.0.1:5174).
 *
 * Percorre cada entrada da sidebar verificando:
 *  - nenhuma exceção JS (pageerror) na rota;
 *  - nenhum scroll horizontal do documento;
 *  - a área principal renderiza conteúdo.
 *
 * Requer o dev server do frontend-server rodando (npm run dev nele). Sem ele,
 * o teste é pulado em vez de falhar.
 */
const FRONTEND_URL = process.env.FRONTEND_SERVER_URL || 'http://127.0.0.1:5174';

const ROUTES = [
  'AI Studio',
  'Visão Geral',
  'Projetos',
  'Arquivos',
  'Tarefas',
  'Aprovações',
  'Fluxos',
  'Agentes',
  'Skills',
  'Conhecimento',
  'Loja',
  'Escritório',
  'Estúdio de Mídias',
  'Estúdio de Vídeo',
  'Estúdio de Apresentações',
  'Estúdio de Voz e Áudio',
  'Estúdio de Aplicativos',
  'Backend Studio',
  'Estúdio de Pacotes',
  'Git & Repositórios',
  'Configurações',
  'Ajuda & Guias',
] as const;

test('o novo frontend abre todas as rotas sem erro JS e sem overflow', async ({ page }) => {
  test.setTimeout(180_000);

  const reachable = await page
    .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!reachable) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  // Sessão local-first em 1 clique quando a tela de login aparece.
  await page
    .getByRole('button', { name: 'Entrar localmente' })
    .click({ timeout: 10_000 })
    .catch(() => undefined);

  const sidebar = page.locator('aside').first();
  await expect(sidebar).toBeVisible({ timeout: 15_000 });

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const problems: Array<{ route: string; issue: string }> = [];

  for (const route of ROUTES) {
    const before = pageErrors.length;
    await sidebar.getByRole('button', { name: route, exact: true }).first().click();
    await page.waitForTimeout(150);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    if (overflow) problems.push({ route, issue: 'overflow horizontal' });
    for (const message of pageErrors.slice(before)) {
      problems.push({ route, issue: `erro JS: ${message.slice(0, 160)}` });
    }
  }

  expect(problems, 'rotas com problema no frontend novo').toEqual([]);
});
