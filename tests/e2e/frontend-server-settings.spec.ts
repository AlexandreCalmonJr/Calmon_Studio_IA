import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  FRONTEND_URL,
  deleteAgentViaApi,
  ensureAgentViaApi,
  openFrontendApp,
} from './frontendServerAuth';

/**
 * Aba Configurações do frontend novo contra o backend real: todas as 25
 * seções da navegação lateral, chamadas de API esperadas e as interações
 * principais (preferências locais, perfil no backend, cofre de chaves,
 * segurança, integrações/webhooks e armazenamento/backups).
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

async function openSettings(page: Page) {
  const sidebar = page.locator('aside').first();
  await sidebar.getByRole('button', { name: 'Configurações', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Seções de configurações' });
  await expect(nav).toBeVisible({ timeout: 15_000 });
  return nav;
}

async function openSection(page: Page, nav: ReturnType<Page['getByRole']>, name: string) {
  const button = nav.getByRole('button', { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'true');
  return button;
}

function readLocalJson(page: Page, key: string) {
  return page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  }, key);
}

const SECTIONS: Array<{
  name: string;
  apis: Array<[string, string]>;
  marker: string;
}> = [
  { name: 'Geral', apis: [], marker: 'Aparência & Idioma' },
  {
    name: 'Perfil & Conta',
    apis: [
      ['GET', '/api/v1/auth/me'],
      ['GET', '/api/v1/user/profile'],
    ],
    marker: 'Conta & Sessão',
  },
  { name: 'Preferências', apis: [], marker: 'Rolagem automática' },
  { name: 'Atalhos & Comandos', apis: [], marker: 'Restaurar Padrão' },
  {
    name: 'Assistente & Live',
    apis: [['GET', '/api/v1/voice/engines']],
    marker: 'Motores de voz e modelos locais',
  },
  {
    name: 'Agentes & API',
    apis: [
      ['GET', '/api/v1/agents'],
      ['GET', '/api/v1/auth/me'],
    ],
    marker: 'Especialistas instalados',
  },
  {
    name: 'Hardware & Modelos',
    apis: [
      ['GET', '/api/v1/models'],
      ['GET', '/api/v1/models/hardware'],
      ['GET', '/api/v1/system/resources'],
    ],
    marker: 'Modelos Locais',
  },
  {
    name: 'Chaves & Provedores',
    apis: [['GET', '/api/v1/models/vault']],
    marker: 'Chaves configuradas',
  },
  {
    name: 'Planos & Faturamento',
    apis: [
      ['GET', '/api/v1/system/inference-telemetry'],
      ['GET', '/api/v1/models/hybrid-config'],
    ],
    marker: 'Uso & custos',
  },
  {
    name: 'Segurança',
    apis: [
      ['GET', '/api/v1/security/cyber-shield-status'],
      ['GET', '/api/v1/security/sentinel'],
      ['GET', '/api/v1/auth/local-security'],
      ['GET', '/api/v1/auth/me'],
    ],
    marker: 'Cyber Shield',
  },
  { name: 'Permissões & Privacidade', apis: [], marker: 'Matriz de Permissões por Agente (Sandbox)' },
  {
    name: 'Uso do computador',
    apis: [
      ['GET', '/api/v1/security/permissions-matrix'],
      ['GET', '/api/v1/auth/me'],
    ],
    marker: 'Uso do computador',
  },
  { name: 'Canais de Notificação', apis: [], marker: 'Permissão do navegador' },
  {
    name: 'Notificações & Alertas',
    apis: [['GET', '/api/v1/assistant/notifications']],
    marker: 'Apenas não lidas',
  },
  {
    name: 'Armazenamento & Backups',
    apis: [
      ['GET', '/api/v1/brain/info'],
      ['GET', '/api/v1/brain/schema'],
      ['GET', '/api/v1/system/resources'],
    ],
    marker: 'Uso de armazenamento',
  },
  { name: 'Auditoria & Logs', apis: [], marker: 'Exportar CSV' },
  {
    name: 'Monitoramento',
    apis: [
      ['GET', '/api/v1/system/health'],
      ['GET', '/api/v1/system/resources'],
      ['GET', '/api/v1/system/sidecar'],
    ],
    marker: 'Saúde do servidor',
  },
  {
    name: 'Relatórios & Métricas',
    apis: [
      ['GET', '/api/v1/system/inference-telemetry'],
      ['GET', '/api/v1/usage/quotas'],
      ['GET', '/api/v1/system/resources'],
    ],
    marker: 'Consumo de Tokens Locais',
  },
  {
    name: 'Agendador & Automações',
    apis: [['GET', '/api/v1/brain/scheduler/jobs']],
    marker: 'Novo Agendamento',
  },
  { name: 'Celular & Mobile', apis: [], marker: 'Parear o celular' },
  {
    name: 'Servidor & Cérebro',
    apis: [
      ['GET', '/api/v1/system/health'],
      ['GET', '/api/v1/system/resources'],
      ['GET', '/api/v1/system/sidecar'],
      ['GET', '/api/v1/system/onboarding'],
    ],
    marker: 'Onboarding',
  },
  { name: 'Arquitetura', apis: [], marker: 'Arquitetura do projeto' },
  {
    name: 'Sobre & Atualizações',
    apis: [['GET', '/api/v1/system/update-check']],
    marker: 'Sobre o Calmon Studio',
  },
];

test.describe('Frontend novo → backend: aba Configurações', () => {
  test('todas as seções carregam com os dados do backend e sem erro JS', async ({ page }) => {
    test.setTimeout(240_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const nav = await openSettings(page);

    for (const section of SECTIONS) {
      const pending = section.apis.map(([method, path]) => waitForApi(page, method, path));
      await openSection(page, nav, section.name);
      const responses = await Promise.all(pending);
      responses.forEach((response, index) => {
        expect(
          response.status(),
          `${section.name} → ${section.apis[index][0]} ${section.apis[index][1]}`
        ).toBe(200);
      });
      await expect(
        page.locator('main').getByText(section.marker, { exact: false }).first(),
        `marcador da seção ${section.name}`
      ).toBeVisible({ timeout: 20_000 });
    }

    expect(pageErrors, 'erros JS nas Configurações').toEqual([]);
  });

  test('Geral, Preferências e Assistente & Live persistem preferências locais', async ({ page }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const nav = await openSettings(page);

    // Geral → altera preferências e confere o localStorage.
    await page.locator('#general-language').selectOption('English (US)');
    await page.getByRole('button', { name: 'Compacto', exact: true }).click();
    await page.locator('#general-font').selectOption('Compacto (13px)');
    await page.getByRole('button', { name: 'Interativo', exact: true }).click();
    await page
      .getByRole('switch', { name: 'Armazenar histórico e artefatos de projetos' })
      .click();
    await page.locator('#general-assistant-name').fill('Calmon E2E');
    let stored = await readLocalJson(page, 'calmon_new_ui_general');
    expect(stored).toMatchObject({
      language: 'English (US)',
      density: 'Compacto',
      fontSize: 'Compacto (13px)',
      execMode: 'Interativo',
      storeHistory: false,
      assistantName: 'Calmon E2E',
    });

    // Recarrega a página e confirma que persistiu.
    await page.reload();
    await expect(page.locator('aside').first()).toBeVisible({ timeout: 15_000 });
    const navAfterReload = await openSettings(page);
    await expect(page.locator('#general-language')).toHaveValue('English (US)');
    await expect(page.getByRole('button', { name: 'Compacto', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.locator('#general-font')).toHaveValue('Compacto (13px)');
    await expect(page.locator('#general-assistant-name')).toHaveValue('Calmon E2E');

    // Preferências → liga "Mostrar raciocínio" e confere persistência.
    await openSection(page, navAfterReload, 'Preferências');
    const reasoning = page.getByRole('switch', { name: 'Mostrar raciocínio' });
    await expect(reasoning).toHaveAttribute('aria-checked', 'false');
    await reasoning.click();
    await expect(reasoning).toHaveAttribute('aria-checked', 'true');
    stored = await readLocalJson(page, 'calmon_new_ui_preferences');
    expect(stored?.showReasoning).toBe(true);

    // Assistente & Live → motores reais do worker Python (Kokoro online) + prefs locais.
    const enginesResponse = waitForApi(page, 'GET', '/api/v1/voice/engines');
    await openSection(page, navAfterReload, 'Assistente & Live');
    expect((await enginesResponse).status(), 'GET /voice/engines').toBe(200);
    await expect(page.getByText('kokoro_local: online')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Kokoro-82M PT-BR (ONNX Apache 2.0)')).toBeVisible();
    const speakSwitch = page.getByRole('switch', { name: 'Ler respostas em voz alta' });
    const beforeSpeak = await speakSwitch.getAttribute('aria-checked');
    await speakSwitch.click();
    await expect(speakSwitch).toHaveAttribute('aria-checked', String(beforeSpeak !== 'true'));
    stored = await readLocalJson(page, 'calmon_new_ui_assistant_live');
    expect(stored?.speakReplies).toBe(beforeSpeak !== 'true');
    await page.getByLabel('Pausa para fim de fala').selectOption('800');
    stored = await readLocalJson(page, 'calmon_new_ui_assistant_live');
    expect(stored?.vadPauseMs).toBe('800');

    // Voz do assistente: a escolha persiste e o TTS real devolve áudio PT-BR
    // (a voz define o idioma no Kokoro; sem voz o padrão é pf_dora).
    await page.getByLabel('Voz do assistente').selectOption('pf_dora');
    stored = await readLocalJson(page, 'calmon_new_ui_assistant_live');
    expect(stored?.voiceId).toBe('pf_dora');
    const tts = await page.evaluate(async () => {
      const csrf =
        document.cookie
          .split('; ')
          .find((part) => part.startsWith('calmon_csrf='))
          ?.split('=')[1] ?? '';
      const synthesize = async (body: Record<string, unknown>) => {
        const res = await fetch('/api/v1/voice/tts', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': decodeURIComponent(csrf),
          },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as {
          audioBase64?: string | null;
          audio_base64?: string | null;
          provider?: string;
        };
        return {
          status: res.status,
          provider: String(data.provider || ''),
          length: String(data.audioBase64 || data.audio_base64 || '').length,
        };
      };
      return {
        explicit: await synthesize({
          text: 'Olá, tudo bem?',
          model: 'kokoro_local',
          voice: 'pf_dora',
        }),
        automatic: await synthesize({ text: 'Olá, tudo bem?', model: 'kokoro_local' }),
      };
    });
    expect(tts.explicit.status, 'POST /voice/tts (voz explícita)').toBe(200);
    expect(tts.explicit.length, 'áudio com voz pt-BR').toBeGreaterThan(1000);
    expect(tts.explicit.provider).toBe('python-sidecar-kokoro-onnx');
    expect(tts.automatic.status, 'POST /voice/tts (voz automática)').toBe(200);
    expect(tts.automatic.length, 'áudio sem voz explícita (padrão pt-BR)').toBeGreaterThan(1000);
    expect(tts.automatic.provider).toBe('python-sidecar-kokoro-onnx');
    await page.getByLabel('Voz do assistente').selectOption('');
  });

  test('Perfil & Conta salva o perfil no backend e restaura o valor original', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const original = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/user/profile`)
    ).json()) as {
      displayName?: string;
      avatarIcon?: string;
      assistantName?: string;
      responseStyle?: string;
      customInstructions?: string;
      experienceMode?: string;
    };
    const nav = await openSettings(page);

    try {
      const me = waitForApi(page, 'GET', '/api/v1/auth/me');
      const profile = waitForApi(page, 'GET', '/api/v1/user/profile');
      await openSection(page, nav, 'Perfil & Conta');
      expect((await me).status(), 'GET /auth/me').toBe(200);
      expect((await profile).status(), 'GET /user/profile').toBe(200);

      await expect(page.getByText('Conta & Sessão')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Salvar perfil' })).toBeVisible();

      const changed = `${original.displayName || 'Administrador'} E2E`;
      await page.locator('#profile-display-name').fill(changed);
      await page.getByRole('button', { name: 'Simples', exact: true }).click();
      const saveResponse = waitForApi(page, 'POST', '/api/v1/user/profile');
      await page.getByRole('button', { name: 'Salvar perfil' }).click();
      expect((await saveResponse).status(), 'POST /user/profile').toBe(200);
      await expect(page.getByText('Perfil salvo no backend.')).toBeVisible({ timeout: 15_000 });

      const saved = (await (
        await page.request.get(`${FRONTEND_URL}/api/v1/user/profile`)
      ).json()) as { displayName?: string; experienceMode?: string };
      expect(saved.displayName, 'displayName persistido').toBe(changed);
      expect(saved.experienceMode, 'experienceMode persistido').toBe('simple');
    } finally {
      await apiFetch(page, 'POST', '/api/v1/user/profile', {
        displayName: original.displayName,
        avatarIcon: original.avatarIcon,
        assistantName: original.assistantName,
        responseStyle: original.responseStyle,
        customInstructions: original.customInstructions,
        experienceMode: original.experienceMode,
      });
    }
  });

  test('Agentes & API e Uso do computador: catálogo real, prefs e política salva no Rust', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const ensuredAgent = await ensureAgentViaApi(page, {
      role: 'e2e_agents_settings',
      proper_name: 'Agente E2E Configurações',
      name: 'Agente E2E Configurações',
      mission: 'Agente criado pelo teste de Configurações.',
    });
    const nav = await openSettings(page);
    const agents = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/agents`)
    ).json()) as Array<{ role: string }>;
    const chosenAgent = ensuredAgent.role;
    expect(agents.some((agent) => agent.role === chosenAgent)).toBe(true);

    const agentsApi = waitForApi(page, 'GET', '/api/v1/agents');
    await openSection(page, nav, 'Agentes & API');
    expect((await agentsApi).status(), 'GET /agents').toBe(200);
    await expect(page.getByText(`${agents.length} agente(s)`)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('Carregando agentes…')).toHaveCount(0);
    await expect(page.getByText('Acesso à API')).toBeVisible();
    await page.locator('#agents-default').selectOption(chosenAgent);
    await page.getByRole('button', { name: 'Manual', exact: true }).click();
    await page.getByRole('switch', { name: 'Mostrar IDs técnicos' }).click();
    const stored = await readLocalJson(page, 'calmon_new_ui_agents_api');
    expect(stored).toMatchObject({
      defaultAgent: chosenAgent,
      autonomy: 'Manual',
      showTechnicalIds: true,
    });

    // Uso do computador: lê a matriz do backend e salva a política (mesmos valores).
    const matrix = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/security/permissions-matrix`)
    ).json()) as { rules?: Array<{ agent_role: string; proper_name?: string }> };
    const firstRule = matrix.rules?.[0];
    const matrixResponse = waitForApi(page, 'GET', '/api/v1/security/permissions-matrix');
    await openSection(page, nav, 'Uso do computador');
    expect((await matrixResponse).status(), 'GET /security/permissions-matrix').toBe(200);
    if (firstRule) {
      const ruleTitle = firstRule.proper_name || firstRule.agent_role;
      const ruleCard = page
        .locator('div.rounded-2xl')
        .filter({ has: page.getByRole('heading', { name: ruleTitle, exact: true }) })
        .last();
      await expect(ruleCard).toBeVisible({ timeout: 15_000 });
      await ruleCard.getByRole('button', { name: 'Salvar política', exact: true }).click();
      await expect(ruleCard.getByText('Confirmar alteração de permissões?')).toBeVisible();
      const putResponse = waitForApi(
        page,
        'PUT',
        `/api/v1/security/permissions-matrix/${firstRule.agent_role}`
      );
      await ruleCard.getByRole('button', { name: 'Confirmar gravação' }).click();
      expect((await putResponse).status(), 'PUT /security/permissions-matrix/:role').toBe(200);
      await expect(ruleCard.getByText('Salvo e registrado na auditoria.')).toBeVisible({
        timeout: 15_000,
      });
    } else {
      await expect(page.getByText('Nenhum agente na matriz de permissões')).toBeVisible({
        timeout: 15_000,
      });
    }
    if (ensuredAgent.created) await deleteAgentViaApi(page, ensuredAgent.role);
  });

  test('Chaves & Provedores: testa a chave NVIDIA, adiciona e remove uma chave', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const existingVault = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/models/vault`)
    ).json()) as { keys?: Array<{ provider: string; masked_key?: string }> };
    const nvidiaKey = (existingVault.keys ?? []).find((key) => key.provider === 'nvidia');
    const nav = await openSettings(page);
    try {
      const vaultResponse = waitForApi(page, 'GET', '/api/v1/models/vault');
      await openSection(page, nav, 'Chaves & Provedores');
      expect((await vaultResponse).status(), 'GET /models/vault').toBe(200);
      await expect(page.getByText('Chaves configuradas')).toBeVisible();

      if (nvidiaKey) {
        const masked = nvidiaKey.masked_key || 'nvapi-';
        await expect(page.getByText(masked).first()).toBeVisible({ timeout: 15_000 });
        // Testa a chave NVIDIA já configurada (chamada real ao provedor pelo backend).
        const nvidiaRow = page.locator('div.rounded-xl').filter({ hasText: masked }).last();
        const testResponse = waitForApi(page, 'POST', /\/api\/v1\/models\/vault\/[^/]+\/test$/);
        await nvidiaRow.getByRole('button', { name: 'Testar conexão + capacidades' }).click();
        expect((await testResponse).status(), 'POST /models/vault/:id/test').toBe(200);
        await expect(page.getByText(/Conexão validada\./)).toBeVisible({ timeout: 15_000 });
      } else if ((existingVault.keys ?? []).length === 0) {
        await expect(page.getByText('Nenhuma chave configurada')).toBeVisible({ timeout: 15_000 });
      }

      // Adiciona uma chave personalizada temporária.
      await page.locator('#vault-provider').selectOption('custom');
      await page.locator('#vault-key').fill('sk-e2e-test-key-1234567890');
      await page.locator('#vault-base-url').fill('https://api.example.com/v1');
      await page.locator('#vault-model').fill('test-model');
      const createResponse = waitForApi(page, 'POST', '/api/v1/models/vault');
      await page.getByRole('button', { name: 'Salvar chave' }).click();
      const created = await createResponse;
      expect([200, 201]).toContain(created.status());
      await expect(page.getByText('Chave salva no cofre com sucesso.')).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText('sk-e••••7890').first()).toBeVisible({ timeout: 15_000 });

      // Remove a chave temporária (confirmação em dois cliques).
      const customRow = page
        .locator('div.rounded-xl')
        .filter({ hasText: 'sk-e••••7890' })
        .last();
      const deleteResponse = waitForApi(
        page,
        'DELETE',
        '/api/v1/models/vault/session_custom'
      );
      await customRow.getByRole('button', { name: 'Remover', exact: true }).click();
      await customRow.getByRole('button', { name: 'Confirmar?' }).click();
      expect((await deleteResponse).status(), 'DELETE /models/vault/:id').toBe(200);
      await expect(page.getByText('Chave removida do cofre.')).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText('sk-e••••7890')).toHaveCount(0);
    } finally {
      await apiFetch(page, 'DELETE', '/api/v1/models/vault/session_custom').catch(
        () => undefined
      );
    }
  });

  test('Segurança: isola e restaura a rede pelo Rust; Canais de Notificação persiste local', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const nav = await openSettings(page);
    try {
      const shield = waitForApi(page, 'GET', '/api/v1/security/cyber-shield-status');
      const sentinel = waitForApi(page, 'GET', '/api/v1/security/sentinel');
      const localSec = waitForApi(page, 'GET', '/api/v1/auth/local-security');
      await openSection(page, nav, 'Segurança');
      expect((await shield).status(), 'GET /security/cyber-shield-status').toBe(200);
      expect((await sentinel).status(), 'GET /security/sentinel').toBe(200);
      expect((await localSec).status(), 'GET /auth/local-security').toBe(200);

      await expect(page.getByText('Cyber Shield')).toBeVisible();
      await expect(page.getByText('Sentinela & Cofre local')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Segurança local', exact: true })).toBeVisible();

      const before = (await (
        await page.request.get(`${FRONTEND_URL}/api/v1/security/cyber-shield-status`)
      ).json()) as { network_isolated?: boolean };
      if (before.network_isolated) {
        const restore = waitForApi(page, 'POST', '/api/v1/security/network-isolation');
        await page.getByRole('button', { name: 'Restaurar rede' }).click();
        await page.getByRole('button', { name: 'Confirmar alteração de rede' }).click();
        expect((await restore).status(), 'POST /security/network-isolation (restaurar)').toBe(200);
        await expect(page.getByRole('button', { name: 'Isolar rede agora' })).toBeVisible({
          timeout: 15_000,
        });
      }

      const isolate = waitForApi(page, 'POST', '/api/v1/security/network-isolation');
      await page.getByRole('button', { name: 'Isolar rede agora' }).click();
      await page.getByRole('button', { name: 'Confirmar alteração de rede' }).click();
      expect((await isolate).status(), 'POST /security/network-isolation').toBe(200);
      await expect(page.getByRole('button', { name: 'Restaurar rede' })).toBeVisible({
        timeout: 15_000,
      });
      const isolated = (await (
        await page.request.get(`${FRONTEND_URL}/api/v1/security/cyber-shield-status`)
      ).json()) as { network_isolated?: boolean };
      expect(isolated.network_isolated, 'networkIsolated no backend').toBe(true);

      const restore = waitForApi(page, 'POST', '/api/v1/security/network-isolation');
      await page.getByRole('button', { name: 'Restaurar rede' }).click();
      await page.getByRole('button', { name: 'Confirmar alteração de rede' }).click();
      expect((await restore).status(), 'POST /security/network-isolation (restaurar)').toBe(200);
      await expect(page.getByRole('button', { name: 'Isolar rede agora' })).toBeVisible({
        timeout: 15_000,
      });

      // Canais de Notificação → preferências locais.
      await openSection(page, nav, 'Canais de Notificação');
      await expect(page.getByText('Canais de entrega')).toBeVisible();
      const sound = page.getByRole('switch', { name: 'Som de alerta', exact: true });
      const beforeSound = await sound.getAttribute('aria-checked');
      await sound.click();
      await expect(sound).toHaveAttribute('aria-checked', String(beforeSound !== 'true'));
      const stored = await readLocalJson(page, 'calmon_new_ui_notifications');
      expect(stored?.sound).toBe(beforeSound !== 'true');
    } finally {
      await apiFetch(page, 'POST', '/api/v1/security/network-isolation', {
        isolated: false,
      }).catch(() => undefined);
    }
  });

  test('Integrações & MCP: salva e testa webhooks; conectores locais listados', async ({ page }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const original = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/system/webhooks`)
    ).json()) as Record<string, unknown>;
    const sidebar = page.locator('aside').first();
    try {
      await sidebar.getByRole('button', { name: 'Loja & Integrações', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Loja Unificada' })).toBeVisible();
      const integrations = waitForApi(page, 'GET', '/api/v1/integrations');
      const webhooks = waitForApi(page, 'GET', '/api/v1/system/webhooks');
      await page.getByRole('tab', { name: 'Integrações & MCP', exact: true }).click();
      expect((await integrations).status(), 'GET /integrations').toBe(200);
      expect((await webhooks).status(), 'GET /system/webhooks').toBe(200);
      await expect(
        page.getByRole('heading', { name: 'Conectores Locais & Chaves de API' })
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'Google', exact: true })).toBeVisible();

      await page.getByRole('tab', { name: 'Webhooks & Gatilhos', exact: true }).click();
      await expect(page.getByText('Webhooks de notificação')).toBeVisible({ timeout: 15_000 });

      const enableSwitch = page.getByRole('switch', { name: 'Ativar webhooks principais' });
      if ((await enableSwitch.getAttribute('aria-checked')) !== 'true') {
        const saveResponse = waitForApi(page, 'POST', '/api/v1/system/webhooks');
        await enableSwitch.click();
        expect((await saveResponse).status(), 'POST /system/webhooks').toBe(200);
        await expect(page.getByText('Webhooks ativados.')).toBeVisible({ timeout: 10_000 });
      }
      const testResponse = waitForApi(page, 'POST', '/api/v1/system/webhooks/test');
      await page.getByRole('button', { name: 'Testar conexão' }).click();
      expect((await testResponse).status(), 'POST /system/webhooks/test').toBe(200);
      await expect(
        page.getByText('Notificação de teste registrada com sucesso.')
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await apiFetch(page, 'POST', '/api/v1/system/webhooks', original).catch(() => undefined);
    }
  });

  test('Armazenamento & Backups, Mobile, Arquitetura, Sobre, Monitoramento e Relatórios', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const nav = await openSettings(page);

    // ---- Armazenamento & Backups ----
    const brainInfo = waitForApi(page, 'GET', '/api/v1/brain/info');
    const brainSchema = waitForApi(page, 'GET', '/api/v1/brain/schema');
    await openSection(page, nav, 'Armazenamento & Backups');
    expect((await brainInfo).status(), 'GET /brain/info').toBe(200);
    expect((await brainSchema).status(), 'GET /brain/schema').toBe(200);
    await expect(page.getByText('Uso de armazenamento')).toBeVisible();
    await expect(page.getByText('Schema do banco')).toBeVisible();
    await expect(page.getByText('Exportação & portabilidade')).toBeVisible();

    const refreshStorage = waitForApi(page, 'GET', '/api/v1/brain/info');
    await page.getByRole('button', { name: 'Atualizar armazenamento' }).click();
    expect((await refreshStorage).status(), 'GET /brain/info (atualizar)').toBe(200);
    const refreshSchema = waitForApi(page, 'GET', '/api/v1/brain/schema');
    await page.getByRole('button', { name: 'Atualizar schema' }).click();
    expect((await refreshSchema).status(), 'GET /brain/schema (atualizar)').toBe(200);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar .calmon-pack' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/calmon-brain-pack-.*\.calmon-pack\.json$/);
    await expect(page.getByText('Pacote .calmon-pack exportado.')).toBeVisible({
      timeout: 15_000,
    });

    // ---- Celular & Mobile ----
    await openSection(page, nav, 'Celular & Mobile');
    await expect(page.getByText('Parear o celular')).toBeVisible();
    const ticketResponse = waitForApi(
      page,
      'POST',
      '/api/v1/assistant/mobile/pair/ticket'
    );
    await page.getByRole('button', { name: 'Gerar código de pareamento' }).click();
    const ticket = await ticketResponse;
    expect([200, 201]).toContain(ticket.status());
    const ticketBody = (await ticket.json()) as { ticket?: { code?: string } };
    expect(ticketBody.ticket?.code).toBeTruthy();
    await expect(page.getByText(String(ticketBody.ticket?.code), { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/Expira em/)).toBeVisible();

    // ---- Arquitetura ----
    await openSection(page, nav, 'Arquitetura');
    await expect(page.getByText('Arquitetura do projeto')).toBeVisible();
    const analyzeResponse = waitForApi(page, 'GET', '/api/v1/architecture/analyze');
    await page.getByRole('button', { name: /Analisar arquitetura/ }).click();
    expect((await analyzeResponse).status(), 'GET /architecture/analyze').toBe(200);
    await expect(page.getByText('Camadas', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText('Padrões detectados', { exact: true })).toBeVisible();

    // ---- Sobre & Atualizações ----
    const updateCheck = waitForApi(page, 'GET', '/api/v1/system/update-check');
    await openSection(page, nav, 'Sobre & Atualizações');
    expect((await updateCheck).status(), 'GET /system/update-check').toBe(200);
    await expect(page.getByText('Sobre o Calmon Studio')).toBeVisible();
    await expect(page.getByText('Versão atual')).toBeVisible();
    const recheck = waitForApi(page, 'GET', '/api/v1/system/update-check');
    await page.getByRole('button', { name: 'Verificar atualizações' }).click();
    expect((await recheck).status(), 'GET /system/update-check (recheck)').toBe(200);

    // ---- Monitoramento ----
    const health = waitForApi(page, 'GET', '/api/v1/system/health');
    const resources = waitForApi(page, 'GET', '/api/v1/system/resources');
    const sidecar = waitForApi(page, 'GET', '/api/v1/system/sidecar');
    await openSection(page, nav, 'Monitoramento');
    expect((await health).status(), 'GET /system/health').toBe(200);
    expect((await resources).status(), 'GET /system/resources').toBe(200);
    expect((await sidecar).status(), 'GET /system/sidecar').toBe(200);
    await expect(page.getByRole('heading', { name: 'Saúde do servidor', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Serviços & workers', exact: true })).toBeVisible();
    await expect(page.getByText('Sidecar Python', { exact: true })).toBeVisible();

    // ---- Relatórios & Métricas ----
    const telemetry = waitForApi(page, 'GET', '/api/v1/system/inference-telemetry');
    const quotas = waitForApi(page, 'GET', '/api/v1/usage/quotas');
    await openSection(page, nav, 'Relatórios & Métricas');
    expect((await telemetry).status(), 'GET /system/inference-telemetry').toBe(200);
    expect((await quotas).status(), 'GET /usage/quotas').toBe(200);
    await expect(page.getByText('Consumo de Tokens Locais', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('Permissões & Privacidade, Atalhos, Notificações e MCP: interações locais', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const nav = await openSettings(page);

    // Permissões & Privacidade: controles locais alternam.
    await openSection(page, nav, 'Permissões & Privacidade');
    await expect(page.getByText('Matriz de Permissões por Agente (Sandbox)')).toBeVisible();
    const airGapped = page.getByRole('switch', {
      name: 'Isolamento total offline (Air-Gapped)',
    });
    await expect(airGapped).toHaveAttribute('aria-checked', 'false');
    await airGapped.click();
    await expect(airGapped).toHaveAttribute('aria-checked', 'true');

    // Atalhos & Comandos: busca e abas.
    await openSection(page, nav, 'Atalhos & Comandos');
    const shortcutSearch = page.getByLabel('Buscar atalhos, comandos rápidos ou ações');
    await expect(shortcutSearch).toBeVisible();
    await shortcutSearch.fill('zzz-atalho-inexistente-e2e');
    await expect(page.getByText('Nenhum atalho nesta categoria.')).toBeVisible({
      timeout: 10_000,
    });
    await shortcutSearch.fill('');
    await page.getByRole('tab', { name: 'Comandos Rápidos (/)' }).click();
    await expect(
      page.getByRole('tab', { name: 'Comandos Rápidos (/)' })
    ).toHaveAttribute('aria-selected', 'true');

    // Notificações & Alertas: busca sobre os dados locais + switch.
    await openSection(page, nav, 'Notificações & Alertas');
    const notifSearch = page.getByLabel('Buscar notificações');
    await notifSearch.fill('zzz-notificacao-inexistente-e2e');
    await expect(page.getByText('Nenhuma notificação para este filtro.')).toBeVisible({
      timeout: 10_000,
    });
    await notifSearch.fill('');
    const onlyUnread = page.getByRole('switch', { name: 'Apenas não lidas' });
    await onlyUnread.click();
    await expect(onlyUnread).toHaveAttribute('aria-checked', 'true');

    // Integrações & MCP: lista real do cérebro + busca e filtro.
    const mcpPayload = (await (
      await page.request.get(`${FRONTEND_URL}/api/v1/brain/mcp/servers`)
    ).json()) as { servers?: Array<{ name?: string }> };
    const mcpServerName = mcpPayload.servers?.find((server) => server.name)?.name ?? '';
    await openSection(page, nav, 'Integrações & MCP');
    await expect(
      page.getByRole('heading', { name: 'Servidores MCP (Model Context Protocol)', exact: true })
    ).toBeVisible();
    if (mcpServerName) {
      await expect(page.getByText(mcpServerName).first()).toBeVisible({ timeout: 15_000 });
    }
    const mcpSearch = page.getByLabel('Buscar conectores, servidores MCP ou webhooks');
    await mcpSearch.fill('zzz-mcp-inexistente-e2e');
    if (mcpServerName) {
      await expect(page.getByText(mcpServerName)).toHaveCount(0, {
        timeout: 10_000,
      });
    }
    await expect(page.getByText('Nenhum servidor MCP para esta busca')).toBeVisible({
      timeout: 10_000,
    });
    await mcpSearch.fill('');
    if (mcpServerName) {
      await expect(page.getByText(mcpServerName).first()).toBeVisible();
    }

    // Auditoria & Logs: busca sobre as linhas locais.
    await openSection(page, nav, 'Auditoria & Logs');
    await expect(page.getByPlaceholder('Buscar nos logs por agente, fluxo ou ferramenta...')).toBeVisible();
    await expect(page.getByText('Exportar CSV')).toBeVisible();
  });

  test('Integrações & MCP: registra, aprova, recarrega e remove um servidor MCP real', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const serverName = `E2E MCP ${Date.now()}`;
    let serverId = '';
    try {
      await page
        .locator('aside')
        .first()
        .getByRole('button', { name: 'Loja & Integrações', exact: true })
        .click();
      await page.getByRole('tab', { name: 'Integrações & MCP' }).click();
      await page
        .getByRole('button', { name: 'Adicionar Servidor MCP' })
        .first()
        .click();
      await page.getByLabel('Nome do servidor').fill(serverName);
      await page.getByLabel('Endpoint ou comando').fill('builtin://e2e-test');
      await page.getByLabel('Descrição (opcional)').fill('Servidor temporário criado pelo E2E.');

      const createResponse = waitForApi(page, 'POST', '/api/v1/brain/mcp/servers');
      await page.getByRole('button', { name: 'Registrar servidor' }).click();
      const created = await createResponse;
      expect(created.status(), 'POST /brain/mcp/servers').toBe(201);
      serverId = ((await created.json()) as { created?: { id?: string } }).created?.id ?? '';
      expect(serverId).toBeTruthy();
      await expect(page.getByText(`Servidor MCP "${serverName}" registrado no cérebro.`)).toBeVisible(
        { timeout: 15_000 }
      );

      const card = page
        .locator('article')
        .filter({ has: page.getByRole('heading', { name: serverName, exact: true }) })
        .last();
      await expect(card).toBeVisible();
      const approveSwitch = card.getByRole('switch', { name: `Aprovar ${serverName}` });
      await expect(approveSwitch).toHaveAttribute('aria-checked', 'false');
      const approveResponse = waitForApi(
        page,
        'PATCH',
        new RegExp(`/api/v1/brain/mcp/servers/${serverId}/approval`)
      );
      await approveSwitch.click();
      expect((await approveResponse).status(), 'PATCH /brain/mcp/servers/:id/approval').toBe(200);
      await expect(approveSwitch).toHaveAttribute('aria-checked', 'true');

      await page.getByRole('button', { name: 'Configurações MCP' }).click();
      const reloadResponse = waitForApi(page, 'POST', '/api/v1/mcp/reload');
      await page.getByRole('button', { name: 'Recarregar servidores MCP' }).click();
      expect((await reloadResponse).status(), 'POST /mcp/reload').toBe(200);
      await expect(page.getByText(/MCP recarregado:/)).toBeVisible({ timeout: 15_000 });

      await card.getByRole('button', { name: 'Configurar' }).click();
      const deleteResponse = waitForApi(
        page,
        'DELETE',
        new RegExp(`/api/v1/brain/mcp/servers/${serverId}$`)
      );
      await card.getByRole('button', { name: 'Remover', exact: true }).click();
      await card.getByRole('button', { name: 'Confirmar remoção?' }).click();
      expect((await deleteResponse).status(), 'DELETE /brain/mcp/servers/:id').toBe(200);
      await expect(
        page.getByRole('heading', { name: serverName, exact: true })
      ).toHaveCount(0, { timeout: 15_000 });
      serverId = '';
    } finally {
      if (serverId) {
        await apiFetch(page, 'DELETE', `/api/v1/brain/mcp/servers/${serverId}`).catch(
          () => undefined
        );
      }
    }
  });

  test('Integrações › Google, WhatsApp & Telegram: salva pela interface, mascara e testa', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    if (!(await openFrontendApp(page))) {
      test.skip(true, `frontend-server não está rodando em ${FRONTEND_URL}`);
      return;
    }
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const channelCard = (name: string) =>
      page
        .locator('div.rounded-2xl')
        .filter({ has: page.getByRole('heading', { name, exact: true }) })
        .last();

    try {
      await page
        .locator('aside')
        .first()
        .getByRole('button', { name: 'Loja & Integrações', exact: true })
        .click();
      const integrations = waitForApi(page, 'GET', '/api/v1/integrations');
      const webhooks = waitForApi(page, 'GET', '/api/v1/system/webhooks');
      await page.getByRole('tab', { name: 'Integrações & MCP' }).click();
      expect((await integrations).status(), 'GET /integrations').toBe(200);
      expect((await webhooks).status(), 'GET /system/webhooks').toBe(200);

      const channelsResponse = waitForApi(page, 'GET', '/api/v1/assistant/channels');
      await page.getByRole('tab', { name: 'Google, WhatsApp & Telegram' }).click();
      expect((await channelsResponse).status(), 'GET /assistant/channels').toBe(200);

      const telegramCard = channelCard('Telegram');
      const googleCard = channelCard('Google (Gmail & Agenda)');
      const whatsappCard = channelCard('WhatsApp (Cloud API)');
      await expect(telegramCard).toBeVisible({ timeout: 15_000 });
      await expect(googleCard).toBeVisible();
      await expect(whatsappCard).toBeVisible();
      await expect(page.getByText('Configuração pela interface')).toBeVisible();

      // Telegram: salva token, confere máscara e ausência do segredo puro na tela.
      await page.locator('#channel-telegram-botToken').fill('123456789:INVALID_TOKEN_E2E');
      await page.locator('#channel-telegram-chatId').fill('12345');
      const saveTelegram = waitForApi(page, 'PUT', '/api/v1/assistant/channels/telegram');
      await telegramCard.getByRole('button', { name: 'Salvar credenciais' }).click();
      expect((await saveTelegram).status(), 'PUT /assistant/channels/telegram').toBe(200);
      await expect(
        page.getByText('Credenciais de Telegram salvas com criptografia no backend.')
      ).toBeVisible({ timeout: 15_000 });
      await expect(telegramCard.getByText('Configurado', { exact: true })).toBeVisible();
      await expect(telegramCard.getByText(/Salvo na interface: \d{4}••••/)).toBeVisible();
      await expect(page.getByText('123456789:INVALID_TOKEN_E2E')).toHaveCount(0);

      // Testar conexão: chamada real ao Telegram com token inválido → erro tratado.
      const testTelegram = waitForApi(
        page,
        'POST',
        '/api/v1/assistant/channels/telegram/test'
      );
      await telegramCard.getByRole('button', { name: 'Testar conexão' }).click();
      expect((await testTelegram).status(), 'POST telegram/test').toBe(200);
      await expect(telegramCard.getByText('Falha no teste')).toBeVisible({ timeout: 15_000 });
      await expect(telegramCard.getByText(/Telegram recusou o token/)).toBeVisible();

      // Remover credenciais em dois cliques.
      const deleteTelegram = waitForApi(
        page,
        'DELETE',
        '/api/v1/assistant/channels/telegram'
      );
      await telegramCard.getByRole('button', { name: 'Remover credenciais' }).click();
      await telegramCard.getByRole('button', { name: 'Confirmar remoção?' }).click();
      expect((await deleteTelegram).status(), 'DELETE /assistant/channels/telegram').toBe(200);
      await expect(page.getByText('Credenciais de Telegram removidas.')).toBeVisible({
        timeout: 15_000,
      });
      await expect(telegramCard.getByText('Não configurado', { exact: true })).toBeVisible();

      // Google: salva access token inválido e testa de verdade (tokeninfo).
      await page.locator('#channel-google-accessToken').fill('ya29.E2E_INVALID_TOKEN_VALUE');
      const saveGoogle = waitForApi(page, 'PUT', '/api/v1/assistant/channels/google');
      await googleCard.getByRole('button', { name: 'Salvar credenciais' }).click();
      expect((await saveGoogle).status(), 'PUT /assistant/channels/google').toBe(200);
      await expect(googleCard.getByText('Configurado', { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(googleCard.getByText(/Salvo na interface: ya29/)).toBeVisible();
      const testGoogle = waitForApi(page, 'POST', '/api/v1/assistant/channels/google/test');
      await googleCard.getByRole('button', { name: 'Testar conexão' }).click();
      expect((await testGoogle).status(), 'POST google/test').toBe(200);
      await expect(googleCard.getByText(/Google recusou o token/)).toBeVisible({
        timeout: 15_000,
      });

      // WhatsApp: salva access token + Phone Number ID e testa credenciais inválidas.
      await page.locator('#channel-whatsapp-accessToken').fill('EAAG_E2E_INVALID_TOKEN');
      await page.locator('#channel-whatsapp-phoneNumberId').fill('123456789012345');
      const saveWhatsApp = waitForApi(page, 'PUT', '/api/v1/assistant/channels/whatsapp');
      await whatsappCard.getByRole('button', { name: 'Salvar credenciais' }).click();
      expect((await saveWhatsApp).status(), 'PUT /assistant/channels/whatsapp').toBe(200);
      await expect(whatsappCard.getByText('Configurado', { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(whatsappCard.getByText(/Salvo na interface: EAAG/)).toBeVisible();
      const testWhatsApp = waitForApi(
        page,
        'POST',
        '/api/v1/assistant/channels/whatsapp/test'
      );
      await whatsappCard.getByRole('button', { name: 'Testar conexão' }).click();
      expect((await testWhatsApp).status(), 'POST whatsapp/test').toBe(200);
      await expect(whatsappCard.getByText(/WhatsApp Cloud API recusou/)).toBeVisible({
        timeout: 15_000,
      });

      expect(pageErrors, 'erros JS em Google, WhatsApp & Telegram').toEqual([]);
    } finally {
      for (const channel of ['google', 'whatsapp', 'telegram']) {
        await apiFetch(page, 'DELETE', `/api/v1/assistant/channels/${channel}`).catch(
          () => undefined
        );
      }
    }
  });
});
