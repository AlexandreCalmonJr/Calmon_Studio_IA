import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { FRONTEND_URL, ensureAgentViaApi, openFrontendApp } from './frontendServerAuth';

/**
 * Todas as páginas da aba Trabalho do frontend novo contra o backend real:
 * Visão Geral, Projetos, Arquivos (IDE + Explorador), Tarefas (Tarefas +
 * Execuções) e Aprovações. Fluxos tem spec própria
 * (`frontend-server-flows.spec.ts`).
 *
 * Requer `frontend-server` em 127.0.0.1:5174 e o backend em 127.0.0.1:3000.
 */

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

function waitForApi(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    const matchesPath = typeof path === 'string' ? url.pathname === path : path.test(url.pathname);
    return matchesPath && res.request().method() === method;
  });
}

async function csrfToken(page: Page): Promise<string> {
  const cookies = await page.context().cookies(FRONTEND_URL);
  return cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
}

async function apiFetch(page: Page, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = {
    'x-csrf-token': await csrfToken(page),
    origin: FRONTEND_URL,
    'content-type': 'application/json',
  };
  return page.request.fetch(`${FRONTEND_URL}${path}`, {
    method,
    headers,
    data: data === undefined ? undefined : JSON.stringify(data),
  });
}

interface WorkspaceProject {
  id: string;
  name?: string;
  path?: string;
  files?: string[];
}

async function createTempProject(page: Page, name: string): Promise<WorkspaceProject> {
  const res = await apiFetch(page, 'POST', '/api/v1/workspace/import', {
    folder_path: 'docs',
    name,
  });
  expect(res.status(), 'POST /workspace/import').toBe(201);
  const created = (await res.json()) as WorkspaceProject;
  const list = (await (await page.request.get(`${FRONTEND_URL}/api/v1/workspace/projects`)).json()) as WorkspaceProject[];
  const fresh = list.find((project) => project.id === created.id) ?? created;
  return {
    ...fresh,
    files: Array.isArray(fresh.files) ? fresh.files : [],
  };
}

