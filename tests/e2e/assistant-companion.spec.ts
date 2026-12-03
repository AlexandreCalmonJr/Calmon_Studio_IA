import { test, expect } from '@playwright/test';

test.describe('Calmon Assistente & Mobile Companion E2E', () => {
  test('rota /mobile-companion abre direto sem tela de login, exibe HUD em português e notificação acionável', async ({
    page,
  }) => {
    await page.goto('/mobile-companion');

    // Não deve exigir senha/login do Studio
    await expect(page.getByText('Modo Local (sem pareamento)')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Conectar ao Calmon Studio' })).toBeVisible();

    // Fecha onboarding se aparecer
    const skipBtn = page.getByRole('button', { name: 'Fechar boas-vindas' });
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click();
    }

    // Verifica que não há estados crus em inglês na UI
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/\b(IDLE|LISTENING|SPEAKING|WAITING_APPROVAL)\b/);

    // Testa simulação de notificação acionável em português
    await page.getByTitle('Simular notificação acionável').click();
    await expect(page.getByRole('button', { name: 'Autorizar' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Recusar' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Adiar 15 min' })).toBeVisible();
    await page.getByRole('button', { name: 'Recusar' }).click();
    await expect(page.getByRole('button', { name: 'Adiar 15 min' })).toBeHidden();
  });

  test('fluxo autenticado cobre /assistente (Modo Assistente <-> Studio), pastas NotebookLM (/knowledge) e Voz/Governança (/settings)', async ({
    page,
    request,
    context,
  }) => {
    const uname = `e2e_comp_${Date.now().toString(36)}`;
    const reg = await request.post('/api/v1/auth/register-personal', {
      data: {
        username: uname,
        display_name: 'E2E Companion',
        password: 'E2EPassword123!',
      },
    });
    expect([200, 201]).toContain(reg.status());

    const cookies = await request.storageState();
    await context.addCookies(cookies.cookies);

    // 1. /assistente (HUD em português + alternar para Studio)
    await page.goto('/assistente');
    const skipBtn = page.getByRole('button', { name: 'Fechar boas-vindas' });
    await skipBtn.click({ timeout: 8_000 }).catch(() => {});
    await expect(page.getByRole('button', { name: 'Modo Studio' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Modo Studio' }).click();
    await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 10_000 });

    const fullModeBtn = page.getByRole('button', { name: /Alternar para Modo Completo/i });
    if (await fullModeBtn.isVisible().catch(() => false)) {
      await fullModeBtn.click();
    }

    // 2. /knowledge (Pastas Inteligentes 3 painéis estilo NotebookLM)
    await page.getByRole('button', { name: 'Base de Conhecimento' }).click();
    const nbTab = page.getByText('Pastas Inteligentes').first();
    await expect(nbTab).toBeVisible({ timeout: 10_000 });
    await nbTab.click();
    await expect(page.getByLabel('Nome da nova pasta')).toBeVisible({ timeout: 10_000 });
    await page.getByLabel('Nome da nova pasta').fill('Pasta E2E Biologia');
    await page.getByRole('button', { name: 'Criar Pasta' }).click();
    await expect(page.getByText('Pasta E2E Biologia').first()).toBeVisible({ timeout: 10_000 });

    // 3. /settings (Voz Unificada + Governança & Backup)
    await page.getByRole('button', { name: 'Configurações' }).click();
    const voiceTab = page.getByText(/Voz & Áudio|Voz e Áudio|Voz/i).first();
    await expect(voiceTab).toBeVisible({ timeout: 10_000 });
    await voiceTab.click();
    await expect(page.getByText('Voz Natural Unificada (Assistente + Studio)')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Autonomia, Privacidade & Backup do Cérebro/)).toBeVisible();
  });

  test('fluxo música/voz no /assistente responde comando musical sem erros', async ({ page, request, context }) => {
    const uname = `e2e_music_${Date.now().toString(36)}`;
    const reg = await request.post('/api/v1/auth/register-personal', {
      data: {
        username: uname,
        display_name: 'E2E Music',
        password: 'E2EPassword123!',
      },
    });
    expect([200, 201]).toContain(reg.status());
    const cookies = await request.storageState();
    await context.addCookies(cookies.cookies);

    await page.goto('/assistente');
    const skipBtn = page.getByRole('button', { name: 'Fechar boas-vindas' });
    await skipBtn.click({ timeout: 8_000 }).catch(() => {});

    const input = page.getByPlaceholder(/Digite um comando|Fale ou digite/i).first();
    await expect(input).toBeVisible({ timeout: 15_000 });
    await input.fill('toca lofi beats');
    await input.press('Enter');

    await expect(
      page.locator('.calmon-hud-root').getByText(/lofi|Música|Tocando|player|YouTube|Deezer/i).first()
    ).toBeVisible({ timeout: 15_000 });
  });
});
