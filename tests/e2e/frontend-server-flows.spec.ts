import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, openFrontendApp } from './frontendServerAuth';

/**
 * Fluxos e Agendador do frontend novo contra o backend real.
 *
 * Requer o `frontend-server` (Vite) em 127.0.0.1:5174 e o backend em
 * 127.0.0.1:3000 (o proxy `/api` do Vite aponta para ele). Sem o dev server do
 * frontend, o teste é pulado em vez de falhar.
 */

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath =
      typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

/** Chamada de escrita via API na mesma sessão do browser (CSRF incluso). */
async function apiWrite(page: Page, path: string, method: 'DELETE' | 'POST' = 'DELETE') {
  await page
    .evaluate(
      async ({ target, verb }) => {
        const csrf =
          document.cookie
            .split('; ')
            .find((part) => part.startsWith('calmon_csrf='))
            ?.split('=')[1] ?? '';
        await fetch(target, {
          method: verb,
          credentials: 'include',
          headers: { 'x-csrf-token': decodeURIComponent(csrf) },
        });
      },
      { target: path, verb: method }
    )
    .catch(() => undefined);
}

/** Remove via API (mesma sessão do browser) um fluxo que o teste deixou para trás. */
async function cleanupWorkflow(page: Page, id: string) {
  await apiWrite(page, `/api/v1/workflows/${encodeURIComponent(id)}`);
}

async function deleteSelectedFlowViaUi(page: Page, id: string) {
  const deleteResponse = waitForApi(page, 'DELETE', `/api/v1/workflows/${id}`);
  await page.getByRole('button', { name: 'Excluir fluxo' }).click();
  await page.getByRole('button', { name: 'Excluir', exact: true }).click();
  expect((await deleteResponse).status(), 'DELETE /workflows/:id').toBe(200);
}

