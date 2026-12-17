import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Fase 2 — núcleo diário (chat, tarefas, office, overview, workflows, store).
 *
 * Contratos de API cobertos aqui além dos fluxos de tela:
 *  - tarefas: falha de LLM degrada para 200 `llm_unavailable` (nunca 502 cru);
 *  - chat: `GET /chat/search` encontra conversas por conteúdo/título;
 *  - workflows: gerar por prompt, salvar com cron válido, rejeitar cron inválido
 *    e executar;
 *  - loja: remover e reinstalar pacote oficial.
 */

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

const ORIGIN = 'http://127.0.0.1:3099';

const ALL_PACKS = [
  'engineering_architecture',
  'fullstack_dev',
  'security_soc',
  'creative_productivity',
  'voice_mobile_local',
] as const;

type AdminSession = {
  cookies: Awaited<ReturnType<APIRequestContext['storageState']>>['cookies'];
  headers: Record<string, string>;
};

// O login tem rate limit por IP; neste arquivo o mesmo worker reutiliza a sessão.
let cachedAdminSession: AdminSession | null = null;

async function adminLogin(request: APIRequestContext): Promise<AdminSession> {
  if (cachedAdminSession) {
    // Cada teste recebe um APIRequestContext novo (cookie jar vazio): reaplica
    // os cookies da sessão cacheada em vez de só reutilizar o header CSRF.
    const cookieHeader = cachedAdminSession.cookies
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ');
    return {
      ...cachedAdminSession,
      headers: { ...cachedAdminSession.headers, Cookie: cookieHeader },
    };
  }
  const res = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(res.status(), 'login admin').toBe(200);
  const state = await request.storageState();
  const csrf = state.cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  cachedAdminSession = {
    cookies: state.cookies,
    headers: { Origin: ORIGIN, 'x-csrf-token': csrf },
  };
  return cachedAdminSession;
}

async function installAllPacks(request: APIRequestContext, headers: Record<string, string>) {
  for (const packId of ALL_PACKS) {
    const res = await request.post(`/api/v1/packs/${packId}/install`, { headers, data: {} });
    expect([200, 409], `instalar pacote ${packId}`).toContain(res.status());
  }
}

async function dismissOnboarding(page: Page): Promise<void> {
  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (await skip.isVisible().catch(() => false)) break;
    await page.waitForTimeout(150);
  }
  if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
  await page
    .locator('.calmon-hud-onboarding-backdrop')
    .waitFor({ state: 'hidden', timeout: 3000 })
    .catch(() => {});
}

