import { expect, test } from '@playwright/test';

/**
 * Modo Live do frontend novo (`frontend-server`, Vite em 127.0.0.1:5174).
 *
 * Cobre o caminho real: autenticação local, abertura do Modo Live, sessão no
 * control plane do backend via WebSocket, mute ida/volta e encerramento, sem
 * exceções JS. O microfone é o dispositivo falso do Chromium.
 *
 * Requer o dev server do frontend-server rodando (npm run dev nele) e o
 * backend acessível pelo proxy. Sem o frontend, o teste é pulado.
 */
const FRONTEND_URL = process.env.FRONTEND_SERVER_URL || 'http://127.0.0.1:5174';

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

test('Modo Live conecta ao backend, liga a escuta e opera o mute', async ({ page }) => {
  test.setTimeout(120_000);

  const reachable = await page
    .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!reachable) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  // Sessão local-first em 1 clique quando a tela de login aparece.
  await page
    .getByRole('button', { name: 'Entrar localmente' })
    .click({ timeout: 10_000 })
    .catch(() => undefined);

  const sidebar = page.locator('aside').first();
  await expect(sidebar).toBeVisible({ timeout: 15_000 });

  await sidebar.getByRole('button', { name: /Modo Live/ }).first().click();

  // A escuta só aparece depois do live.start no backend.
  await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 30_000 });

  // A sessão existe no control plane enquanto a página está aberta.
  const listed = await page.request.get(`${FRONTEND_URL}/api/v1/control-plane/live/sessions`);
  const data = (await listed.json()) as { sessions: Array<{ status: string; transport: string }> };
  expect(
    data.sessions.some((session) => session.status !== 'closed' && session.transport === 'websocket')
  ).toBe(true);

  // Mute ida e volta pelo WebSocket.
  await page.getByRole('button', { name: 'Mutar' }).click();
  await expect(page.getByText('Microfone silenciado')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Mutar' }).click();
  await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 15_000 });

  // Chip de modo alterna de verdade (Live → Discrição).
  await page.getByRole('button', { name: /Modo Live • Mãos Livres/ }).click();
  await expect(page.getByRole('button', { name: /Modo Live • Discrição/ })).toBeVisible({
    timeout: 15_000,
  });

  // Comando por texto aparece no painel de conversa.
  const composer = page.getByLabel('Escreva um comando para o assistente');
  await composer.fill('teste do modo live');
  await composer.press('Enter');
  await expect(page.getByText('teste do modo live').first()).toBeVisible({ timeout: 15_000 });

  expect(pageErrors, 'exceções JS no Modo Live').toEqual([]);

  await page.getByRole('button', { name: 'Encerrar' }).click();
  await expect(sidebar).toBeVisible({ timeout: 10_000 });
});