test.describe('Frontend novo → backend: Fluxos e Agendador', () => {
  test('Fluxos: hub, edição, agendamento espelhado, execução e exclusão', async ({ page }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    const drawer = page.locator('aside').filter({ has: page.getByPlaceholder('Buscar fluxos...') });
    const createdIds: string[] = [];

    try {
      const hubResponse = waitForApi(page, 'GET', '/api/v1/workflows');
      await sidebar.getByRole('button', { name: 'Fluxos', exact: true }).click();
      expect((await hubResponse).status(), 'GET /workflows').toBe(200);

      // Cria um fluxo vazio pelo botão lateral.
      const createResponse = waitForApi(page, 'POST', '/api/v1/workflows');
      await page.getByRole('button', { name: 'Novo Fluxo', exact: true }).first().click();
      const createdResponse = await createResponse;
      expect(createdResponse.status(), 'POST /workflows').toBe(201);
      const created = (await createdResponse.json()) as { id: string; title: string };
      createdIds.push(created.id);

      // Metadados: renomeia, liga o agendamento e salva (PUT).
      const flowTitle = `E2E Fluxo ${Date.now()}`;
      await page.getByLabel('Título do fluxo').fill(flowTitle);
      await page.getByRole('switch', { name: 'Agendamento ativo do fluxo' }).click();
      await expect(
        page.getByRole('switch', { name: 'Agendamento ativo do fluxo' })
      ).toHaveAttribute('aria-checked', 'true');
      await page.getByLabel('Frequência do agendamento').selectOption('custom');
      await page.getByLabel('Expressão cron do fluxo').fill('0 9 * * *');
      await page.getByLabel('Nome do horário do agendamento').fill('Diariamente às 09:00');

      const saveResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveResponse).status(), 'PUT /workflows/:id').toBe(200);

      // Ponte Fluxo ↔ Agendador: o agendamento do fluxo vira rotina real.
      const bridgedJob = await page.evaluate(async (workflowId) => {
        const hub = (await (await fetch('/api/v1/brain/scheduler/jobs')).json()) as {
          jobs: Array<{ id: string; target_type: string; target_ref: string; cron_expr: string }>;
        };
        return hub.jobs.find(
          (job) => job.target_type === 'workflow' && job.target_ref === workflowId
        );
      }, created.id);
      expect(bridgedJob, 'rotina criada para o fluxo agendado').toBeTruthy();
      expect(bridgedJob?.cron_expr).toBe('0 9 * * *');

      // Executa o fluxo (0 nós) e confere o resumo da execução.
      const runResponse = waitForApi(page, 'POST', `/api/v1/workflows/${created.id}/run`);
      await page.getByRole('button', { name: /Executar agora/ }).click();
      const executed = await runResponse;
      expect(executed.status(), 'POST /workflows/:id/run').toBe(200);
      const run = (await executed.json()) as { summary: string };
      await expect(page.getByText(run.summary, { exact: false }).first()).toBeVisible({
        timeout: 15_000,
      });

      // Adiciona um nó pelo canvas vazio e edita o passo.
      await page.getByRole('button', { name: 'Adicionar passo', exact: true }).first().click();
      await page.getByLabel('Título do passo').fill('Passo E2E');
      const saveNodeResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveNodeResponse).status(), 'PUT nó editado').toBe(200);

      // Segundo nó pelo controle do canvas e reconexão pelo editor do primeiro.
      await page.getByRole('button', { name: 'Adicionar passo ao fluxo' }).click();
      await page.getByRole('button', { name: /Passo E2E/ }).first().click();
      await page.getByRole('button', { name: /Remover conexão para/ }).click();
      await page.getByLabel('Conectar a um nó').selectOption({ label: 'Novo passo' });
      const saveConnResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveConnResponse).status(), 'PUT conexões editadas').toBe(200);
      const savedGraph = await page.evaluate(async (workflowId) => {
        const hub = (await (await fetch('/api/v1/workflows')).json()) as {
          workflows: Array<{
            id: string;
            nodes: Array<{ id: string }>;
            connections: Array<{ fromNodeId: string; toNodeId: string }>;
          }>;
        };
        return hub.workflows.find((workflow) => workflow.id === workflowId);
      }, created.id);
      expect(savedGraph?.nodes.length, 'dois nós persistidos').toBe(2);
      expect(savedGraph?.connections.length, 'uma conexão persistida').toBe(1);
      expect(savedGraph?.connections[0].fromNodeId).toBe(savedGraph?.nodes[0].id);
      expect(savedGraph?.connections[0].toNodeId).toBe(savedGraph?.nodes[1].id);

      // Condição: quando falsa, interrompe o fluxo no nó.
      await page.getByRole('button', { name: /Novo passo/ }).first().click();
      await page.getByLabel('Tipo de etapa').selectOption('condition');
      await page.getByLabel('Operador da condição').selectOption('contains');
      await page.getByLabel('Valor da condição').fill('texto que não existe no resultado');
      const saveConditionResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveConditionResponse).status(), 'PUT condição').toBe(200);
      const conditionRunResponse = waitForApi(
        page,
        'POST',
        `/api/v1/workflows/${created.id}/run`
      );
      await page.getByRole('button', { name: /Executar agora/ }).click();
      const conditionRun = await conditionRunResponse;
      expect(conditionRun.status(), 'run com condição falsa').toBe(200);
      const conditionRunBody = (await conditionRun.json()) as { summary: string };
      expect(conditionRunBody.summary).toContain('interrompido pela condição');
      await expect(page.getByText(/interrompido pela condição/).first()).toBeVisible();

      // Desliga o agendamento: a rotina espelhada sai do Agendador.
      await page.getByRole('button', { name: 'Detalhes do fluxo' }).click();
      await page.getByRole('switch', { name: 'Agendamento ativo do fluxo' }).click();
      const saveOffResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveOffResponse).status(), 'PUT agendamento desligado').toBe(200);
      const remainingJob = await page.evaluate(async (workflowId) => {
        const hub = (await (await fetch('/api/v1/brain/scheduler/jobs')).json()) as {
          jobs: Array<{ target_ref: string }>;
        };
        return hub.jobs.find((job) => job.target_ref === workflowId);
      }, created.id);
      expect(remainingJob, 'rotina removida ao desligar o agendamento').toBeFalsy();

      // Reconciliação: excluir a rotina no Agendador desliga o agendamento do fluxo.
      await page.getByRole('switch', { name: 'Agendamento ativo do fluxo' }).click();
      const saveOnResponse = waitForApi(page, 'PUT', `/api/v1/workflows/${created.id}`);
      await page.getByRole('button', { name: /Salvar Fluxo/ }).click();
      expect((await saveOnResponse).status(), 'PUT agendamento religado').toBe(200);
      const jobId = await page.evaluate(async (workflowId) => {
        const hub = (await (await fetch('/api/v1/brain/scheduler/jobs')).json()) as {
          jobs: Array<{ id: string; target_ref: string }>;
        };
        return hub.jobs.find((job) => job.target_ref === workflowId)?.id;
      }, created.id);
      expect(jobId, 'rotina recriada ao religar').toBeTruthy();
      await apiWrite(page, `/api/v1/brain/scheduler/jobs/${jobId}`);
      const reconciled = await page.evaluate(async (workflowId) => {
        const hub = (await (await fetch('/api/v1/workflows')).json()) as {
          workflows: Array<{ id: string; schedule_enabled?: boolean }>;
        };
        return hub.workflows.find((workflow) => workflow.id === workflowId)?.schedule_enabled;
      }, created.id);
      expect(reconciled, 'fluxo desligado ao excluir a rotina no Agendador').toBe(false);

      await deleteSelectedFlowViaUi(page, created.id);

      // Modelos: gera um fluxo pelo Flow Architect a partir do primeiro template.
      await page.getByRole('button', { name: 'Modelos', exact: true }).click();
      const generateResponse = waitForApi(page, 'POST', '/api/v1/workflows/generate');
      await drawer.getByRole('button', { name: /•/ }).first().click();
      const generatedResponse = await generateResponse;
      expect(generatedResponse.status(), 'POST /workflows/generate').toBe(201);
      const generated = (await generatedResponse.json()) as { id: string; nodes: unknown[] };
      createdIds.push(generated.id);
      expect(generated.nodes.length, 'template gera nós').toBeGreaterThan(0);
      await deleteSelectedFlowViaUi(page, generated.id);

      // Flow Architect por texto livre.
      await page.getByRole('button', { name: 'Modelos', exact: true }).click();
      await page
        .getByLabel('Descreva o fluxo em português')
        .fill('Todo dia às 8h revisar minhas tarefas e salvar um resumo no cérebro');
      const promptResponse = waitForApi(page, 'POST', '/api/v1/workflows/generate');
      await page.getByRole('button', { name: 'Montar fluxo' }).click();
      const promptedResponse = await promptResponse;
      expect(promptedResponse.status(), 'POST /workflows/generate (texto livre)').toBe(201);
      const prompted = (await promptedResponse.json()) as { id: string };
      createdIds.push(prompted.id);
      await deleteSelectedFlowViaUi(page, prompted.id);
    } finally {
      for (const id of createdIds) await cleanupWorkflow(page, id);
    }
  });

  test('Agendador: carrega as rotinas, cria, executa e exclui um agendamento', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    await sidebar.getByRole('button', { name: 'Configurações', exact: true }).click();

    const jobsResponse = waitForApi(page, 'GET', '/api/v1/brain/scheduler/jobs');
    await page.getByRole('button', { name: 'Agendador & Automações', exact: true }).click();
    expect((await jobsResponse).status(), 'GET /brain/scheduler/jobs').toBe(200);

    const jobName = `E2E rotina ${Date.now()}`;
    await page.getByRole('button', { name: 'Novo Agendamento' }).click();
    await page.getByLabel('Nome da automação').fill(jobName);
    await page.getByLabel('Expressão cron (5 campos)').fill('*/15 * * * *');
    await page.getByLabel('Destino', { exact: true }).selectOption('mcp_tool');
    await page.getByLabel('Referência do destino').fill('e2e:ping');
    await page.getByLabel('Payload (JSON)').fill('{ "query": "ping" }');

    const saveResponse = waitForApi(page, 'POST', '/api/v1/brain/scheduler/jobs');
    await page.getByRole('button', { name: 'Salvar agendamento' }).click();
    const savedResponse = await saveResponse;
    expect(savedResponse.status(), 'POST /brain/scheduler/jobs').toBe(201);
    const saved = (await savedResponse.json()) as {
      job: { id: string; payload_json: string };
    };
    expect(JSON.parse(saved.job.payload_json).query, 'payload persistido').toBe('ping');
    await expect(page.getByRole('button', { name: `Excluir ${jobName}` })).toBeVisible();

    // Executa agora: ferramenta MCP inexistente conclui rápido com falha registrada.
    const runResponse = waitForApi(
      page,
      'POST',
      `/api/v1/brain/scheduler/jobs/${saved.job.id}/run`
    );
    await page.getByRole('button', { name: `Executar ${jobName} agora` }).click();
    expect((await runResponse).status(), 'POST /brain/scheduler/jobs/:id/run').toBe(200);

    // Histórico da rotina lê as execuções duráveis gravadas pelo scheduler.
    await page.getByRole('button', { name: `Histórico de ${jobName}` }).click();
    const historyDialog = page.getByRole('dialog');
    await expect(historyDialog.getByText('scheduled_manual')).toBeVisible({ timeout: 15_000 });
    await historyDialog.getByRole('button', { name: 'Fechar' }).click();

    const deleteResponse = waitForApi(
      page,
      'DELETE',
      `/api/v1/brain/scheduler/jobs/${saved.job.id}`
    );
    await page.getByRole('button', { name: `Excluir ${jobName}` }).click();
    await page.getByRole('button', { name: 'Excluir', exact: true }).click();
    expect((await deleteResponse).status(), 'DELETE /brain/scheduler/jobs/:id').toBe(200);
    await expect(page.getByRole('button', { name: `Excluir ${jobName}` })).toHaveCount(0);
  });
});
