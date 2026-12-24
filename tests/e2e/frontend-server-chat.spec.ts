import { expect, test } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * AI Studio (chat) do frontend novo contra o backend real:
 * sugestões, envio de mensagem com resposta do assistente e anexo de imagem.
 */

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('AI Studio: sugestão, envio de mensagem com resposta e anexo de imagem', async ({ page }) => {
  test.setTimeout(240_000);
  if (!(await openFrontendApp(page))) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const composer = page.getByPlaceholder(
    'Pergunte ao Calmon IA, digite @ para chamar um especialista...'
  );
  await expect(composer).toBeVisible({ timeout: 15_000 });

  // Um card de sugestão preenche o composer.
  await page.getByRole('button', { name: /Praticar inglês com a Clara/ }).first().click();
  await expect.poll(async () => (await composer.inputValue()).length).toBeGreaterThan(0);
  await composer.fill('');

  // Anexo de imagem: chip com miniatura no composer e remoção.
  await page.locator('input[type="file"]').setInputFiles({
    name: 'foto-e2e.png',
    mimeType: 'image/png',
    buffer: TINY_PNG,
  });
  await expect(page.getByText('foto-e2e.png')).toBeVisible();
  await expect(page.getByRole('img', { name: 'foto-e2e.png' })).toBeVisible();
  await page.getByRole('button', { name: 'Remover foto-e2e.png' }).click();
  await expect(page.getByText('foto-e2e.png')).toHaveCount(0);

  // Envio real: resposta SSE do backend + bolha do assistente preenchida.
  await composer.fill('Responda apenas: ok');
  const streamResponse = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/v1/chat/stream' && res.request().method() === 'POST'
  );
  await page.getByTitle('Enviar').click();
  const response = await streamResponse;
  expect(response.status(), 'POST /chat/stream').toBe(200);
  const streamBody = await response.text();
  expect(streamBody, 'stream sem evento error').not.toContain('"type":"error"');
  expect(streamBody, 'stream com evento done').toContain('"type":"done"');

  await expect(page.getByText('Responda apenas: ok').first()).toBeVisible({
    timeout: 15_000,
  });
  const bubbles = page.locator('main div.group.flex.flex-col');
  await expect(bubbles).toHaveCount(2, { timeout: 15_000 });
  await expect
    .poll(async () => (await bubbles.nth(1).innerText()).trim().length, { timeout: 60_000 })
    .toBeGreaterThan(0);

  expect(pageErrors, 'erros JS no AI Studio').toEqual([]);
});
