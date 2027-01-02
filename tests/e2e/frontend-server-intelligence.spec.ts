import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, ensureAgentViaApi, openFrontendApp } from './frontendServerAuth';

/**
 * Aba Inteligência do frontend novo contra o backend real: Agentes (painel do
 * diretório), Editar Agente, Conhecimento › Memória & RAG, Skills e Loja.
 *
 * Requer `frontend-server` em 127.0.0.1:5174 e o backend em 127.0.0.1:3000.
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
async function apiWrite(page: Page, path: string) {
  await page
    .evaluate(async (target) => {
      const csrf =
        document.cookie
          .split('; ')
          .find((part) => part.startsWith('calmon_csrf='))
          ?.split('=')[1] ?? '';
      await fetch(target, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': decodeURIComponent(csrf) },
      });
    }, path)
    .catch(() => undefined);
}

test.describe('Frontend novo → backend: aba Inteligência', () => {
  test('Agentes: carrega o diretório e mantém o modelo padrão somente leitura', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    await ensureAgentViaApi(page, {
      role: 'calmon_master',
      proper_name: 'Maestro',
      name: 'Maestro',
      mission: 'Orquestrador do hub.',
    });

    const agentsResponse = waitForApi(page, 'GET', '/api/v1/agents');
    const configResponse = waitForApi(page, 'GET', '/api/v1/models/hybrid-config');
    await sidebar.getByRole('button', { name: 'Agentes', exact: true }).click();
    expect((await agentsResponse).status(), 'GET /agents').toBe(200);
    expect((await configResponse).status(), 'GET /models/hybrid-config').toBe(200);

    const saveButton = page.getByRole('button', { name: 'Salvar alterações' });
    await expect(saveButton).toHaveCount(0);
    await expect(page.getByLabel('Modelo padrão do diretório')).toBeDisabled();

    // Abas mortas e filtro sem ação foram removidos.
    await expect(page.getByRole('tab', { name: 'Configurações Gerais' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Permissões' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filtros avançados' })).toHaveCount(0);

    // O card abre o editor já no agente certo.
    const editButton = page.getByRole('button', { name: /^Editar / }).first();
    const agentName = ((await editButton.getAttribute('aria-label')) ?? '').replace(/^Editar /, '');
    expect(agentName.length).toBeGreaterThan(0);
    await editButton.click();
    await expect(page.getByLabel('Agente em edição')).not.toHaveValue('');
    const selectedLabel = await page
      .getByLabel('Agente em edição')
      .evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? '');
    expect(selectedLabel, 'editor aberto no agente do card').toBe(agentName);
  });

  test('Editar Agente: carrega o agente, cria um especialista e o remove', async ({ page }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    await ensureAgentViaApi(page, {
      role: 'calmon_master',
      proper_name: 'Maestro',
      name: 'Maestro',
      mission: 'Orquestrador do hub.',
    });
    await sidebar.getByRole('button', { name: 'Agentes', exact: true }).click();
    const createdRoles: string[] = [];

    try {
      const detailResponse = waitForApi(page, 'GET', /^\/api\/v1\/agents\/[^/]+$/);
      const referencesResponse = waitForApi(page, 'GET', /\/references$/);
      const packageResponse = waitForApi(page, 'GET', /\/package$/);
      const skillsResponse = waitForApi(page, 'GET', '/api/v1/skills');
      const versionsResponse = waitForApi(page, 'GET', /\/versions$/);
      const memoriesResponse = waitForApi(page, 'GET', /\/memories$/);
      const routesResponse = waitForApi(page, 'GET', '/api/v1/agent-routes');
      await page.getByRole('button', { name: 'Criar Agente' }).click();
      expect((await detailResponse).status(), 'GET /agents/:role').toBe(200);
      expect((await referencesResponse).status(), 'GET /agents/:role/references').toBe(200);
      expect((await packageResponse).status(), 'GET /agents/:role/package').toBe(200);
      expect((await skillsResponse).status(), 'GET /skills').toBe(200);
      expect((await versionsResponse).status(), 'GET /agents/:role/versions').toBe(200);
      expect((await memoriesResponse).status(), 'GET /agents/:role/memories').toBe(200);
      expect((await routesResponse).status(), 'GET /agent-routes').toBe(200);

      await expect(page.getByLabel('Agente em edição')).not.toHaveValue('');
      await expect(page.getByLabel('Nome do Agente')).not.toHaveValue('');
      await expect(page.getByLabel('Prompt de sistema do agente')).not.toHaveValue('');
      await expect(
        page.getByRole('heading', { name: 'Bases de Conhecimento Vinculadas' })
      ).toBeVisible();
      await expect(page.getByLabel('Conteúdo de SOUL.md')).not.toHaveValue('');
      await expect(page.getByRole('heading', { name: 'Skills do Agente' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Versões do Agente' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Memórias do Agente' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Playground do Agente' })).toBeVisible();
      await expect(page.getByLabel('Exportar pacote em .zip')).toHaveAttribute(
        'href',
        /\/package\/export$/
      );

      // Base de conhecimento: vincula, visualiza o conteúdo e remove.
      await page.getByRole('button', { name: 'Vincular Base' }).click();
      await page.getByLabel('Caminho').fill('references/e2e-base.md');
      await page.getByLabel('Conteúdo markdown').fill('# Base E2E\n\nConteúdo de teste do visualizador.');
      const refSaveResponse = waitForApi(page, 'PUT', /\/references\//);
      await page.getByRole('button', { name: 'Vincular', exact: true }).click();
      expect((await refSaveResponse).status(), 'PUT reference').toBeLessThan(300);

      const refViewResponse = waitForApi(page, 'GET', /\/references\//);
      await page.getByRole('button', { name: 'Ver Base E2E', exact: true }).click();
      expect((await refViewResponse).status(), 'GET reference').toBe(200);
      await expect(
        page.getByRole('dialog').getByText('Conteúdo de teste do visualizador.')
      ).toBeVisible();
      await page.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();

      const refDeleteResponse = waitForApi(page, 'DELETE', /\/references\//);
      await page.getByRole('button', { name: 'Remover Base E2E', exact: true }).click();
      expect((await refDeleteResponse).status(), 'DELETE reference').toBe(200);

      // Memória do agente: cria e exclui pelo painel (agente padrão calmon_master).
      const memoryContent = `Nota e2e ${Date.now()}`;
      await page.getByLabel('Nova memória do agente').fill(memoryContent);
      const memoryCreateResponse = waitForApi(page, 'POST', /\/memories$/);
      await page.getByRole('button', { name: 'Adicionar memória', exact: true }).click();
      const memoryCreated = await memoryCreateResponse;
      expect(memoryCreated.status(), 'POST /agents/:role/memories').toBe(201);
      const createdMemory = (await memoryCreated.json()) as { id: string };
      await expect(page.getByText(memoryContent)).toBeVisible();

      page.once('dialog', (dialog) => void dialog.accept());
      const memoryDeleteResponse = waitForApi(
        page,
        'DELETE',
        `/api/v1/agents/calmon_master/memories/${createdMemory.id}`
      );
      await page.getByRole('button', { name: `Excluir memória ${createdMemory.id}` }).click();
      expect((await memoryDeleteResponse).status(), 'DELETE /agents/:role/memories/:id').toBe(200);

      // Criação real de especialista (`POST /agents`) pelo botão "Novo".
      const agentName = `E2E Agente ${Date.now()}`;
      await page.getByRole('button', { name: 'Novo', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Nome do agente').fill(agentName);
      await dialog.getByLabel('Missão / especialidade').fill('Especialista criado pelo e2e.');
      const createAgentResponse = waitForApi(page, 'POST', '/api/v1/agents');
      await dialog.getByRole('button', { name: 'Criar agente' }).click();
      const agentCreated = await createAgentResponse;
      expect(agentCreated.status(), 'POST /agents').toBe(201);
      const createdAgent = (await agentCreated.json()) as { role: string };
      createdRoles.push(createdAgent.role);
      await expect(page.getByLabel('Agente em edição')).toHaveValue(createdAgent.role);
      await expect(page.getByRole('heading', { name: agentName })).toBeVisible();

      // Rota de modelo SÓ deste agente (`/agent-routes/:role`), depois removida.
      await page.getByLabel('Modelo da rota').selectOption({ index: 1 });
      const routeSaveResponse = waitForApi(page, 'PUT', `/api/v1/agent-routes/${createdAgent.role}`);
      await page.getByRole('button', { name: 'Salvar rota' }).click();
      expect((await routeSaveResponse).status(), 'PUT /agent-routes/:role').toBe(200);

      await page.getByLabel('Modelo da rota').selectOption('');
      const routeDeleteResponse = waitForApi(
        page,
        'DELETE',
        `/api/v1/agent-routes/${createdAgent.role}`
      );
      await page.getByRole('button', { name: 'Salvar rota' }).click();
      expect((await routeDeleteResponse).status(), 'DELETE /agent-routes/:role').toBe(200);

      // Exclusão do especialista pela UI (modal de confirmação).
      const deleteAgentResponse = waitForApi(
        page,
        'DELETE',
        `/api/v1/agents/${createdAgent.role}`
      );
      await page.getByRole('button', { name: 'Excluir agente' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
      expect((await deleteAgentResponse).status(), 'DELETE /agents/:role').toBe(200);
      await expect(page.getByLabel('Agente em edição')).not.toHaveValue(createdAgent.role);
    } finally {
      for (const role of createdRoles) await apiWrite(page, `/api/v1/agents/${role}`);
    }
  });

  test('Conhecimento: Memória & RAG cria e exclui uma memória real', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    await sidebar.getByRole('button', { name: 'Conhecimento', exact: true }).click();

    const memoriesResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
    await page.getByRole('tab', { name: 'Memória & RAG' }).click();
    expect((await memoriesResponse).status(), 'GET /brain/memories').toBe(200);

    const title = `E2E memória ${Date.now()}`;
    await page.getByRole('button', { name: 'Adicionar memória' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Título').fill(title);
    await dialog.getByLabel('Conteúdo').fill('Conteúdo criado pelo teste e2e da aba Inteligência.');

    const createResponse = waitForApi(page, 'POST', '/api/v1/brain/memories');
    await dialog.getByRole('button', { name: 'Adicionar memória' }).click();
    expect((await createResponse).status(), 'POST /brain/memories').toBe(201);
    await expect(page.getByText(title).first()).toBeVisible();

    const deleteResponse = waitForApi(page, 'DELETE', /^\/api\/v1\/brain\/memories\//);
    await page.getByRole('button', { name: `Excluir ${title}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Esquecer' }).click();
    expect((await deleteResponse).status(), 'DELETE /brain/memories/:id').toBe(200);
    await expect(page.getByRole('button', { name: `Excluir ${title}` })).toHaveCount(0);
  });

  test('Conhecimento: importa, indexa pasta e exclui um documento', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    const docsResponse = waitForApi(page, 'GET', '/api/v1/knowledge/documents');
    await sidebar.getByRole('button', { name: 'Conhecimento', exact: true }).click();
    expect((await docsResponse).status(), 'GET /knowledge/documents').toBe(200);

    // Upload de um documento de teste (removido ao final).
    const fileName = `e2e-${Date.now()}.md`;
    const uploadResponse = waitForApi(page, 'POST', '/api/v1/knowledge/upload');
    await page.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: 'text/markdown',
      buffer: Buffer.from('# E2E\nconteúdo de teste'),
    });
    expect((await uploadResponse).status(), 'POST /knowledge/upload').toBe(201);
    await expect(page.getByText(fileName).first()).toBeVisible();

    // Indexa uma pasta vazia temporária (0 arquivos, sem poluir o índice).
    const folder = fs.mkdtempSync(path.join(process.cwd(), 'e2e-folder-'));
    try {
      await page.getByRole('button', { name: 'Adicionar Fonte' }).click();
      await page.getByLabel('Caminho relativo da pasta').fill(path.basename(folder));
      const indexResponse = waitForApi(page, 'POST', '/api/v1/knowledge/index-folder');
      await page.getByRole('button', { name: 'Indexar pasta' }).click();
      expect((await indexResponse).status(), 'POST /knowledge/index-folder').toBe(200);
      await expect(page.getByText(/indexada: 0 arquivo/)).toBeVisible();
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }

    // Exclui o documento importado.
    const deleteResponse = waitForApi(
      page,
      'DELETE',
      `/api/v1/knowledge/documents/${fileName}`
    );
    await page.getByRole('button', { name: `Excluir documento ${fileName}` }).click();
    await page.getByRole('button', { name: 'Excluir', exact: true }).click();
    expect((await deleteResponse).status(), 'DELETE /knowledge/documents/:name').toBe(200);
    await expect(
      page.getByRole('button', { name: `Excluir documento ${fileName}` })
    ).toHaveCount(0);
  });

  test('Skills e Loja: catálogos reais, configuração de extensão e context set', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();

    const skillsResponse = waitForApi(page, 'GET', '/api/v1/skills');
    await sidebar.getByRole('button', { name: 'Skills', exact: true }).click();
    expect((await skillsResponse).status(), 'GET /skills').toBe(200);

    const integrationsResponse = waitForApi(page, 'GET', '/api/v1/integrations');
    await sidebar.getByRole('button', { name: 'Loja & Integrações', exact: true }).click();
    expect((await integrationsResponse).status(), 'GET /integrations').toBe(200);
    await expect(page.getByRole('heading', { name: 'Loja Unificada' })).toBeVisible();

    // Configuração salva no backend (reenvia os mesmos valores, sem alterar nada).
    const oauthStatusResponse = waitForApi(
      page,
      'GET',
      '/api/v1/integrations/oauth/github/status'
    );
    await page.getByRole('button', { name: /^GitHub/ }).first().click();
    expect((await oauthStatusResponse).status(), 'GET oauth status').toBe(200);

    // Credenciais OAuth do próprio usuário: salvar (memória) e remover.
    await page.getByLabel('OAuth client id').fill('e2e-client-id');
    await page.getByLabel('OAuth client secret').fill('e2e-client-secret');
    const oauthSaveResponse = waitForApi(
      page,
      'POST',
      '/api/v1/integrations/oauth/github/credentials'
    );
    await page.getByRole('button', { name: 'Salvar credenciais' }).click();
    expect((await oauthSaveResponse).status(), 'POST oauth credentials').toBe(200);
    await expect(page.getByRole('dialog').getByText(/configuradas \(/)).toBeVisible();

    const oauthClearResponse = waitForApi(
      page,
      'DELETE',
      '/api/v1/integrations/oauth/github/credentials'
    );
    await page.getByRole('button', { name: 'Remover', exact: true }).click();
    expect((await oauthClearResponse).status(), 'DELETE oauth credentials').toBe(200);

    const saveConnectorResponse = waitForApi(page, 'PUT', '/api/v1/integrations/github');
    await page.getByRole('dialog').getByRole('button', { name: 'Salvar', exact: true }).click();
    expect((await saveConnectorResponse).status(), 'PUT /integrations/github').toBe(200);

    // Context set: cria e exclui.
    const contextName = `E2E contexto ${Date.now()}`;
    await page.getByRole('button', { name: 'Novo contexto' }).click();
    const contextDialog = page.getByRole('dialog');
    await contextDialog.getByLabel('Nome').fill(contextName);
    await contextDialog.getByLabel('Conteúdo').fill('Conteúdo do contexto criado pelo e2e.');
    const createContextResponse = waitForApi(
      page,
      'POST',
      '/api/v1/integrations/context-sets'
    );
    await contextDialog.getByRole('button', { name: 'Criar contexto' }).click();
    const createdContext = await createContextResponse;
    expect(createdContext.status(), 'POST /integrations/context-sets').toBe(201);
    const contextBody = (await createdContext.json()) as { id: string };
    await expect(page.getByText(contextName).first()).toBeVisible();

    // Edita os agentes autorizados do context set.
    await page.getByRole('button', { name: `Editar agentes de ${contextName}` }).click();
    const agentsDialog = page.getByRole('dialog');
    await agentsDialog.getByRole('checkbox').first().click();
    const contextAgentsResponse = waitForApi(
      page,
      'PUT',
      `/api/v1/integrations/context-sets/${contextBody.id}/agents`
    );
    await agentsDialog.getByRole('button', { name: 'Salvar agentes' }).click();
    expect((await contextAgentsResponse).status(), 'PUT context set agents').toBe(200);

    const deleteContextResponse = waitForApi(
      page,
      'DELETE',
      `/api/v1/integrations/context-sets/${contextBody.id}`
    );
    await page.getByRole('button', { name: `Excluir contexto ${contextName}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
    expect((await deleteContextResponse).status(), 'DELETE context set').toBe(200);

    // A Central de Integrações & MCP (Loja & Integrações) usa os conectores
    // reais de /api/v1/integrations (sem /packs).
    const packsRequests: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/packs') packsRequests.push(request.url());
    });
    const panelIntegrations = waitForApi(page, 'GET', '/api/v1/integrations');
    await page.getByRole('tab', { name: 'Integrações & MCP', exact: true }).click();
    expect((await panelIntegrations).status(), 'GET /integrations (painel)').toBe(200);
    await expect(
      page.getByRole('heading', { name: 'Conectores Locais & Chaves de API' })
    ).toBeVisible();
    await expect(page.getByText('GitHub', { exact: true }).first()).toBeVisible();
    expect(packsRequests, 'painel de integrações não deve consultar /packs').toEqual([]);
  });
});
