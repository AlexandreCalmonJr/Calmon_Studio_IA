import { expect, test } from '@playwright/test';
import { FRONTEND_URL } from './frontendServerAuth';

/**
 * Tela de entrada (login) do frontend novo contra o backend real.
 *
 * Cobre a apresentação do estúdio, o formulário de conta, validação de
 * credenciais, o botão de entrada local em 1 clique e a responsividade.
 */

test.describe('Frontend novo: tela de entrada', () => {
  test('mostra a identidade do estúdio, valida credenciais e entra localmente', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const reachable = await page
      .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (!reachable) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().clearCookies();
    await page.reload({ waitUntil: 'domcontentloaded' });

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await expect(
      page.getByRole('heading', { name: 'Entrar no Calmon Studio', exact: true })
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Calmon Studio').first()).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /Seus agentes, estúdios e dados/ })
    ).toBeVisible();

    // Destaques da apresentação (mesmo padrão visual das telas: cards do kit).
    for (const title of [
      'Modo Live',
      'Estúdios criativos',
      'Agentes & Fluxos',
      'Backend Rust + SQLite',
    ]) {
      await expect(page.getByText(title, { exact: true })).toBeVisible();
    }
    await expect(page.getByText('Local-first', { exact: true })).toBeVisible();
    await expect(page.getByText(/Dados no seu computador/)).toBeVisible();

    // Sem overflow horizontal no desktop.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
      'overflow horizontal no login (desktop)'
    ).toBe(false);

    // Entrada principal em 1 clique (local-first) + formulário de conta.
    const localButton = page.getByRole('button', { name: 'Entrar localmente' });
    await expect(localButton).toBeVisible();
    await expect(localButton).toBeEnabled();
    await expect(page.locator('form[aria-label="Entrar com usuário e senha"]')).toBeVisible();
    await expect(page.locator('#login-username')).toBeVisible();
    await expect(page.locator('#login-password')).toBeVisible();

    // Mostrar/ocultar senha.
    const passwordInput = page.locator('#login-password');
    await expect(passwordInput).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Mostrar senha' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Ocultar senha' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    // Credenciais inválidas: alerta do backend e continua na tela de entrada.
    await page.locator('#login-username').fill('admin');
    await page.locator('#login-password').fill('senha-errada-e2e');
    const loginResponse = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/v1/auth/password-login' &&
        res.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Entrar com senha' }).click();
    expect((await loginResponse).status(), 'POST /auth/password-login (inválido)').toBe(401);
    await expect(page.getByRole('alert')).toContainText('Utilizador ou palavra-passe inválidos.');
    await expect(
      page.getByRole('heading', { name: 'Entrar no Calmon Studio', exact: true })
    ).toBeVisible();

    // Entrada local em 1 clique → app autenticado.
    const localResponse = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/v1/auth/local' &&
        res.request().method() === 'POST'
    );
    await localButton.click();
    expect((await localResponse).status(), 'POST /auth/local').toBe(200);
    await expect(page.locator('aside').first()).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole('heading', { name: 'Entrar no Calmon Studio', exact: true })
    ).toHaveCount(0);

    expect(pageErrors, 'erros JS na tela de entrada').toEqual([]);
  });

  test('não tem overflow horizontal no celular e mantém a entrada local visível', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const reachable = await page
      .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (!reachable) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.context().clearCookies();
    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect(
      page.getByRole('heading', { name: 'Entrar no Calmon Studio', exact: true })
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Entrar localmente' })).toBeVisible();
    await expect(page.locator('#login-username')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
      'overflow horizontal no login (mobile)'
    ).toBe(false);
  });
});
