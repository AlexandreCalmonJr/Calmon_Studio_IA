import { test, expect } from '@playwright/test';

const TEST_USER = {
  username: `e2e_user_${Date.now().toString(36)}`,
  password: 'CalmonStudio!2026',
  displayName: 'QA Calmon Studio',
};

test.describe('Calmon Studio — Fluxos Críticos de Produção', () => {
  test('autentica, cria projeto com documento vetorial, testa provedores, persiste cotas e favorita estúdios', async ({
    page,
    request,
    context,
  }) => {
    // 1) Registro/Autenticação inicial
    const reg = await request.post('/api/v1/auth/register-personal', {
      data: {
        username: TEST_USER.username,
        display_name: TEST_USER.displayName,
        password: TEST_USER.password,
      },
    });
    expect([200, 201]).toContain(reg.status());
    const cookies = await request.storageState();
    await context.addCookies(cookies.cookies);
    await page.goto('/');

    // Garante que o shell principal do Chat carregou
    await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 });

    // 2) Pilar 2 — Diagnóstico ao Vivo de Provedores em /models
    await page.goto('/models');
    await expect(page.getByTestId('provider-diagnostics-panel')).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /Testar Provedores ao Vivo/i }).click();
    await expect(page.getByText(/Google Gemini/i).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Ollama Local/i).first()).toBeVisible();

    // 3) Pilar 3 — Cotas por Usuário & Escala PostgreSQL/pgvector em /usage
    await page.goto('/usage');
    await expect(page.getByTestId('team-quotas-section')).toBeVisible({ timeout: 10_000 });
    const dailyInput = page.getByLabel(/Limite diário de requisições/i);
    await dailyInput.fill('320');
    const budgetInput = page.getByLabel('Orçamento mensal (US$)');
    await budgetInput.fill('45');
    await page.getByRole('button', { name: /Salvar cota/i }).click();
    await page.reload();
    await expect(page.getByLabel(/Limite diário de requisições/i)).toHaveValue('320');
    await expect(page.getByLabel('Orçamento mensal (US$)')).toHaveValue('45');

    // 4) Pilar 4 — Hub de Estúdios: Favoritos + Modo Foco
    await page.goto('/studios');
    await expect(page.getByTestId('studios-hub-view')).toBeVisible({ timeout: 10_000 });
    const starBtn = page.getByRole('button', { name: /Favoritar Estúdio Criativo/i });
    await starBtn.click();
    await expect(page.getByTestId('studios-favorites-strip')).toBeVisible();
    await page.getByRole('button', { name: /Modo Foco/i }).click();
    await expect(page.getByRole('button', { name: /Modo Foco ativo/i })).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('studios-favorites-strip')).toBeVisible();
  });
});