function trackApi(page: Page) {
  const failures: string[] = [];
  page.on('response', (res) => {
    if (!res.url().includes('/api/')) return;
    if (res.status() >= 400) {
      failures.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`);
    }
  });
  return failures;
}

test.describe('Fase 2 — núcleo diário', () => {
  test.describe.configure({ mode: 'serial' });

  test('Tarefas: falha de LLM degrada para 200 llm_unavailable (nunca 502 cru)', async ({
    request,
  }) => {
    const { headers } = await adminLogin(request);

    const res = await request.post('/api/v1/agents/calmon_master/task', {
      headers,
      data: { prompt: 'Resuma em uma frase o estado atual do sistema.', mode: 'ask' },
    });
    const body = await res.json().catch(() => ({}));

    expect(res.status(), 'POST /agents/:role/task não deve devolver 502 cru').toBe(200);
    if (body.degraded === true) {
      expect(body.status).toBe('degraded');
      expect(body.error_code).toBe('llm_unavailable');
      expect(body.retryable).toBe(true);
      expect(typeof body.detail).toBe('string');
      expect(String(body.detail).toLowerCase()).toContain('não');
      // A degradação não pode poluir a lista de tarefas com item falso.
      expect(body.task_id).toBeUndefined();
    } else {
      // Ambiente com LLM online: o contrato de sucesso segue valendo.
      expect(body.task_id).toBeTruthy();
      expect(body.is_completed).toBe(true);
      expect(typeof body.final_summary).toBe('string');
    }
  });

  test('Chat: GET /chat/search encontra a conversa pelo título', async ({ request }) => {
    const { headers } = await adminLogin(request);
    const token = `E2ESearch${Date.now().toString(36)}`;
    const sessionId = `sess_e2e_search_${Date.now()}`;

    const created = await request.patch(`/api/v1/chat/sessions/${sessionId}`, {
      headers,
      data: { title: `Conversa ${token}` },
    });
    expect([200, 201], 'criar sessão para busca').toContain(created.status());

    const found = await request.get(
      `/api/v1/chat/search?query=${encodeURIComponent(token)}`,
      { headers },
    );
    expect(found.status(), 'GET /chat/search').toBe(200);
    const hits = await found.json();
    expect(Array.isArray(hits)).toBe(true);
    expect(
      hits.some((hit: any) => hit.session_id === sessionId),
      'a busca deve devolver a sessão criada',
    ).toBe(true);

    const cleaned = await request.delete(`/api/v1/chat/sessions/${sessionId}`, { headers });
    expect([200, 404], 'limpar sessão de teste').toContain(cleaned.status());
  });

  test('Workflows: gerar, validar cron, salvar e executar', async ({ request }) => {
    test.setTimeout(120_000);
    const { headers } = await adminLogin(request);
    const createdIds: string[] = [];

    const generated = await request.post('/api/v1/workflows/generate', {
      headers,
      data: { prompt: 'Todos os dias às 9h, revisar tarefas e resumir o status do sistema.' },
    });
    expect(generated.status(), 'POST /workflows/generate').toBe(201);
    const draft = await generated.json();
    expect(Array.isArray(draft.nodes)).toBe(true);
    expect(draft.nodes.length).toBeGreaterThan(0);
    createdIds.push(draft.id);

    // Cron inválido com agendamento ligado deve ser recusado.
    const badCron = await request.post('/api/v1/workflows', {
      headers,
      data: {
        title: 'Fluxo cron inválido E2E',
        schedule_cron: 'não-é-cron',
        schedule_enabled: true,
        nodes: draft.nodes,
        connections: draft.connections || [],
      },
    });
    expect(badCron.status(), 'cron inválido deve ser 400').toBe(400);

    const saved = await request.post('/api/v1/workflows', {
      headers,
      data: {
        title: 'Fluxo E2E diário',
        description: 'Fluxo criado pela suíte da Fase 2.',
        schedule_cron: '0 9 * * *',
        schedule_label: 'Todos os dias às 09:00',
        schedule_enabled: true,
        nodes: draft.nodes,
        connections: draft.connections || [],
      },
    });
    expect(saved.status(), 'POST /workflows').toBe(201);
    const workflow = await saved.json();
    createdIds.push(workflow.id);
    expect(workflow.schedule_cron).toBe('0 9 * * *');

    const run = await request.post(`/api/v1/workflows/${workflow.id}/run`, {
      headers,
      data: {},
    });
    expect(run.status(), 'POST /workflows/:id/run').toBe(200);
    const runBody = await run.json();
    expect(Array.isArray(runBody.steps)).toBe(true);
    expect(runBody.steps.length).toBeGreaterThan(0);
    expect(runBody.steps.every((step: any) => step.status === 'success')).toBe(true);

    for (const id of createdIds) {
      await request.delete(`/api/v1/workflows/${id}`, { headers });
    }
  });

  test('Loja: remove e reinstala um pacote oficial', async ({ request }) => {
    const { headers } = await adminLogin(request);
    await installAllPacks(request, headers);

    const removed = await request.delete('/api/v1/packs/engineering_architecture', { headers });
    expect(removed.status(), 'DELETE /packs/:id').toBe(200);
    const removedBody = await removed.json();
    expect(removedBody.installed).toBe(false);
    const afterRemove = (removedBody.packs || []).find(
      (pack: any) => pack.id === 'engineering_architecture',
    );
    expect(afterRemove?.installed, 'pacote deve constar como removido').toBe(false);

    const restored = await request.post(
      '/api/v1/packs/engineering_architecture/install',
      { headers, data: {} },
    );
    expect(restored.status(), 'reinstalar pacote').toBe(200);
    const restoredBody = await restored.json();
    expect(restoredBody.installed).toBe(true);
    const afterInstall = (restoredBody.packs || []).find(
      (pack: any) => pack.id === 'engineering_architecture',
    );
    expect(afterInstall?.installed, 'pacote deve constar como instalado').toBe(true);
  });

  test('UI: busca de conversas consulta /chat/search e exibe o trecho', async ({
    page,
    request,
    context,
  }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    let backendQuery: string | null = null;
    await page.route('**/api/v1/chat/search**', async (route) => {
      backendQuery = new URL(route.request().url()).searchParams.get('query');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            session_id: 'sess_e2e_content',
            title: 'Conversa oculta E2E',
            role: 'assistant',
            snippet: 'trecho com termo inconfundível E2E',
            created_at: new Date().toISOString(),
          },
        ]),
      });
    });

    await page.goto('/chat', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const search = page.getByRole('textbox', { name: 'Buscar conversas' });
    await expect(search).toBeVisible({ timeout: 20_000 });
    await search.fill('inconfundível');

    const results = page.getByTestId('chat-content-search-results');
    await expect(results).toBeVisible({ timeout: 10_000 });
    await expect(results).toContainText('Resultados no conteúdo');
    await expect(results).toContainText('Conversa oculta E2E');
    await expect(results).toContainText('trecho com termo inconfundível E2E');
    expect(backendQuery, 'a UI deve consultar o backend pelo termo digitado').toBe('inconfundível');
  });

  test('UI: tarefa sem LLM mostra aviso de indisponibilidade e preserva o prompt', async ({
    page,
    request,
    context,
  }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.goto('/tasks', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const input = page.getByRole('textbox', { name: 'Descrição da tarefa a delegar' });
    await expect(input).toBeVisible({ timeout: 20_000 });
    const prompt = 'Diagnóstico E2E de tarefa sem modelo local';
    await input.fill(prompt);

    const send = page.getByRole('button', { name: 'Enviar delegação' });
    await expect(send).toBeEnabled({ timeout: 15_000 });
    await send.click();

    const toast = page.locator('.jarvis-toast-stack');
    await expect(toast).toContainText('não pôde executar a tarefa', { timeout: 40_000 });
    await expect(toast).toContainText('Ollama');
    await expect(input, 'o prompt deve ser preservado quando degrada').toHaveValue(prompt);
  });

  test('UI: chat envia mensagem e sinaliza modelo local indisponível sem perder o texto', async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(90_000);
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.goto('/chat', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const composer = page.getByRole('textbox', { name: /^Mensagem para / });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    const prompt = 'Teste E2E de chat sem modelo local';
    await composer.fill(prompt);
    await page.getByRole('button', { name: 'Enviar mensagem' }).click();

    await expect(page.getByText(prompt, { exact: false }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Provedor de IA indisponível', { exact: false }).first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText(prompt, { exact: false }).first()).toBeVisible();
  });

  test('UI: tarefas alterna entre Kanban e Tabela', async ({ page, request, context }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.route('**/api/v1/tasks', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'task_e2e_view',
            task_id: 'task_e2e_view',
            prompt: 'Tarefa E2E para alternar visualizações',
            intent: 'planejamento',
            project_id: 'projeto_e2e',
            session_id: 'sess_e2e_tasks',
            created_at: new Date().toISOString(),
            is_completed: false,
            status: 'pending',
            agent_role: 'calmon_master',
          },
        ]),
      });
    });

    await page.goto('/tasks', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const tableTab = page.getByRole('tab', { name: 'Tabela' });
    await expect(tableTab).toBeVisible({ timeout: 20_000 });
    await tableTab.click();
    await expect(tableTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('table.ds-table')).toBeVisible();
    await expect(page.getByText('Tarefa E2E para alternar visualizações')).toBeVisible();

    const kanbanTab = page.getByRole('tab', { name: 'Quadro' });
    await kanbanTab.click();
    await expect(kanbanTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('table.ds-table')).toHaveCount(0);
  });

  test('UI: overview atualiza métricas e mantém os atalhos rápidos', async ({
    page,
    request,
    context,
  }) => {
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.goto('/overview', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    await expect(page.getByRole('navigation', { name: 'Atalhos rápidos do workspace' })).toBeVisible({
      timeout: 20_000,
    });
    const telemetrySection = page.getByRole('region', {
      name: 'Uso de Modelos & Consumo de Tokens',
    });
    await expect(telemetrySection).toBeVisible({
      timeout: 20_000,
    });
    // A seção é carregada sob demanda quando entra no viewport.
    await telemetrySection.scrollIntoViewIfNeeded();

    const telemetry = page.waitForRequest(
      (req) => req.url().includes('/api/v1/system/inference-telemetry') && req.method() === 'GET',
      { timeout: 20_000 },
    );
    const refresh = page.getByRole('button', { name: /Atualiz/ });
    await expect(refresh).toBeEnabled({ timeout: 20_000 });
    await refresh.click();
    await telemetry;

    await page
      .getByRole('button', { name: /Tarefas\s+Delegar e acompanhar/ })
      .click();
    await expect(page).toHaveURL(/\/tasks/, { timeout: 15_000 });
    await expect(
      page.getByRole('textbox', { name: 'Descrição da tarefa a delegar' }),
    ).toBeVisible({ timeout: 20_000 });
  });

  test('UI: loja remove e reinstala um pacote pelo cartão', async ({
    page,
    request,
    context,
  }) => {
    const { headers, cookies } = await adminLogin(request);
    await installAllPacks(request, headers);
    await context.addCookies(cookies);

    await page.goto('/store', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    await expect(page.getByText('5/5 instalados').first()).toBeVisible({ timeout: 20_000 });

    const search = page.getByRole('searchbox', { name: 'Buscar pacotes modulares' });
    await expect(search).toBeVisible({ timeout: 20_000 });
    await search.fill('Engenharia');

    const card = page.locator('[data-pack-id="engineering_architecture"]');
    const inlineStatus = page.locator('.ds-alert--success');
    const remove = card.getByRole('button', { name: 'Remover', exact: true });
    await expect(remove).toBeVisible({ timeout: 15_000 });
    page.once('dialog', (dialog) => void dialog.accept());
    await remove.click();
    await expect(inlineStatus).toContainText('removido da barra lateral', { timeout: 20_000 });

    const reinstall = card.getByRole('button', {
      name: 'Instalar Engenharia & Arquitetura',
      exact: true,
    });
    await expect(reinstall).toBeVisible({ timeout: 15_000 });
    page.once('dialog', (dialog) => void dialog.accept());
    await reinstall.click();
    await expect(inlineStatus).toContainText('módulos liberados na barra lateral', {
      timeout: 20_000,
    });
    await expect(
      page
        .locator('[data-pack-id="engineering_architecture"]')
        .getByRole('button', { name: 'Remover', exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test('UI: workflows gera, valida cron, salva e executa', async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(120_000);
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.goto('/workflows', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const prompt = page.getByTestId('flow-architect-prompt');
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    await prompt.fill(
      'Todos os dias às 9h, revisar as tarefas pendentes e resumir o status do sistema.',
    );
    await page.getByTestId('generate-workflow-btn').click();
    await expect(page.getByTestId('workflow-node').first()).toBeVisible({ timeout: 20_000 });

    const toast = page.locator('.jarvis-toast-stack');
    await expect(toast).toContainText('Flow Architect montou', { timeout: 20_000 });

    const cron = page.getByRole('textbox', { name: 'Expressão Cron do fluxo' });
    await cron.fill('0 9 * * *');

    const save = page.getByRole('button', { name: 'Salvar', exact: true });
    await save.click();
    await expect(toast).toContainText('salvo com agendamento', { timeout: 20_000 });

    await cron.fill('nao-e-cron');
    await save.click();
    await expect(toast).toContainText('Expressão Cron inválida', { timeout: 10_000 });

    await cron.fill('0 9 * * *');
    await page.getByTestId('run-workflow-now-btn').click();
    const runLog = page.getByTestId('workflow-run-log');
    await expect(runLog).toBeVisible({ timeout: 20_000 });
    await expect(runLog).toContainText('Sucesso', { timeout: 60_000 });
  });

  test('UI: office conclui a Mesa Redonda e exibe o veredito', async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(120_000);
    const { cookies } = await adminLogin(request);
    await context.addCookies(cookies);

    await page.goto('/office', { waitUntil: 'domcontentloaded' });
    await dismissOnboarding(page);

    const topic = page.getByTestId('roundtable-topic-input');
    await expect(topic).toBeVisible({ timeout: 20_000 });

    const canvas = page.getByTestId('isometric-office-canvas');
    const convene = page.getByRole('button', { name: 'Chamar para Mesa Redonda' });
    await expect(convene).toBeVisible();
    await convene.click();
    await expect(page.getByRole('button', { name: 'Dispersar Mesa Redonda' })).toBeVisible();
    await expect(canvas).toHaveAttribute('data-roundtable-active', 'true');
    await page.getByRole('button', { name: 'Dispersar Mesa Redonda' }).click();
    await expect(page.getByRole('button', { name: 'Chamar para Mesa Redonda' })).toBeVisible();

    await topic.fill('Arquitetura segura para o app de IA híbrida da Fase 2');

    await page.getByTestId('start-roundtable-btn').click();
    await expect(page.getByTestId('roundtable-result-panel')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('roundtable-verdict')).not.toBeEmpty();
    await expect(page.locator('.jarvis-toast-stack')).toContainText(
      'Mesa Redonda concluída',
      { timeout: 20_000 },
    );
  });
});
