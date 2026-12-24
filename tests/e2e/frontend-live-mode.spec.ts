import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Modo Live do frontend novo (`frontend-server`, Vite em 127.0.0.1:5174)
 * contra o backend real (Axum frontdoor em 127.0.0.1:3000 com WS nativo e
 * runtime de IA configurado).
 *
 * O microfone e a câmera são os dispositivos falsos do Chromium. Sem o dev
 * server do frontend, o teste é pulado em vez de falhar.
 */

test.use({
  permissions: ['microphone', 'camera'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

interface LiveSessionRow {
  id: string;
  status: string;
  transport: string;
  mode: string;
}

async function listLiveSessions(page: Page): Promise<LiveSessionRow[]> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/control-plane/live/sessions');
    const data = (await res.json()) as { sessions?: LiveSessionRow[] };
    return data.sessions ?? [];
  });
}

async function readSession(page: Page, id: string): Promise<LiveSessionRow | null> {
  return page.evaluate(async (sessionId) => {
    const res = await fetch(`/api/v1/control-plane/live/session/${encodeURIComponent(sessionId)}`);
    const data = (await res.json()) as { session?: LiveSessionRow };
    return data.session ?? null;
  }, id);
}

/** Encerra uma sessão órfã via API (usado no finally para não deixar sessão ativa). */
async function closeLiveSession(page: Page, id: string): Promise<void> {
  await page
    .evaluate(async (sessionId) => {
      const csrf =
        document.cookie
          .split('; ')
          .find((part) => part.startsWith('calmon_csrf='))
          ?.split('=')[1] ?? '';
      await fetch(`/api/v1/control-plane/live/session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': decodeURIComponent(csrf) },
      }).catch(() => undefined);
    }, id)
    .catch(() => undefined);
}

/**
 * Abre o Modo Live e devolve a sessão criada por ESTE teste (diferença em
 * relação às sessões já existentes no backend), evitando confundir com
 * sessões antigas que ainda estejam abertas.
 */
async function enterLiveMode(page: Page): Promise<LiveSessionRow> {
  const sidebar = page.locator('aside').first();
  const before = new Set((await listLiveSessions(page)).map((session) => session.id));
  await sidebar.getByRole('button', { name: /Modo Live/ }).first().click();
  await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 30_000 });

  let created: LiveSessionRow | undefined;
  await expect
    .poll(
      async () => {
        const sessions = await listLiveSessions(page);
        created = sessions.find(
          (session) =>
            !before.has(session.id) &&
            session.status !== 'closed' &&
            session.transport === 'websocket'
        );
        return Boolean(created);
      },
      { timeout: 15_000 }
    )
    .toBe(true);
  return created!;
}

test('Modo Live conecta ao backend, liga a escuta e opera o mute', async ({ page }) => {
  test.setTimeout(120_000);

  const ready = await openFrontendApp(page);
  if (!ready) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const sidebar = page.locator('aside').first();
  const active = await enterLiveMode(page);

  try {
    // A sessão existe no control plane enquanto a página está aberta.
    expect(active, 'sessão Live ativa no control plane').toBeTruthy();

    // Mute ida e volta pelo WebSocket.
    await page.getByRole('button', { name: 'Mutar' }).click();
    await expect(page.getByText('Microfone silenciado')).toBeVisible({ timeout: 15_000 });
    expect((await readSession(page, active.id))?.status, 'status muted no backend').toBe('muted');
    await page.getByRole('button', { name: 'Mutar' }).click();
    await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 15_000 });
    expect((await readSession(page, active.id))?.status, 'status active no backend').toBe('active');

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
    await expect
      .poll(async () => (await readSession(page, active.id))?.status, { timeout: 15_000 })
      .toBe('closed');
  } finally {
    await closeLiveSession(page, active.id);
  }
});

test('Modo Live: widgets, modos, IA no turno de texto, logs, voz, câmera e barge-in', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const ready = await openFrontendApp(page);
  if (!ready) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const sidebar = page.locator('aside').first();
  const resourcesPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/v1/system/resources' &&
      res.request().method() === 'GET'
  );
  const active = await enterLiveMode(page);
  expect((await resourcesPromise).status(), 'GET /system/resources').toBe(200);
  const sessionId = active.id;

  try {
    // Widgets de sistema e clima reais.
    for (const label of ['CPU', 'Memória RAM', 'Disco']) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByText('Serpins, Portugal')).toBeVisible();
    await expect(page.getByText(/(Clima indisponível|\d+°C)/).first()).toBeVisible({
      timeout: 15_000,
    });

    expect(
      await page.locator(`[title="${sessionId}"]`).count(),
      'id da sessão na tela'
    ).toBeGreaterThan(0);

    // Mute → muted no backend → unmute → active.
    await page.getByRole('button', { name: 'Mutar' }).click();
    await expect(page.getByText('Microfone silenciado')).toBeVisible({ timeout: 15_000 });
    expect((await readSession(page, sessionId))?.status).toBe('muted');
    await page.getByRole('button', { name: 'Mutar' }).click();
    await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 15_000 });
    expect((await readSession(page, sessionId))?.status).toBe('active');

    // Ciclo completo de modos: Mãos Livres → Discrição → Foco → Mãos Livres.
    await page.getByRole('button', { name: /Modo Live • Mãos Livres/ }).click();
    await expect(page.getByRole('button', { name: /Modo Live • Discrição/ })).toBeVisible();
    expect((await readSession(page, sessionId))?.mode).toBe('discreet');
    await page.getByRole('button', { name: /Modo Live • Discrição/ }).click();
    await expect(page.getByRole('button', { name: /Modo Live • Foco/ })).toBeVisible();
    expect((await readSession(page, sessionId))?.mode).toBe('focus');
    await page.getByRole('button', { name: /Modo Live • Foco/ }).click();
    await expect(page.getByRole('button', { name: /Modo Live • Mãos Livres/ })).toBeVisible();
    expect((await readSession(page, sessionId))?.mode).toBe('live');

    // Turno de texto pela IA do backend Rust (Axum + NVIDIA).
    const composer = page.getByLabel('Escreva um comando para o assistente');
    await composer.fill('Qual é a capital do Brasil? Responda em uma frase curta.');
    await composer.press('Enter');
    await expect(page.getByText('Conversa', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('Qual é a capital do Brasil? Responda em uma frase curta.').first()
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Brasília/).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 60_000 });

    // Painel de logs mostra os eventos reais da sessão.
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(page.getByText(/Resposta recebida/).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Transcrição:/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar logs', exact: true }).click();

    // Painel de voz: microfone listado e toggles persistidos em localStorage.
    await page.getByRole('button', { name: 'Voz', exact: true }).click();
    await expect(page.getByLabel('Microfone')).toBeVisible();
    const speakSwitch = page.getByRole('switch', { name: /Ler respostas/ });
    await expect(speakSwitch).toHaveAttribute('aria-checked', 'true');
    await speakSwitch.click();
    await expect(speakSwitch).toHaveAttribute('aria-checked', 'false');
    const storedPrefs = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('calmon_new_ui_assistant_live') || '{}')
    );
    expect(storedPrefs.speakReplies, 'preferência salva').toBe(false);
    await speakSwitch.click();
    await expect(speakSwitch).toHaveAttribute('aria-checked', 'true');

    const bargeSwitch = page.getByRole('switch', { name: /Barge-in/ });
    await bargeSwitch.click();
    await expect(bargeSwitch).toHaveAttribute('aria-checked', 'false');
    await bargeSwitch.click();
    await expect(bargeSwitch).toHaveAttribute('aria-checked', 'true');

    // Captura da câmera (dispositivo falso) → POST /voice/converse com a imagem.
    const converseResponse = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/v1/voice/converse' &&
        res.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Vídeo', exact: true }).click();
    const converse = await converseResponse;
    expect(converse.status(), 'POST /voice/converse (imagem)').toBe(200);
    await expect(
      page.getByText(/📷 Descreva o que você vê nesta foto da câmera\./).first()
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/Foto da câmera recebida/).first()).toBeVisible({
      timeout: 30_000,
    });

    // Barge-in: interrompe a resposta em voz (se o estado "Respondendo…" aparecer).
    const interrupt = page.getByRole('button', { name: 'Interromper', exact: true });
    if (await interrupt.isVisible().catch(() => false)) {
      await interrupt.click();
      await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 30_000 });
    } else {
      await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 60_000 });
    }

    // Escape encerra o Modo Live e volta ao AI Studio; a sessão fecha no backend.
    await page.keyboard.press('Escape');
    await expect(sidebar).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => (await readSession(page, sessionId))?.status, { timeout: 15_000 })
      .toBe('closed');

    expect(pageErrors, 'exceções JS no Modo Live').toEqual([]);
  } finally {
    await closeLiveSession(page, sessionId);
  }
});

test('Modo Live: intenções pessoais, pesquisa web e navegação para o estúdio', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const ready = await openFrontendApp(page);
  if (!ready) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const active = await enterLiveMode(page);

  try {
    const composer = page.getByLabel('Escreva um comando para o assistente');

    // Intenção pessoal local: resumo de gastos (check_budget).
    await composer.fill('meus gastos');
    await composer.press('Enter');
    await expect(page.getByText(/Este mês: R\$/).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Orçamento — este mês').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 90_000 });

    // Pesquisa web (web_search → Wikipedia) pela ponte de intenções.
    await composer.fill('pesquise na internet sobre Rust Axum');
    await composer.press('Enter');
    await expect(page.getByText(/Rust é uma linguagem de programação/).first()).toBeVisible({
      timeout: 90_000,
    });
    await expect(page.getByText('Ouvindo em tempo real')).toBeVisible({ timeout: 90_000 });

    // Navegação falada: o comando abre o Estúdio de Mídias no frontend.
    await composer.fill('abrir o Estúdio de Mídias');
    await composer.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Estúdio de Mídias', exact: true })
    ).toBeVisible({ timeout: 120_000 });

    expect(pageErrors, 'erros JS nas intenções do Modo Live').toEqual([]);
  } finally {
    await closeLiveSession(page, active.id);
  }
});

test('Modo Live: "Mais ajustes" abre Configurações e encerra a sessão ao desmontar', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const ready = await openFrontendApp(page);
  if (!ready) {
    test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
    return;
  }
  const active = await enterLiveMode(page);

  try {
    // Envia um texto curto só para abrir o painel de conversa (Voz/Logs).
    const composer = page.getByLabel('Escreva um comando para o assistente');
    await composer.fill('oi');
    await composer.press('Enter');
    await expect(page.getByText('Conversa', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: 'Voz', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mais ajustes' })).toBeVisible();
    await page.getByRole('button', { name: 'Mais ajustes' }).click();

    await expect(
      page.getByRole('navigation', { name: 'Seções de configurações' })
    ).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => (await readSession(page, active.id))?.status, { timeout: 15_000 })
      .toBe('closed');
  } finally {
    await closeLiveSession(page, active.id);
  }
});
