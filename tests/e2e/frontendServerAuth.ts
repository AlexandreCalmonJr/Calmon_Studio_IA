import { expect, type Page } from '@playwright/test';

/**
 * Sessão compartilhada dos specs do frontend novo.
 *
 * Requer `frontend-server` em 127.0.0.1:5174 e o backend em 127.0.0.1:3000.
 * O login local é rate-limitado quando vários testes rodam seguidos; o helper
 * tenta de novo após a janela em vez de falhar.
 */
export const FRONTEND_URL = process.env.FRONTEND_SERVER_URL || 'http://127.0.0.1:5174';

/** Chamada JSON à API na mesma sessão do browser (CSRF incluso). */
export async function frontendApi(
  page: Page,
  method: string,
  path: string,
  data?: unknown
) {
  const cookies = await page.context().cookies(FRONTEND_URL);
  const csrf = cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value ?? '';
  return page.request.fetch(`${FRONTEND_URL}${path}`, {
    method,
    headers: {
      'x-csrf-token': csrf,
      origin: FRONTEND_URL,
      'content-type': 'application/json',
    },
    data: data === undefined ? undefined : JSON.stringify(data),
  });
}

/**
 * Garante um agente instalado via API para o teste validar o fluxo real em
 * banco limpo, em vez de depender de dados pré-existentes.
 */
export async function ensureAgentViaApi(
  page: Page,
  agent: { role: string; proper_name: string; name?: string; mission?: string; category?: string }
): Promise<{ role: string; created: boolean }> {
  const listResponse = await page.request.get(`${FRONTEND_URL}/api/v1/agents`);
  expect(listResponse.status(), 'GET /agents').toBe(200);
  const agents = (await listResponse.json()) as Array<{ role: string; proper_name?: string }>;
  const existing = agents.find((item) => item.role === agent.role);
  if (existing) return { role: existing.role, created: false };

  const response = await frontendApi(page, 'POST', '/api/v1/agents', {
    name: agent.proper_name,
    ...agent,
  });
  expect([200, 201], `POST /agents (${agent.role})`).toContain(response.status());
  const body = (await response.json()) as { role?: string };
  const role = body.role || agent.role;
  // O editor carrega o pacote SOUL/MEMORY/SKILL do agente; semeia um pacote
  // mínimo válido na criação para o fluxo real de edição em banco limpo.
  if (role) {
    const mission = agent.mission || 'Apoiar o fluxo de trabalho com precisão.';
    const packageResponse = await frontendApi(
      page,
      'PUT',
      `/api/v1/agents/${encodeURIComponent(role)}/package`,
      {
        soul_markdown: `# SOUL — ${agent.proper_name}\n\n## Missão\n${mission}`,
        memory_markdown: `# MEMORY — ${agent.proper_name}\n\nContexto durável inicial do especialista.`,
        skill_markdown: `# SKILL — ${agent.proper_name}\n\n## Procedimentos\n- Atender com clareza e registrar o resultado.`,
      }
    );
    expect(packageResponse.status(), `PUT /agents/${role}/package`).toBe(200);
  }
  return { role, created: true };
}

/** Remove um agente de teste sem falhar se ele já não existir. */
export async function deleteAgentViaApi(page: Page, role: string): Promise<void> {
  if (!role) return;
  await frontendApi(page, 'DELETE', `/api/v1/agents/${encodeURIComponent(role)}`).catch(
    () => undefined
  );
}

export async function openFrontendApp(page: Page): Promise<boolean> {
  const reachable = await page
    .goto(FRONTEND_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!reachable) return false;

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.locator('aside').first();
  const localLogin = page.getByRole('button', { name: 'Entrar localmente' });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await sidebar.isVisible().catch(() => false)) return true;
    if (await localLogin.isVisible().catch(() => false)) {
      await localLogin.click({ timeout: 5_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(attempt === 0 ? 600 : 3_500);
  }

  await expect(sidebar).toBeVisible({ timeout: 15_000 });
  return true;
}
