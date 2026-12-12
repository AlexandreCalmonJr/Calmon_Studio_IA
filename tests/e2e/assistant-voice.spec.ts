import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Voz do Modo Assistente no navegador.
 *
 * Usa o microfone falso do Chromium com um WAV alto e contínuo, para que o
 * detector de fala (RMS) veja “usuário falando”. O TTS é interceptado: nenhum
 * provedor externo é chamado e o áudio tem duração conhecida.
 */

function makeWav(seconds: number, freq: number, amplitude: number, sampleRate = 16_000): Buffer {
  const samples = Math.floor(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude * 32767);
    data.writeInt16LE(value, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// Fala simulada: tom alto e contínuo (RMS bem acima do limiar de barge-in).
const fakeMicPath = path.join(os.tmpdir(), `calmon-e2e-mic-${Date.now()}.wav`);
fs.writeFileSync(fakeMicPath, makeWav(8, 620, 0.9));

// Resposta falada: tom baixo de 4 s, para manter o estado “Falando”.
const ttsBase64 = makeWav(4, 300, 0.2).toString('base64');

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${fakeMicPath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

async function openHud(page: import('@playwright/test').Page) {
  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  await skip.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await skip.isVisible().catch(() => false)) await skip.click();
  const expand = page.getByRole('button', { name: /^Mais$/i });
  if (await expand.isVisible().catch(() => false)) await expand.click();
}

test('voz: indicador “Voz: Live” aparece quando o Live inicia', async ({ page, request, context }) => {
  test.setTimeout(90_000);
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status()).toBe(200);
  await context.addCookies((await request.storageState()).cookies);

  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });
  await openHud(page);

  await expect(page.getByText('Voz: Navegador')).toBeVisible();

  await page.getByRole('button', { name: 'Ativar microfone' }).click();
  await expect(page.getByText('Voz: Live')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Desativar microfone' })).toBeVisible();

  await page.getByRole('button', { name: 'Desativar microfone' }).click();
  expect(errors, 'exceções JS na captura Live').toEqual([]);
});

test('voz: fallback Web Speech com Live desligado pela flag', async ({ page, request, context }) => {
  test.setTimeout(90_000);
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status()).toBe(200);
  await context.addCookies((await request.storageState()).cookies);

  await page.addInitScript(() => {
    localStorage.setItem('calmon_live_voice_enabled', 'off');
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });
  await openHud(page);

  await page.getByRole('button', { name: 'Ativar microfone' }).click();
  // Sem Live: o transporte continua no navegador e o microfone fica ativo.
  await expect(page.getByText('Voz: Navegador')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Desativar microfone' })).toBeVisible();

  await page.getByRole('button', { name: 'Desativar microfone' }).click();
  expect(errors, 'exceções JS no fallback').toEqual([]);
});

test('voz: microfone negado mostra aviso e mantém o fallback', async ({ page, request, context }) => {
  test.setTimeout(90_000);
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status()).toBe(200);
  await context.addCookies((await request.storageState()).cookies);

  // Nega o microfone de forma determinística, sem depender do prompt do Chromium.
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.getUserMedia = (() =>
      Promise.reject(
        new DOMException('Permission denied', 'NotAllowedError')
      )) as typeof navigator.mediaDevices.getUserMedia;
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });
  await openHud(page);

  await page.getByRole('button', { name: 'Ativar microfone' }).click();
  await expect(page.getByText(/não foi possível acessar o microfone/i)).toBeVisible({
    timeout: 20_000,
  });
  // O HUD não finge captura ativa e continua utilizável.
  await expect(page.getByRole('button', { name: 'Ativar microfone' })).toBeVisible();
  await expect(page.getByText('Voz: Live')).toHaveCount(0);
  expect(errors, 'exceções JS com microfone negado').toEqual([]);
});

test('voz: barge-in interrompe a fala e volta a ouvir', async ({ page, request, context }) => {
  test.setTimeout(120_000);
  const login = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(login.status()).toBe(200);
  await context.addCookies((await request.storageState()).cookies);

  // TTS determinístico: 4 s de áudio, sem provedor externo.
  await page.route('**/api/v1/voice/tts', (route) =>
    route.fulfill({ json: { audioBase64: ttsBase64, mimeType: 'audio/wav' } })
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });
  await openHud(page);

  const composer = page.getByPlaceholder(/Converse com .* comando/i);
  await composer.fill('oi');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  // Enquanto o TTS toca, o microfone falso “fala” e o monitor deve disparar.
  await expect(page.getByText(/interrompi a resposta/i)).toBeVisible({ timeout: 40_000 });
  // Depois de calar o áudio, o HUD volta a ouvir (microfone reaberto).
  await expect(page.getByRole('button', { name: 'Desativar microfone' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('Voz: Live')).toBeVisible();
});