test.describe('Frontend novo → backend: páginas da aba Trabalho', () => {
  test('Visão Geral: carrega todas as fontes, atualiza, exporta e abre novo projeto', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    const sources = [
      '/api/v1/system/health',
      '/api/v1/system/resources',
      '/api/v1/approvals',
      '/api/v1/agents',
      '/api/v1/tasks',
      '/api/v1/workspace/projects',
      '/api/v1/brain/memories',
    ];
    const pending = sources.map((path) => waitForApi(page, 'GET', path));
    await sidebar.getByRole('button', { name: 'Visão Geral', exact: true }).click();
    const responses = await Promise.all(pending);
    responses.forEach((response, index) => {
      expect(response.status(), sources[index]).toBe(200);
    });

    await expect(page.getByRole('heading', { name: 'Visão Geral', exact: true })).toBeVisible();
    for (const label of [
      'Atividades Ativas',
      'Agentes em Execução',
      'Horas de Execução',
      'Tarefas Concluídas',
    ]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByText(/Falha ao carregar/)).toHaveCount(0);

    const projects = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/workspace/projects`)
    ).json()) as WorkspaceProject[];
    if (projects.length > 0 && projects[0].name) {
      await expect(page.getByText(projects[0].name).first()).toBeVisible({ timeout: 15_000 });
    }

    // Atualizar refaz as consultas reais.
    const refreshHealth = waitForApi(page, 'GET', '/api/v1/system/health');
    const refreshProjects = waitForApi(page, 'GET', '/api/v1/workspace/projects');
    await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
    expect((await refreshHealth).status()).toBe(200);
    expect((await refreshProjects).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Atualizar', exact: true })).toBeEnabled();

    // Exportar baixa o snapshot real em JSON.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('calmon-visao-geral.json');
    const downloadedPath = await download.path();
    const exported = JSON.parse(fs.readFileSync(downloadedPath!, 'utf8')) as {
      exported_at?: string;
      projects?: WorkspaceProject[];
    };
    expect(exported.exported_at).toBeTruthy();
    expect(Array.isArray(exported.projects)).toBe(true);
    await expect(page.getByText(/Snapshot da Visão Geral exportado/)).toBeVisible();

    // "Novo projeto" navega para Projetos e abre o diálogo de importação.
    await page.getByRole('button', { name: 'Novo projeto', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Novo projeto')).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toHaveCount(0);

    expect(pageErrors, 'erros JS na Visão Geral').toEqual([]);
  });

  test('Projetos: busca, abas, filtros, grade/lista, abrir pasta, prévia e ZIP', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const sidebar = page.locator('aside').first();
    let tempProjectId = '';
    const before = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/workspace/projects`)
    ).json()) as WorkspaceProject[];
    if (before.length === 0) {
      const tempProject = await createTempProject(page, `E2E Projeto ${Date.now()}`);
      tempProjectId = tempProject.id;
    }
    const listResponse = waitForApi(page, 'GET', '/api/v1/workspace/projects');
    await sidebar.getByRole('button', { name: 'Projetos', exact: true }).click();
    expect((await listResponse).status(), 'GET /workspace/projects').toBe(200);
    await expect(page.getByRole('heading', { name: 'Projetos', exact: true })).toBeVisible();

    const projects = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/workspace/projects`)
    ).json()) as WorkspaceProject[];
    expect(projects.length, 'deve existir ao menos um projeto').toBeGreaterThan(0);
    const target =
      projects.find((project) => Array.isArray(project.files) && project.files.length > 0) ??
      projects[0];
    const targetName = target.name || target.id;

    // Resumo e seleção do projeto no card.
    await expect(page.getByText('Total:')).toHaveCount(1);
    await expect(page.getByText('Com arquivos:')).toBeVisible();
    await page
      .locator('article')
      .getByRole('button', { name: targetName, exact: true })
      .first()
      .click();
    await expect
      .poll(async () => page.getByText(targetName, { exact: true }).count(), { timeout: 10_000 })
      .toBeGreaterThan(1);

    // Busca filtra a lista e o estado vazio aparece.
    const search = page.getByLabel('Buscar projetos');
    await search.fill('zzz-projeto-inexistente-e2e');
    await expect(page.getByText('Nenhum projeto encontrado')).toBeVisible({ timeout: 10_000 });
    await search.fill('');
    await expect(page.getByText(targetName).first()).toBeVisible();

    // Abas de projetos.
    await page.getByRole('button', { name: 'Ativos', exact: true }).click();
    await expect(page.getByText(targetName).first()).toBeVisible();
    await page.getByRole('button', { name: 'Arquivados', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Projetos', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Todos', exact: true }).click();

    // Visualização grade/lista.
    const gridToggle = page.getByRole('button', { name: 'Visualização em grade' });
    const listToggle = page.getByRole('button', { name: 'Visualização em lista' });
    await gridToggle.click();
    await expect(gridToggle).toHaveAttribute('aria-pressed', 'true');
    await listToggle.click();
    await expect(listToggle).toHaveAttribute('aria-pressed', 'true');

    // Filtro por tipo (se houver tipos).
    const typeButton = page.getByRole('button', { name: 'Filtrar por tipo' });
    if (await typeButton.isVisible().catch(() => false)) {
      await typeButton.click();
      const option = page.locator('div.absolute.z-20 button').first();
      await option.click();
      await expect(page.getByRole('button', { name: 'Filtrar por tipo' })).toBeVisible();
    }

    // Abrir pasta usa o backend real (agora atendido pelo Axum no frontdoor).
    const openFolder = waitForApi(
      page,
      'POST',
      `/api/v1/workspace/projects/${encodeURIComponent(target.id)}/open-folder`
    );
    await page.getByRole('button', { name: `Abrir pasta de ${targetName}` }).click();
    expect((await openFolder).status(), 'POST /workspace/projects/:id/open-folder').toBe(200);
    await expect(page.getByText(/Ambiente web ativo/)).toBeVisible({ timeout: 10_000 });

    // Pré-visualização abre a rota HTML real.
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('button', { name: `Pré-visualizar ${targetName}` }).click(),
    ]);
    expect(popup.url()).toContain(`/api/v1/workspace/projects/${target.id}/preview`);
    await popup.close();

    // Link do .zip aponta para a rota real e responde um ZIP.
    const zipLink = page.getByRole('link', { name: `Baixar .zip de ${targetName}` });
    const href = await zipLink.getAttribute('href');
    expect(href).toBe(`/api/v1/workspace/projects/${encodeURIComponent(target.id)}/export-zip`);
    const zipResponse = await page.request.get(`${FRONTEND_URL}${href}`);
    expect(zipResponse.status(), 'GET /workspace/projects/:id/export-zip').toBe(200);
    expect(zipResponse.headers()['content-type']).toContain('application/zip');
    if (tempProjectId) {
      const cleanup = await apiFetch(page, 'DELETE', `/api/v1/workspace/projects/${encodeURIComponent(tempProjectId)}`);
      expect(cleanup.status(), 'limpeza do projeto temporário').toBe(200);
    }
  });

  test('Arquivos: IDE (ler, editar, salvar, novo arquivo, preview, console, terminal) e Explorador', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    const projectName = `E2E IDE ${Date.now()}`;
    const project = await createTempProject(page, projectName);
    expect(project.files.length, 'projeto importado com arquivos').toBeGreaterThan(0);
    const filePath =
      project.files.find((item) => /\.(md|txt|json)$/i.test(item)) ?? project.files[0];
    const fileName = filePath.split('/').pop() || filePath;

    try {
      const listResponse = waitForApi(page, 'GET', '/api/v1/workspace/projects');
      await sidebar.getByRole('button', { name: 'Arquivos', exact: true }).click();
      expect((await listResponse).status(), 'GET /workspace/projects').toBe(200);
      await expect(page.getByRole('tab', { name: 'IDE' })).toHaveAttribute('aria-selected', 'true');

      // Seleciona o projeto temporário e espera a pré-visualização real.
      const previewResponse = waitForApi(
        page,
        'GET',
        new RegExp(`^/api/v1/workspace/projects/${project.id}/preview$`)
      );
      await page.getByLabel('Projeto', { exact: true }).selectOption(project.id);
      expect((await previewResponse).status(), 'GET preview').toBe(200);
      await expect(page.getByTitle('Pré-visualização do projeto')).toBeVisible({ timeout: 15_000 });

      // Abre o arquivo da árvore e confere o conteúdo real no editor.
      const fileResponse = waitForApi(
        page,
        'GET',
        new RegExp(`^/api/v1/workspace/projects/${project.id}/file$`)
      );
      await page.locator(`[role="treeitem"][title="${filePath}"]`).first().click();
      expect((await fileResponse).status(), 'GET arquivo').toBe(200);
      const editor = page.getByLabel(`Conteúdo de ${filePath}`);
      await expect(editor).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await editor.inputValue()).length, { timeout: 15_000 }).toBeGreaterThan(0);

      // Edita, salva com confirmação e vê o checkpoint criado.
      const original = await editor.inputValue();
      await editor.fill(`${original}\n\n<!-- probe e2e -->`);
      await expect(page.getByText('Alterações não salvas')).toBeVisible();
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      await expect(page.getByText('Gravar alterações?')).toBeVisible();
      const writeResponse = waitForApi(
        page,
        'POST',
        new RegExp(`^/api/v1/workspace/projects/${project.id}/files/write$`)
      );
      await page.getByRole('button', { name: 'Confirmar gravação' }).click();
      expect((await writeResponse).status(), 'POST /files/write').toBe(200);
      await expect(page.getByText(/^Salvo · checkpoint/)).toBeVisible({ timeout: 15_000 });

      // Novo arquivo abre uma aba e pode ser salvo.
      const newFile = `docs/e2e-novo-${Date.now()}.md`;
      await page.getByRole('button', { name: 'Novo arquivo' }).click();
      const newPathInput = page.getByLabel('Caminho do novo arquivo');
      await newPathInput.fill(newFile);
      await newPathInput.press('Enter');
      const newEditor = page.getByLabel(`Conteúdo de ${newFile}`);
      await expect(newEditor).toBeVisible({ timeout: 10_000 });
      await newEditor.fill('# Arquivo criado pelo E2E');
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      const writeNewResponse = waitForApi(
        page,
        'POST',
        new RegExp(`^/api/v1/workspace/projects/${project.id}/files/write$`)
      );
      await page.getByRole('button', { name: 'Confirmar gravação' }).click();
      expect((await writeNewResponse).status(), 'POST /files/write (novo arquivo)').toBe(200);
      await expect(page.getByText(/^Salvo · checkpoint/)).toBeVisible({ timeout: 15_000 });

      // Busca de arquivos na árvore.
      await page.getByRole('button', { name: 'Buscar arquivos' }).click();
      const treeSearch = page.getByLabel('Buscar caminho');
      await treeSearch.fill(fileName);
      await expect(page.locator(`[role="treeitem"][title="${filePath}"]`).first()).toBeVisible();
      await treeSearch.fill('');
      await page.getByRole('button', { name: 'Buscar arquivos' }).click();

      // Console do preview e abas do painel direito.
      await page.getByRole('tab', { name: 'Console' }).click();
      await expect(page.getByText('Sem mensagens do preview.')).toBeVisible({ timeout: 10_000 });
      await page.getByRole('tab', { name: 'Visualização' }).click();

      // Terminal do sandbox: built-ins + comando real executado no backend.
      const terminalInput = page.getByLabel('Comando para o sandbox');
      await terminalInput.fill('help');
      await terminalInput.press('Enter');
      await expect(
        page.getByText('Built-ins: help, clear, history, pwd.')
      ).toBeVisible({ timeout: 10_000 });

      await terminalInput.fill('node --version');
      const execResponse = waitForApi(page, 'POST', '/api/v1/brain/sandbox/exec');
      await terminalInput.press('Enter');
      expect((await execResponse).status(), 'POST /brain/sandbox/exec').toBe(200);
      await expect(
        page.getByLabel('Saída do terminal do sandbox')
      ).toContainText(/v\d+\.\d+\.\d+/, { timeout: 20_000 });

      // “Executar” foca o terminal; “Compartilhar” informa a URL do ZIP.
      await page.getByRole('button', { name: 'Executar', exact: true }).click();
      await expect(terminalInput).toBeFocused();
      await page.getByRole('button', { name: 'Compartilhar', exact: true }).click();
      await expect(
        page.getByText('URL do .zip do projeto copiada para a área de transferência.')
      ).toBeVisible({ timeout: 10_000 });

      // “Abrir pasta do projeto” no explorador da IDE.
      const openFolder = waitForApi(
        page,
        'POST',
        `/api/v1/workspace/projects/${encodeURIComponent(project.id)}/open-folder`
      );
      await page.getByRole('button', { name: 'Abrir pasta do projeto' }).click();
      expect((await openFolder).status(), 'POST open-folder (IDE)').toBe(200);
      await expect(page.getByText(/Ambiente web ativo/)).toBeVisible({ timeout: 10_000 });

      const zipLink = page.getByRole('link', { name: 'Baixar o projeto em .zip' });
      await expect(zipLink).toHaveAttribute(
        'href',
        `/api/v1/workspace/projects/${encodeURIComponent(project.id)}/export-zip`
      );

      // ---- Explorador ----
      const explorerProjects = waitForApi(page, 'GET', '/api/v1/workspace/projects');
      const explorerKnowledge = waitForApi(page, 'GET', '/api/v1/knowledge/documents');
      await page.getByRole('tab', { name: 'Explorador' }).click();
      expect((await explorerProjects).status(), 'GET /workspace/projects (Explorador)').toBe(200);
      expect((await explorerKnowledge).status(), 'GET /knowledge/documents').toBe(200);

      await page
        .getByRole('button', { name: new RegExp(projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
        .first()
        .click();
      const explorerFile = waitForApi(
        page,
        'GET',
        new RegExp(`^/api/v1/workspace/projects/${project.id}/file$`)
      );
      const row = page.locator('tbody tr').filter({ hasText: /\.(md|txt|json)\b/ }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await row.click();
      expect((await explorerFile).status(), 'GET arquivo (Explorador)').toBe(200);
      await expect(page.getByText('INSPETOR DE ARQUIVO')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText('Pré-visualização do conteúdo')).toBeVisible();
      await page.getByRole('button', { name: 'Copiar Caminho' }).click();
      await expect(
        page.getByText(/Caminho do arquivo copiado|Não foi possível copiar o caminho/)
      ).toBeVisible({ timeout: 10_000 });
      await page.getByRole('button', { name: 'Fechar inspetor' }).click();
      await expect(page.getByText('INSPETOR DE ARQUIVO')).toHaveCount(0);

      expect(pageErrors, 'erros JS em Arquivos').toEqual([]);
    } finally {
      const cleanup = await apiFetch(
        page,
        'DELETE',
        `/api/v1/workspace/projects/${encodeURIComponent(project.id)}`
      );
      expect(cleanup.status(), 'limpeza do projeto temporário').toBe(200);
    }
  });

  test('Tarefas e Execuções: filtros, delegar, excluir, métricas e detalhe do run', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    const tasksResponse = waitForApi(page, 'GET', '/api/v1/tasks');
    await sidebar.getByRole('button', { name: 'Tarefas', exact: true }).click();
    expect((await tasksResponse).status(), 'GET /tasks').toBe(200);
    await expect(page.getByRole('tab', { name: 'Tarefas', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    const existingTasks = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/tasks`)
    ).json()) as Array<{ id: string }>;

    // Busca sem resultado mostra o estado vazio.
    const search = page.getByLabel('Buscar tarefas');
    await search.fill('zzz-tarefa-inexistente-e2e');
    await expect(
      page.getByText(existingTasks.length === 0 ? 'Nenhuma tarefa registrada' : 'Nenhuma tarefa encontrada')
    ).toBeVisible({ timeout: 10_000 });
    await search.fill('');

    // Filtros de status (ícones de status das tarefas, não os botões de filtro).
    await page.getByRole('button', { name: 'Concluídas', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Tarefa em andamento' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Em andamento', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Tarefa concluída' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Todas', exact: true }).click();

    // Filtro por intenção (se houver opções além de ALL).
    const intentSelect = page.getByLabel('Filtrar tarefas por intenção');
    const intentOptions = await intentSelect.locator('option').allTextContents();
    if (intentOptions.length > 1) {
      await intentSelect.selectOption({ index: 1 });
      await expect(intentSelect).not.toHaveValue('ALL');
      await intentSelect.selectOption('ALL');
    }

    // Nova Tarefa: cria o Maestro via API e valida a delegação real.
    const ensuredMaster = await ensureAgentViaApi(page, {
      role: 'calmon_master',
      proper_name: 'Maestro',
      name: 'Maestro',
      mission: 'Orquestrador do hub.',
    });
    await page.getByRole('button', { name: 'Nova Tarefa', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Nova tarefa')).toBeVisible();
    const uniquePrompt = `E2E tarefa ${Date.now()}: responda apenas OK`;
    await dialog.getByLabel('Especialista').selectOption(ensuredMaster.role);
    await dialog.getByLabel('O que deve ser feito?').fill(uniquePrompt);
    const delegateResponse = waitForApi(
      page,
      'POST',
      `/api/v1/agents/${ensuredMaster.role}/task`
    );
    await dialog.getByRole('button', { name: 'Delegar tarefa' }).click();
    const delegated = await delegateResponse;
    const delegatedStatus = delegated.status();

    if (delegatedStatus === 200) {
      const delegatedBody = (await delegated.json()) as {
        task_id?: string;
        status?: string;
        degraded?: boolean;
        detail?: string;
      };
      if (delegatedBody.task_id) {
        const taskId = String(delegatedBody.task_id);
        await expect(dialog).toHaveCount(0, { timeout: 15_000 });
        await expect(page.getByText(uniquePrompt).first()).toBeVisible({ timeout: 15_000 });

        // Exclui a tarefa criada (e confirma que ela sai da lista). O prefixo do id
        // (tsk_1798...) se repete entre tarefas, então localiza pela linha do prompt.
        const taskRow = page.locator('div.px-5.py-4').filter({ hasText: uniquePrompt }).first();
        await taskRow.getByRole('button', { name: /Excluir tarefa/ }).click();
        const deleteDialog = page.getByRole('dialog');
        await expect(deleteDialog.getByText('Excluir tarefa?')).toBeVisible();
        const deleteResponse = waitForApi(page, 'DELETE', `/api/v1/tasks/${taskId}`);
        await deleteDialog.getByRole('button', { name: 'Excluir', exact: true }).click();
        expect((await deleteResponse).status(), 'DELETE /tasks/:id').toBe(200);
        await expect(page.getByText(uniquePrompt)).toHaveCount(0, { timeout: 15_000 });
      } else {
        // Sem provedor de modelo configurado o backend responde degradado e a UI
        // mostra o motivo real, sem registrar tarefa fictícia.
        expect(delegatedBody.degraded, 'resposta degradada sem provedor').toBe(true);
        await expect(dialog.getByRole('alert')).toContainText(/não pôde executar|nenhum modelo local/i, {
          timeout: 15_000,
        });
        await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(dialog).toHaveCount(0);
      }
    } else {
      // Sem runtime de IA habilitado (flag do loop) ou provedor no cofre, a rota
      // não está registrada/responde indisponível; a UI precisa mostrar o erro
      // real e manter o modal aberto, sem criar tarefa fictícia.
      expect([501, 503], 'POST /agents/:role/task indisponível').toContain(delegatedStatus);
      const alert = dialog.getByRole('alert');
      await expect(alert).toContainText('Não foi possível delegar', { timeout: 15_000 });
      await expect(alert).not.toHaveText('');
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }

    // ---- Execuções ----
    const runsResponse = waitForApi(page, 'GET', '/api/v1/chat/runs');
    const statsResponse = waitForApi(page, 'GET', '/api/v1/chat/runs/stats');
    await page.getByRole('tab', { name: 'Execuções', exact: true }).click();
    expect((await runsResponse).status(), 'GET /chat/runs').toBe(200);
    expect((await statsResponse).status(), 'GET /chat/runs/stats').toBe(200);

    for (const label of ['Execuções', 'Concluídas', 'Falhas', 'Retomáveis', 'Artefatos']) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }

    const detailButton = page.getByRole('button', { name: /Ver detalhes da execução/ }).first();
    if (await detailButton.isVisible().catch(() => false)) {
      const detailResponse = waitForApi(page, 'GET', /^\/api\/v1\/chat\/runs\/[^/]+$/);
      await detailButton.click();
      expect((await detailResponse).status(), 'GET /chat/runs/:id').toBe(200);
      const runDialog = page.getByRole('dialog');
      await expect(runDialog.getByText(/^Execução /)).toBeVisible({ timeout: 10_000 });
      await expect(runDialog.getByText(/^Passos \(/)).toBeVisible();
      await expect(runDialog.getByText(/^Artefatos \(/)).toBeVisible();
      await runDialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
      await expect(runDialog).toHaveCount(0);
    } else {
      await expect(page.getByText('Nenhuma execução registrada')).toBeVisible({ timeout: 15_000 });
    }

    const refreshRuns = waitForApi(page, 'GET', '/api/v1/chat/runs');
    await page.getByRole('button', { name: 'Atualizar execuções' }).click();
    expect((await refreshRuns).status(), 'GET /chat/runs (Atualizar)').toBe(200);

    expect(pageErrors, 'erros JS em Tarefas/Execuções').toEqual([]);
  });

  test('Aprovações: lista pedidos reais e decide (recusar e aprovar)', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    interface ApprovalRow {
      id: string;
      status: string;
    }
    const listApprovals = async (): Promise<ApprovalRow[]> => {
      const res = await page.request.get(`${FRONTEND_URL}/api/v1/approvals`);
      const data = (await res.json()) as ApprovalRow[] | { approvals?: ApprovalRow[] };
      return Array.isArray(data) ? data : data.approvals ?? [];
    };
    const pendingCount = async () =>
      (await listApprovals()).filter((item) => item.status === 'pending').length;
    const pendingBefore = await pendingCount();

    // Cria um pedido pendente real via remote/system-action (winget_list = tier 2).
    const createApproval = async (): Promise<string> => {
      const res = await apiFetch(page, 'POST', '/api/v1/remote/system-action', {
        action: 'winget_list',
      });
      expect(res.status(), 'POST /remote/system-action').toBe(202);
      const body = (await res.json()) as { approval_id?: string };
      expect(body.approval_id, 'approval_id').toBeTruthy();
      return String(body.approval_id);
    };
    const cardFor = (id: string) =>
      page
        .locator('div')
        .filter({ has: page.getByText(`#${id.slice(0, 8)}`) })
        .filter({ has: page.getByRole('button', { name: 'Recusar', exact: true }) })
        .last();

    const firstId = await createApproval();
    const listResponse = waitForApi(page, 'GET', '/api/v1/approvals');
    await sidebar.getByRole('button', { name: 'Aprovações', exact: true }).click();
    expect((await listResponse).status(), 'GET /approvals').toBe(200);
    await expect(page.getByRole('heading', { name: 'Aprovações', exact: true })).toBeVisible();
    await expect(page.getByText('Pendente de aprovação').first()).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('Solicitação remota de admin: winget_list').first()
    ).toBeVisible();

    // Recusar.
    const rejectResponse = waitForApi(page, 'POST', `/api/v1/approvals/${firstId}/decide`);
    await cardFor(firstId).getByRole('button', { name: 'Recusar', exact: true }).click();
    expect((await rejectResponse).status(), 'POST /approvals/:id/decide (reject)').toBe(200);
    await expect(
      page.getByText('Operação recusada e registrada na sessão autenticada.')
    ).toBeVisible({ timeout: 10_000 });
    expect(
      (await listApprovals()).find((item) => item.id === firstId)?.status,
      'status rejected no backend'
    ).toBe('rejected');

    // Aprovar outro pedido (a rota só registra a decisão; não executa o sistema).
    const secondId = await createApproval();
    const refresh = waitForApi(page, 'GET', '/api/v1/approvals');
    await page.getByRole('button', { name: 'Atualizar pedidos de aprovação' }).click();
    expect((await refresh).status(), 'GET /approvals (Atualizar)').toBe(200);
    await expect(cardFor(secondId)).toBeVisible({ timeout: 10_000 });
    const approveResponse = waitForApi(page, 'POST', `/api/v1/approvals/${secondId}/decide`);
    await cardFor(secondId).getByRole('button', { name: 'Aprovar operação', exact: true }).click();
    expect((await approveResponse).status(), 'POST /approvals/:id/decide (approve)').toBe(200);
    await expect(
      page.getByText('Operação aprovada e registrada na sessão autenticada.')
    ).toBeVisible({ timeout: 10_000 });
    expect(
      (await listApprovals()).find((item) => item.id === secondId)?.status,
      'status approved no backend'
    ).toBe('approved');

    await expect.poll(pendingCount, { timeout: 10_000 }).toBe(pendingBefore);
    expect(pageErrors, 'erros JS em Aprovações').toEqual([]);
  });
});
