import http from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import {
  FRONTEND_URL,
  deleteAgentViaApi,
  ensureAgentViaApi,
  openFrontendApp,
} from './frontendServerAuth';

/**
 * Funções adicionais da aba Inteligência do frontend novo contra o backend
 * real: diretório de Agentes, editor (salvar/playground/rollback), Skills
 * (criar/filtrar/alternar/vincular/Ponytail/ECC/excluir), Conhecimento
 * (Documentos, Memória & RAG e Ontologia) e Loja (busca/filtros/configurar).
 *
 * A spec `frontend-server-intelligence.spec.ts` cobre o caminho principal de
 * criação/exclusão; esta cobre o restante das ações de cada página.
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

async function api(page: Page, method: string, path: string, data?: unknown) {
  return page.request.fetch(`${FRONTEND_URL}${path}`, {
    method,
    headers: {
      'x-csrf-token': await csrfToken(page),
      origin: FRONTEND_URL,
      'content-type': 'application/json',
    },
    data: data === undefined ? undefined : JSON.stringify(data),
  });
}

test.describe('Frontend novo → backend: funções da aba Inteligência', () => {
  test('Agentes: busca, abas, cota diária e atualização automática', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();
    const agentName = `Maestro E2E ${Date.now()}`;
    const ensured = await ensureAgentViaApi(page, {
      role: `e2e_maestro_${Date.now()}`,
      proper_name: agentName,
      name: agentName,
      mission: 'Agente criado pelo teste do diretório.',
    });

    try {
      const agentsResponse = waitForApi(page, 'GET', '/api/v1/agents');
      const quotaResponse = waitForApi(page, 'GET', '/api/v1/usage/quotas');
      await sidebar.getByRole('button', { name: 'Agentes', exact: true }).click();
      expect((await agentsResponse).status(), 'GET /agents').toBe(200);
      expect((await quotaResponse).status(), 'GET /usage/quotas').toBe(200);

      await expect(page.getByText(/agentes? ativos?/)).toBeVisible({ timeout: 15_000 });
      await expect(
        page.getByRole('progressbar', { name: 'Uso da cota diária de requisições' })
      ).toBeVisible();
      await expect(page.getByText(/\d+ \/ \d+ requisições/)).toBeVisible();

      // Busca filtra o diretório e mostra o estado vazio quando não há resultado.
      const search = page.getByLabel('Buscar agentes');
      await search.fill('zzz-agente-inexistente-e2e');
      await expect(page.getByText('Nenhum agente corresponde aos filtros')).toBeVisible({
        timeout: 10_000,
      });
      await search.fill(agentName);
      await expect(
        page.getByRole('heading', { name: agentName, exact: true }).first()
      ).toBeVisible();
      await search.fill('');

      // Abas do diretório: o agente criado é customizado e só aparece em Meus
      // Agentes/Todos, não na aba de Modelos.
      await page.getByRole('tab', { name: 'Meus Agentes', exact: true }).click();
      await expect(
        page.getByRole('tab', { name: 'Meus Agentes', exact: true })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(
        page.getByRole('heading', { name: agentName, exact: true }).first()
      ).toBeVisible();
      await page.getByRole('tab', { name: 'Modelos', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: agentName, exact: true })
      ).toHaveCount(0);
      await page.getByRole('tab', { name: 'Todos', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: agentName, exact: true }).first()
      ).toBeVisible();

      // Switch "Atualizações Automáticas" alterna estado local.
      const autoSwitch = page.getByRole('switch').first();
      await expect(autoSwitch).toHaveAttribute('aria-checked', 'true');
      await autoSwitch.click();
      await expect(autoSwitch).toHaveAttribute('aria-checked', 'false');
      await autoSwitch.click();
      await expect(autoSwitch).toHaveAttribute('aria-checked', 'true');

      // Compartilhamento com a equipe fica desabilitado no modo single-user.
      const shareSwitch = page.getByRole('switch', { name: /Compartilhar com a equipe/ });
      await expect(shareSwitch).toBeDisabled();
      await expect(page.getByText('Indisponível no modo single-user.')).toBeVisible();

      expect(pageErrors, 'erros JS em Agentes').toEqual([]);
    } finally {
      if (ensured.created) await deleteAgentViaApi(page, ensured.role);
    }
  });

  test('Editar Agente: salva configuração, executa o playground e restaura versão', async ({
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
    let role = '';
    await ensureAgentViaApi(page, {
      role: 'calmon_master',
      proper_name: 'Maestro',
      name: 'Maestro',
      mission: 'Orquestrador do hub.',
    });

    try {
      await sidebar.getByRole('button', { name: 'Agentes', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Criar Agente' })).toBeVisible({
        timeout: 15_000,
      });
      const initialDetail = waitForApi(page, 'GET', /^\/api\/v1\/agents\/[^/]+$/);
      await page.getByRole('button', { name: 'Criar Agente' }).click();
      await initialDetail;

      const agentName = `E2E Editor ${Date.now()}`;
      await page.getByRole('button', { name: 'Novo', exact: true }).click();
      const createDialog = page.getByRole('dialog');
      await createDialog.getByLabel('Nome do agente').fill(agentName);
      await createDialog.getByLabel('Missão / especialidade').fill('Especialista criado pelo e2e.');
      const createResponse = waitForApi(page, 'POST', '/api/v1/agents');
      await createDialog.getByRole('button', { name: 'Criar agente' }).click();
      const created = await createResponse;
      expect(created.status(), 'POST /agents').toBe(201);
      role = ((await created.json()) as { role: string }).role;
      await expect(page.getByLabel('Agente em edição')).toHaveValue(role);
      await expect(page.getByRole('heading', { name: agentName })).toBeVisible({
        timeout: 15_000,
      });

      // Edita o nome e salva pelo botão do editor.
      const updatedName = `${agentName} atualizado`;
      await page.getByLabel('Nome do Agente').fill(updatedName);
      const saveResponse = waitForApi(page, 'PUT', `/api/v1/agents/${role}/config`);
      await page.getByRole('button', { name: 'Salvar Alterações' }).click();
      expect((await saveResponse).status(), 'PUT /agents/:role/config').toBe(200);
      await expect(page.getByText(/Alterações salvas \(versão/)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('heading', { name: updatedName })).toBeVisible();

      // Playground: inferência real pelo runtime Rust (Axum + NVIDIA).
      const playground = page
        .locator('div.rounded-2xl')
        .filter({
          has: page.getByRole('heading', { name: 'Playground do Agente', exact: true }),
        })
        .last();
      await playground.getByLabel('Prompt do playground').fill('Responda apenas: ok');
      const playgroundResponse = waitForApi(
        page,
        'POST',
        `/api/v1/agents/${role}/playground`
      );
      await playground.getByRole('button', { name: 'Executar', exact: true }).click();
      const pg = await playgroundResponse;
      expect(pg.status(), 'POST /agents/:role/playground').toBe(200);
      const pgBody = (await pg.json()) as { response?: string; model_used?: string };
      expect(String(pgBody.response || '').trim().length).toBeGreaterThan(0);
      await expect(playground.locator('p.whitespace-pre-wrap').first()).toContainText(
        String(pgBody.response || '').trim().slice(0, 20)
      );
      await expect(playground.getByText(/• \d+ms/)).toBeVisible();

      // Versões do Agente: há histórico e o rollback funciona.
      const versionsCard = page
        .locator('div.rounded-2xl')
        .filter({ has: page.getByRole('heading', { name: 'Versões do Agente', exact: true }) })
        .last();
      const restoreButton = versionsCard.getByRole('button', { name: 'Restaurar' }).first();
      await expect(restoreButton).toBeVisible({ timeout: 15_000 });
      page.once('dialog', (dialog) => void dialog.accept());
      const rollbackResponse = waitForApi(page, 'POST', `/api/v1/agents/${role}/rollback`);
      await restoreButton.click();
      expect((await rollbackResponse).status(), 'POST /agents/:role/rollback').toBe(200);
      await expect(page.getByText(/Rollback para v\d+ concluído/)).toBeVisible({
        timeout: 15_000,
      });

      // Exclui o especialista criado (limpeza pela UI).
      const deleteResponse = waitForApi(page, 'DELETE', `/api/v1/agents/${role}`);
      await page.getByRole('button', { name: 'Excluir agente' }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Excluir', exact: true })
        .click();
      expect((await deleteResponse).status(), 'DELETE /agents/:role').toBe(200);
      await expect(page.getByLabel('Agente em edição')).not.toHaveValue(role);
      role = '';

      expect(pageErrors, 'erros JS no editor de agente').toEqual([]);
    } finally {
      if (role) {
        await api(page, 'DELETE', `/api/v1/agents/${role}`).catch(() => undefined);
      }
    }
  });

  test('Skills: cria, detalha, alterna, vincula agentes, filtra, salva Ponytail, importa ECC e exclui', async ({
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
    const createdIds: string[] = [];
    let originalPonytail = '';
    await ensureAgentViaApi(page, {
      role: 'calmon_master',
      proper_name: 'Maestro',
      name: 'Maestro',
      mission: 'Orquestrador do hub.',
    });
    const ensuredKira = await ensureAgentViaApi(page, {
      role: 'sentinel_security',
      proper_name: 'Kira',
      name: 'Kira',
      mission: 'Sentinela de segurança.',
    });

    try {
      const skillsResponse = waitForApi(page, 'GET', '/api/v1/skills');
      const ponytailResponse = waitForApi(page, 'GET', '/api/v1/skills/ponytail');
      await sidebar.getByRole('button', { name: 'Skills', exact: true }).click();
      expect((await skillsResponse).status(), 'GET /skills').toBe(200);
      expect((await ponytailResponse).status(), 'GET /skills/ponytail').toBe(200);

      // Cria uma habilidade pelo modal (incluindo agente vinculado na criação).
      const skillName = `E2E Habilidade ${Date.now()}`;
      await page.getByRole('button', { name: 'Nova habilidade' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Nome', { exact: true }).fill(skillName);
      await dialog.getByLabel('Domínio').fill('e2e');
      await dialog.getByLabel('Descrição').fill('Habilidade criada pelo e2e.');
      await dialog.getByLabel('Instruções').fill('Use apenas para teste e2e.');
      await dialog.getByRole('button', { name: 'Maestro', exact: true }).click();
      const createResponse = waitForApi(page, 'POST', '/api/v1/skills/create');
      await dialog.getByRole('button', { name: 'Criar habilidade' }).click();
      const created = await createResponse;
      expect(created.status(), 'POST /skills/create').toBe(201);
      const skillId = ((await created.json()) as { id: string }).id;
      createdIds.push(skillId);
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(skillName, { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });

      const skillCard = () =>
        page
          .getByText(skillName, { exact: true })
          .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
      await expect(skillCard().getByText('ativa', { exact: true }).first()).toBeVisible();

      // Detalhes da habilidade.
      await skillCard().getByRole('button', { name: 'Detalhes', exact: true }).click();
      await expect(
        skillCard().getByText('Ferramentas permitidas: read_file')
      ).toBeVisible();
      await expect(
        skillCard().getByRole('button', { name: 'Ocultar detalhes', exact: true })
      ).toBeVisible();

      // Alterna ativação (desativa e reativa).
      const toggle = page.getByRole('switch', { name: `Habilidade ${skillName} ativa` });
      let toggleResponse = waitForApi(page, 'POST', `/api/v1/skills/${skillId}/toggle`);
      await toggle.click();
      expect((await toggleResponse).status(), 'POST /skills/:id/toggle').toBe(200);
      await expect(skillCard().getByText('inativa', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });
      toggleResponse = waitForApi(page, 'POST', `/api/v1/skills/${skillId}/toggle`);
      await toggle.click();
      expect((await toggleResponse).status(), 'POST /skills/:id/toggle').toBe(200);
      await expect(skillCard().getByText('ativa', { exact: true }).first()).toBeVisible();

      // Vincula a agente Kira (sentinel_security).
      await skillCard().getByRole('button', { name: 'Agentes', exact: true }).click();
      await expect(skillCard().getByText('Vincular a agentes')).toBeVisible();
      await skillCard().getByRole('button', { name: 'Kira', exact: true }).click();
      const assignResponse = waitForApi(page, 'POST', `/api/v1/skills/${skillId}/assign-agents`);
      await skillCard().getByRole('button', { name: 'Salvar vínculos' }).click();
      expect((await assignResponse).status(), 'POST /skills/:id/assign-agents').toBe(200);
      await expect(skillCard().getByText('Kira', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });

      // Filtros: busca, domínio, status e agente.
      const search = page.getByLabel('Buscar habilidades');
      await search.fill('zzz-skill-inexistente-e2e');
      await expect(page.getByText('Nenhuma habilidade com esses filtros')).toBeVisible({
        timeout: 10_000,
      });
      await search.fill(skillName);
      await expect(page.getByText(skillName, { exact: true }).first()).toBeVisible();
      await search.fill('');

      const domainFilter = page.getByLabel('Filtrar por domínio');
      await domainFilter.selectOption('e2e');
      await expect(page.getByText(skillName, { exact: true }).first()).toBeVisible();
      await domainFilter.selectOption('all');

      const statusFilter = page.getByLabel('Filtrar por status');
      await statusFilter.selectOption('inactive');
      await expect(page.getByText(skillName, { exact: true })).toHaveCount(0);
      await statusFilter.selectOption('all');

      const agentFilter = page.getByLabel('Filtrar por agente');
      await agentFilter.selectOption('sentinel_security');
      await expect(page.getByText(skillName, { exact: true }).first()).toBeVisible();
      await agentFilter.selectOption('all');

      // Política Ponytail: salva, recarrega do backend e restaura o valor original.
      const ponytailSelect = page.locator('#ponytail-level');
      originalPonytail = await ponytailSelect.inputValue();
      const otherLevel = originalPonytail === 'lite' ? 'ultra' : 'lite';
      await ponytailSelect.selectOption(otherLevel);
      const ponytailSave = waitForApi(page, 'POST', '/api/v1/skills/ponytail');
      await page.getByRole('button', { name: 'Salvar política' }).click();
      expect((await ponytailSave).status(), 'POST /skills/ponytail').toBe(200);
      await expect(page.getByText('Política Ponytail atualizada.')).toBeVisible({
        timeout: 15_000,
      });
      const reloadCatalog = waitForApi(page, 'GET', '/api/v1/skills');
      await page.getByRole('button', { name: 'Atualizar catálogo de habilidades' }).click();
      expect((await reloadCatalog).status(), 'GET /skills (Atualizar)').toBe(200);
      await expect(ponytailSelect).toHaveValue(otherLevel);
      await ponytailSelect.selectOption(originalPonytail);
      const ponytailRestore = waitForApi(page, 'POST', '/api/v1/skills/ponytail');
      await page.getByRole('button', { name: 'Salvar política' }).click();
      expect((await ponytailRestore).status(), 'POST /skills/ponytail (restaurar)').toBe(200);

      // Importa uma habilidade ECC Markdown.
      await page.getByRole('button', { name: 'Nova habilidade' }).click();
      const eccDialog = page.getByRole('dialog');
      await eccDialog.getByRole('button', { name: 'Importar', exact: true }).click();
      const eccName = `E2E ECC ${Date.now()}`;
      await eccDialog.getByLabel('Markdown ECC').fill(
        `---\nname: ${eccName}\nlicense: MIT\ndomain: e2e\ndescription: Importada no e2e\n---\nInstruções da habilidade ECC.`
      );
      const eccResponse = waitForApi(page, 'POST', '/api/v1/skills/import-ecc');
      await eccDialog.getByRole('button', { name: 'Importar ECC' }).click();
      const eccCreated = await eccResponse;
      expect(eccCreated.status(), 'POST /skills/import-ecc').toBe(201);
      const eccId = ((await eccCreated.json()) as { skill: { id: string } }).skill.id;
      createdIds.push(eccId);
      await expect(eccDialog).toHaveCount(0);
      await expect(page.getByText(eccName, { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });

      // Exclui a primeira habilidade pela UI.
      await skillCard().getByRole('button', { name: 'Excluir', exact: true }).click();
      const deleteResponse = waitForApi(page, 'DELETE', `/api/v1/skills/${skillId}`);
      await skillCard().getByRole('button', { name: 'Confirmar exclusão' }).click();
      expect((await deleteResponse).status(), 'DELETE /skills/:id').toBe(200);
      await expect(page.getByText(skillName, { exact: true })).toHaveCount(0, {
        timeout: 15_000,
      });
      createdIds.splice(createdIds.indexOf(skillId), 1);

      expect(pageErrors, 'erros JS em Skills').toEqual([]);
    } finally {
      if (originalPonytail) {
        await api(page, 'POST', '/api/v1/skills/ponytail', {
          level: originalPonytail,
        }).catch(() => undefined);
      }
      for (const id of createdIds) {
        await api(page, 'DELETE', `/api/v1/skills/${id}`).catch(() => undefined);
      }
      if (ensuredKira.created) await deleteAgentViaApi(page, ensuredKira.role);
    }
  });

  test('Conhecimento › Documentos e Ontologia (offline e com sidecar)', async ({ page }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sidebar = page.locator('aside').first();

    const docsResponse = waitForApi(page, 'GET', '/api/v1/knowledge/documents');
    await sidebar.getByRole('button', { name: 'Conhecimento', exact: true }).click();
    expect((await docsResponse).status(), 'GET /knowledge/documents').toBe(200);
    await expect(page.getByRole('tab', { name: 'Documentos', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    // Documentos reais da API + busca + abas.
    const docs = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/knowledge/documents`)
    ).json()) as Array<{ name: string; category?: string }>;
    expect(docs.length, 'documentos indexados').toBeGreaterThan(0);
    const firstDoc = docs[0];

    const search = page.getByLabel('Buscar na base de conhecimento');
    await search.fill('zzz-doc-inexistente-e2e');
    await expect(
      page.getByText('Nenhum documento corresponde à busca ou aos filtros.')
    ).toBeVisible({ timeout: 10_000 });
    await search.fill(firstDoc.name);
    await expect(page.getByText(firstDoc.name, { exact: true }).first()).toBeVisible();
    await search.fill('');

    for (const tab of ['Manuais', 'Políticas', 'Arquivos']) {
      const tabButton = page
        .locator('button[aria-pressed]')
        .filter({ hasText: new RegExp(`^${tab}$`) })
        .first();
      await tabButton.click();
      await expect(tabButton).toHaveAttribute('aria-pressed', 'true');
    }
    const allDocsTab = page
      .locator('button[aria-pressed]')
      .filter({ hasText: /^Todos$/ })
      .first();
    await allDocsTab.click();
    await expect(allDocsTab).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('heading', { name: 'Fontes Conectadas' })).toBeVisible();

    // ---- Ontologia ----
    let statusResponse = waitForApi(page, 'GET', '/api/v1/ontology/status');
    await page.getByRole('tab', { name: 'Ontologia', exact: true }).click();
    expect((await statusResponse).status(), 'GET /ontology/status').toBe(200);

    const offline = await page
      .getByText('Offline', { exact: true })
      .first()
      .isVisible()
      .catch(() => false);
    if (offline) {
      await expect(page.getByRole('button', { name: 'Extrair ontologia' })).toBeDisabled();
      await expect(page.getByText('Sidecar offline')).toBeVisible();
    }

    // Sidecar do Ontology Anything simulado na porta padrão (protocolo HTTP real).
    const fakeSidecar = http.createServer((req, res) => {
      if (req.method === 'POST' && String(req.url || '').startsWith('/v1/ontology/extract')) {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              entities: [{ name: 'Ana' }, { name: 'Calmon' }],
              relations: [{ source: 'Ana', relation: 'TRABALHA_EM', target: 'Calmon' }],
            })
          );
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        fakeSidecar.once('error', reject);
        fakeSidecar.listen(8080, '127.0.0.1', () => resolve());
      });

      statusResponse = waitForApi(page, 'GET', '/api/v1/ontology/status');
      await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
      expect((await statusResponse).status(), 'GET /ontology/status (online)').toBe(200);
      await expect(page.getByText('Online', { exact: true })).toBeVisible({ timeout: 15_000 });

      // Entrada por arquivo mostra o chip e pode ser removida.
      await page.locator('input[type="file"]').setInputFiles({
        name: 'nota-e2e.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Ana trabalha na Calmon.'),
      });
      await expect(page.getByText('nota-e2e.txt')).toBeVisible();
      await page.getByRole('button', { name: 'Remover arquivo' }).click();
      await expect(page.getByText('nota-e2e.txt')).toHaveCount(0);

      // Extração por texto → resultado defensivo + JSON bruto.
      await page
        .getByLabel('Texto para extrair ontologia')
        .fill('Ana trabalha na Calmon.');
      const extractResponse = waitForApi(page, 'POST', '/api/v1/ontology/extract');
      await page.getByRole('button', { name: 'Extrair ontologia' }).click();
      expect((await extractResponse).status(), 'POST /ontology/extract').toBe(200);
      await expect(page.getByText('Entidades (2)')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Relações (1)')).toBeVisible();
      await expect(page.getByText('Ana → TRABALHA_EM → Calmon')).toBeVisible();
      await expect(page.getByText('JSON bruto')).toBeVisible();
    } finally {
      await new Promise<void>((resolve) => fakeSidecar.close(() => resolve()));
    }

    expect(pageErrors, 'erros JS em Conhecimento').toEqual([]);
  });

  test('Conhecimento › Memória & RAG: CRUD completo, filtros, RAG, auto-destilação e destilar', async ({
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
    const createdIds: string[] = [];
    let originalAutoDistill: boolean | null = null;

    try {
      const memoriesResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await sidebar.getByRole('button', { name: 'Conhecimento', exact: true }).click();
      await page.getByRole('tab', { name: 'Memória & RAG', exact: true }).click();
      expect((await memoriesResponse).status(), 'GET /brain/memories').toBe(200);
      await expect(page.getByText('Memórias no Cérebro')).toBeVisible();

      // Cria memória fixada na camada Por Agente.
      const title = `E2E Memória ${Date.now()}`;
      await page.getByRole('button', { name: 'Nova Memória' }).click();
      const editor = page.getByRole('dialog');
      await editor.getByLabel('Título').fill(title);
      await editor
        .getByLabel('Conteúdo')
        .fill('Conteúdo criado pelo teste automatizado da Memória & RAG.');
      await editor.getByLabel('Camada').selectOption('agent');
      await editor.getByLabel('Tags').fill('e2e, probe');
      await editor.getByRole('switch', { name: 'Fixar memória no topo' }).click();
      const createResponse = waitForApi(page, 'POST', '/api/v1/brain/memories');
      await editor.getByRole('button', { name: 'Adicionar memória' }).click();
      const created = await createResponse;
      expect(created.status(), 'POST /brain/memories').toBe(201);
      const memoryId = ((await created.json()) as { id: string }).id;
      createdIds.push(memoryId);
      await expect(editor).toHaveCount(0);
      const row = page.locator('li').filter({ hasText: title }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row.getByRole('img', { name: 'Fixada' })).toBeVisible();

      // Desafixa e fixa de novo.
      let pinResponse = waitForApi(page, 'PUT', `/api/v1/brain/memories/${memoryId}`);
      await page.getByRole('button', { name: `Desafixar ${title}` }).click();
      expect((await pinResponse).status(), 'PUT /brain/memories/:id (desafixar)').toBe(200);
      await expect(
        page.getByRole('button', { name: `Fixar ${title}`, exact: true })
      ).toBeVisible({ timeout: 15_000 });
      pinResponse = waitForApi(page, 'PUT', `/api/v1/brain/memories/${memoryId}`);
      await page.getByRole('button', { name: `Fixar ${title}`, exact: true }).click();
      expect((await pinResponse).status(), 'PUT /brain/memories/:id (fixar)').toBe(200);
      await expect(
        page.getByRole('button', { name: `Desafixar ${title}`, exact: true })
      ).toBeVisible({ timeout: 15_000 });

      // Edita o título pelo modal de edição.
      const editedTitle = `${title} editada`;
      await page.getByRole('button', { name: `Editar ${title}` }).click();
      const editDialog = page.getByRole('dialog');
      await editDialog.getByLabel('Título').fill(editedTitle);
      const editResponse = waitForApi(page, 'PUT', `/api/v1/brain/memories/${memoryId}`);
      await editDialog.getByRole('button', { name: 'Salvar alterações' }).click();
      expect((await editResponse).status(), 'PUT /brain/memories/:id (editar)').toBe(200);
      await expect(
        page.locator('li').filter({ hasText: editedTitle }).first()
      ).toBeVisible({ timeout: 15_000 });

      // Busca por texto (debounce → GET /brain/memories?q=...).
      const search = page.getByLabel('Buscar memórias');
      const searchResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await search.fill('E2E Memória');
      expect((await searchResponse).status(), 'GET /brain/memories?q').toBe(200);
      await expect(
        page.locator('li').filter({ hasText: editedTitle }).first()
      ).toBeVisible({ timeout: 15_000 });
      const clearResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await search.fill('');
      await clearResponse;

      // Filtro por camada (Por Agente) e por fixadas.
      let filterResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await page.getByRole('button', { name: /^Por Agente/ }).click();
      expect((await filterResponse).status(), 'GET /brain/memories?layer=agent').toBe(200);
      await expect(
        page.locator('li').filter({ hasText: editedTitle }).first()
      ).toBeVisible({ timeout: 15_000 });
      filterResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await page.getByRole('button', { name: /^Por Agente/ }).click();
      await filterResponse;

      filterResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await page.getByRole('button', { name: 'Fixadas', exact: true }).click();
      expect((await filterResponse).status(), 'GET /brain/memories?pinned_only').toBe(200);
      await expect(
        page.locator('li').filter({ hasText: editedTitle }).first()
      ).toBeVisible({ timeout: 15_000 });
      filterResponse = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await page.getByRole('button', { name: 'Fixadas', exact: true }).click();
      await filterResponse;

      // Botão Atualizar recarrega memórias e documentos.
      const refreshMemories = waitForApi(page, 'GET', '/api/v1/brain/memories');
      await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
      expect((await refreshMemories).status(), 'GET /brain/memories (Atualizar)').toBe(200);

      // Auto-destilação: alterna e restaura.
      const autoSwitch = page.getByRole('switch', { name: 'Auto-destilação de memórias' });
      originalAutoDistill = (await autoSwitch.getAttribute('aria-checked')) === 'true';
      let settingsResponse = waitForApi(page, 'PUT', '/api/v1/brain/settings');
      await autoSwitch.click();
      expect((await settingsResponse).status(), 'PUT /brain/settings').toBe(200);
      await expect(autoSwitch).toHaveAttribute(
        'aria-checked',
        String(!originalAutoDistill)
      );
      settingsResponse = waitForApi(page, 'PUT', '/api/v1/brain/settings');
      await autoSwitch.click();
      expect((await settingsResponse).status(), 'PUT /brain/settings (restaurar)').toBe(200);
      await expect(autoSwitch).toHaveAttribute('aria-checked', String(originalAutoDistill));

      // Recuperação semântica (RAG) sobre os documentos indexados.
      const ragResponse = waitForApi(page, 'POST', '/api/v1/knowledge/rag/query');
      await page.getByLabel('Consulta de recuperação').fill('Calmon');
      await page.getByRole('button', { name: 'Buscar', exact: true }).click();
      expect((await ragResponse).status(), 'POST /knowledge/rag/query').toBe(200);
      await expect(page.getByText(/Resultados de Recuperação \(/)).toBeVisible({
        timeout: 15_000,
      });

      // Destilar conversa cria uma memória real (removida no final).
      await page.getByRole('button', { name: 'Destilar', exact: true }).click();
      const distillDialog = page.getByRole('dialog');
      await distillDialog.getByLabel('Pergunta / contexto').fill('Pergunta E2E de destilação');
      await distillDialog.getByLabel('Resposta').fill('Resposta E2E de destilação.');
      const distillResponse = waitForApi(page, 'POST', '/api/v1/brain/distill');
      await distillDialog.getByRole('button', { name: 'Destilar memória' }).click();
      const distilled = await distillResponse;
      expect(distilled.status(), 'POST /brain/distill').toBe(201);
      const distilledMemory = (await distilled.json()) as { id: string; title: string };
      createdIds.push(distilledMemory.id);
      await expect(distillDialog).toHaveCount(0);
      await expect(
        page.getByText(distilledMemory.title, { exact: true }).first()
      ).toBeVisible({ timeout: 15_000 });

      // Exclui a memória editada pela UI.
      await page.getByRole('button', { name: `Excluir ${editedTitle}` }).click();
      const deleteDialog = page.getByRole('dialog');
      await expect(deleteDialog.getByText('Esquecer memória?')).toBeVisible();
      const deleteResponse = waitForApi(
        page,
        'DELETE',
        `/api/v1/brain/memories/${memoryId}`
      );
      await deleteDialog.getByRole('button', { name: 'Esquecer' }).click();
      expect((await deleteResponse).status(), 'DELETE /brain/memories/:id').toBe(200);
      await expect(page.getByText(editedTitle, { exact: true })).toHaveCount(0, {
        timeout: 15_000,
      });
      createdIds.splice(createdIds.indexOf(memoryId), 1);

      expect(pageErrors, 'erros JS em Memória & RAG').toEqual([]);
    } finally {
      if (originalAutoDistill !== null) {
        await api(page, 'PUT', '/api/v1/brain/settings', {
          auto_distill_enabled: originalAutoDistill,
        }).catch(() => undefined);
      }
      for (const id of createdIds) {
        await api(page, 'DELETE', `/api/v1/brain/memories/${id}`).catch(() => undefined);
      }
    }
  });

  test('Loja: busca, abas, filtro de situação e conectar/desconectar um conector', async ({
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
    let googleWasConnected = false;
    let googleRestoreTo = false;

    try {
      const store = (await (
        await page.request.get(`${FRONTEND_URL}/api/v1/integrations`)
      ).json()) as {
        connectors: Array<{ id: string; name: string; connected: boolean }>;
      };
      googleWasConnected = Boolean(
        store.connectors.find((item) => item.id === 'google')?.connected
      );
      googleRestoreTo = googleWasConnected;
      // O teste assume o Google disponível para conectar; se já estiver conectado,
      // desconecta antes e restaura o estado original no finally.
      if (googleWasConnected) {
        const reset = await api(page, 'PUT', '/api/v1/integrations/google', {
          connected: false,
        });
        expect(reset.status(), 'PUT /integrations/google (reset)').toBe(200);
        googleWasConnected = false;
      }

      const integrationsResponse = waitForApi(page, 'GET', '/api/v1/integrations');
      await sidebar.getByRole('button', { name: 'Loja & Integrações', exact: true }).click();
      expect((await integrationsResponse).status(), 'GET /integrations').toBe(200);
      await expect(page.getByRole('heading', { name: 'Loja Unificada' })).toBeVisible();

      // Busca filtra os conectores.
      const search = page.getByLabel('Buscar extensões');
      await search.fill('google');
      await expect(page.getByRole('button', { name: /^Google Apps/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^GitHub/ })).toHaveCount(0);
      await search.fill('');

      // Abas por categoria e Instalados.
      await expect(page.getByRole('button', { name: /^Todos \(/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Ativos \(/ })).toBeVisible();
      await page.getByRole('button', { name: /^Ativos \(/ }).click();
      await expect(
        page.getByRole('button', { name: /^Ativos \(/ })
      ).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: /^Todos \(/ }).click();

      // Filtro de situação: Disponíveis esconde conectores instalados.
      const statusFilter = page.getByLabel('Filtrar extensões por situação');
      await statusFilter.selectOption('Disponíveis');
      await expect(
        page.getByRole('button', { name: 'Instalar Google', exact: true })
      ).toBeVisible();
      await statusFilter.selectOption('Ativos');
      await expect(page.getByRole('button', { name: /^Instalar / })).toHaveCount(0);
      await statusFilter.selectOption('Todos');

      // Configure Google: conecta (se não estava) e desconecta (restaura o estado).
      if (!googleWasConnected) {
        await page.getByRole('button', { name: /^Google Apps/ }).click();
        const connectDialog = page.getByRole('dialog');
        const connectSwitch = connectDialog.getByRole('switch', { name: 'Extensão conectada' });
        await expect(connectSwitch).toHaveAttribute('aria-checked', 'false');
        await connectSwitch.click();
        await expect(connectSwitch).toHaveAttribute('aria-checked', 'true');
        const putResponse = waitForApi(page, 'PUT', '/api/v1/integrations/google');
        await connectDialog.getByRole('button', { name: 'Salvar', exact: true }).click();
        expect((await putResponse).status(), 'PUT /integrations/google').toBe(200);
        await expect(page.getByText('"Google" atualizado.')).toBeVisible({ timeout: 15_000 });
        await expect(connectDialog).toHaveCount(0);
      }

      // Busca isola o Google conectado; o titulo da linha abre a configuracao.
      await search.fill('google');
      await page.getByRole('button', { name: /^Google Apps/ }).click();
      const dialog = page.getByRole('dialog');
      const connectedSwitch = dialog.getByRole('switch', { name: 'Extensão conectada' });
      await expect(connectedSwitch).toHaveAttribute('aria-checked', 'true');
      await connectedSwitch.click();
      await expect(connectedSwitch).toHaveAttribute('aria-checked', 'false');
      const putResponse = waitForApi(page, 'PUT', '/api/v1/integrations/google');
      await dialog.getByRole('button', { name: 'Salvar', exact: true }).click();
      expect((await putResponse).status(), 'PUT /integrations/google (desconectar)').toBe(200);
      await expect(page.getByText('"Google" atualizado.')).toBeVisible({ timeout: 15_000 });
      await expect(
        page.getByRole('button', { name: 'Instalar Google', exact: true })
      ).toBeVisible({ timeout: 15_000 });

      expect(pageErrors, 'erros JS na Loja').toEqual([]);
    } finally {
      await api(page, 'PUT', '/api/v1/integrations/google', {
        connected: googleRestoreTo,
      }).catch(() => undefined);
    }
  });
});
