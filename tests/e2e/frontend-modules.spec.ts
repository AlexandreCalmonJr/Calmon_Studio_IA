import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { TAB_PATHS } from '../../frontend-antigo/router';

/**
 * Passada módulo a módulo COM os pacotes modulares instalados.
 *
 * Diferente de `frontend-verification.spec.ts` (que abre as rotas no estado
 * "novo", com 10 módulos bloqueados), este spec:
 *   1. instala os 5 pacotes oficiais via API (admin);
 *   2. abre cada rota e confirma que não há mais tela de bloqueio;
 *   3. percorre todas as abas/sub-abas visíveis;
 *   4. dispara ações de leitura/atualização (Atualizar, Recarregar, Reanalisar,
 *      Reescanear, Recarregar testes...) sem executar escrita destrutiva;
 *   5. registra 4xx/5xx, exceções e erros de console por módulo.
 *
 * Relatório: `test-results/frontend-modules/modules.json`.
 */

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/referencia/artefatos/modulos',
);

const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!',
};

const ALL_PACKS = [
  'engineering_architecture',
  'fullstack_dev',
  'security_soc',
  'creative_productivity',
  'voice_mobile_local',
] as const;

// Ações de leitura/atualização seguras de disparar automaticamente.
const SAFE_ACTION = /(atualizar|recarregar|reescanear|reanalisar|sincronizar|verificar|refresh)/i;
// Nunca disparar nada destrutivo, transacional ou de download.
const UNSAFE_ACTION =
  /(apk|kill|aplicar|salvar|enviar|instalar|remover|excluir|deletar|limpar|pausar|bloquear|suspender|publicar|exportar|baixar|copiar|gerar|conectar|parear|confirmar|descartar|mitigar|redigir|quarentena|criar|iniciar|parar|novo|nova)/i;

class Probe {
  api4xx: string[] = [];
  api5xx: string[] = [];
  consoleErrors: string[] = [];
  pageErrors: string[] = [];

  reset(): void {
    this.api4xx = [];
    this.api5xx = [];
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  snapshot() {
    return {
      api4xx: [...new Set(this.api4xx)],
      api5xx: [...new Set(this.api5xx)],
      consoleErrors: [...new Set(this.consoleErrors)],
      pageErrors: [...new Set(this.pageErrors)],
    };
  }
}

async function login(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/password-login', { data: ADMIN });
  expect(res.status(), 'login admin').toBe(200);
  const state = await request.storageState();
  const csrf = state.cookies.find((c) => c.name === 'calmon_csrf')?.value ?? '';
  return { state, headers: { Origin: 'http://127.0.0.1:3099', 'x-csrf-token': csrf } };
}

async function dismissOnboarding(page: Page): Promise<void> {
  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
  await page.locator('.calmon-hud-onboarding-backdrop').waitFor({ state: 'hidden', timeout: 2000 }).catch(() => {});
}

async function clickSafeActions(page: Page, _probe: Probe): Promise<string[]> {
  // Uma única passada no DOM evita milhares de round-trips (o principal custo
  // da varredura anterior, que estourou o timeout).
  const clicked = await page.evaluate(
    ([safeSrc, unsafeSrc]) => {
      const safe = new RegExp(safeSrc, 'i');
      const unsafe = new RegExp(unsafeSrc, 'i');
      const result: string[] = [];
      const buttons = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
      for (const el of buttons) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width === 0 || rect.height === 0) continue;
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        if (el.disabled) continue;
        const name = ((el.getAttribute('aria-label') || el.textContent || '') as string)
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 90);
        if (!name || result.includes(name)) continue;
        if (!safe.test(name) || unsafe.test(name)) continue;
        result.push(name);
        try {
          el.click();
        } catch {
          // nó pode desmontar durante o clique
        }
      }
      return result;
    },
    [SAFE_ACTION.source, UNSAFE_ACTION.source],
  );
  await page.waitForTimeout(700);
  return clicked;
}

test.describe('Módulos por módulo (admin, pacotes instalados)', () => {
  test('destrava pacotes e percorre módulos com ações de leitura', async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(900_000);

    const { state, headers } = await login(request);
    const installResults: Array<{ pack: string; status: number }> = [];
    for (const packId of ALL_PACKS) {
      const res = await request.post(`/api/v1/packs/${packId}/install`, { headers, data: {} });
      installResults.push({ pack: packId, status: res.status() });
      expect(res.status(), `instalar pacote ${packId}`).toBe(200);
    }
    const after = await request.storageState();
    await context.addCookies(after.cookies);

    const probe = new Probe();
    page.on('console', (msg) => {
      if (msg.type() === 'error') probe.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => probe.pageErrors.push(err.message));
    page.on('response', (res) => {
      if (!res.url().includes('/api/')) return;
      const status = res.status();
      if (status < 400) return;
      const entry = `${status} ${res.request().method()} ${new URL(res.url()).pathname}`;
      if (status >= 500) probe.api5xx.push(entry);
      else probe.api4xx.push(entry);
    });

    await page.setViewportSize({ width: 1440, height: 900 });

    type TabResult = {
      label: string;
      textLen: number;
      actionsTriggered: string[];
      api4xx: string[];
      api5xx: string[];
      consoleErrors: string[];
      pageErrors: string[];
    };
    type PageResult = {
      tab: string;
      route: string;
      locked: boolean;
      textLen: number;
      baseActions: string[];
      tabs: TabResult[];
      loadIssues: ReturnType<Probe['snapshot']>;
    };

    const report: PageResult[] = [];

    const persist = () => {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(OUT_DIR, 'modules.json'),
        JSON.stringify(
          { generatedAt: new Date().toISOString(), installResults, pages: report },
          null,
          2,
        ),
        'utf8',
      );
    };

    for (const [tab, route] of Object.entries(TAB_PATHS)) {
      probe.reset();
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(650);
      await dismissOnboarding(page);

      const bodyText = await page.evaluate(() => document.getElementById('root')?.innerText || '');
      const locked = bodyText.includes('para liberar este módulo');

      const loadIssues = probe.snapshot();
      probe.reset();

      // Ações de leitura na visão padrão da página.
      const baseActions = await clickSafeActions(page, probe);

      // Abas/sub-abas: reconsulta apenas as visíveis a cada passo.
      const tabResults: TabResult[] = [];
      const seen = new Set<string>();
      for (let guard = 0; guard < 25; guard += 1) {
        const visibleTabs = page.locator('[role="tab"]:visible, .calmon-subnav-btn:visible');
        const countNow = await visibleTabs.count();
        let index = -1;
        let label = '';
        for (let i = 0; i < countNow; i += 1) {
          const text = (await visibleTabs.nth(i).innerText().catch(() => ''))
            .trim()
            .replace(/\s+/g, ' ');
          if (text && !seen.has(text)) {
            index = i;
            label = text;
            break;
          }
        }
        if (index < 0) break;
        seen.add(label);
        probe.reset();
        try {
          await visibleTabs.nth(index).evaluate((el) => (el as HTMLElement).click());
          await page.waitForTimeout(450);
          const textLen = await page.evaluate(
            () => (document.getElementById('root')?.innerText || '').trim().length,
          );
          const actionsTriggered = await clickSafeActions(page, probe);
          const snapshot = probe.snapshot();
          tabResults.push({ label, textLen, actionsTriggered, ...snapshot });
        } catch (error) {
          tabResults.push({
            label,
            textLen: 0,
            actionsTriggered: [],
            api4xx: [],
            api5xx: [],
            consoleErrors: [],
            pageErrors: [(error as Error).message.split('\n')[0]],
          });
        }
      }

      report.push({
        tab,
        route,
        locked,
        textLen: bodyText.trim().length,
        baseActions,
        tabs: tabResults,
        loadIssues,
      });
      persist();
    }

    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(OUT_DIR, 'modules.json'),
      JSON.stringify({ generatedAt: new Date().toISOString(), installResults, pages: report }, null, 2),
      'utf8',
    );

    const lockedPages = report.filter((p) => p.locked).map((p) => p.route);
    const pagesWith5xx = report
      .map((p) => ({
        route: p.route,
        base: p.loadIssues.api5xx,
        tabs: p.tabs.filter((t) => t.api5xx.length).map((t) => ({ tab: t.label, errors: t.api5xx })),
      }))
      .filter((p) => p.base.length || p.tabs.length);
    const pagesWith4xx = report
      .map((p) => ({
        route: p.route,
        base: p.loadIssues.api4xx,
        tabs: p.tabs.filter((t) => t.api4xx.length).map((t) => ({ tab: t.label, errors: t.api4xx })),
      }))
      .filter((p) => p.base.length || p.tabs.length);
    const pageErrors = report
      .map((p) => ({
        route: p.route,
        load: p.loadIssues.pageErrors,
        tabs: p.tabs.filter((t) => t.pageErrors.length).map((t) => ({ tab: t.label, errors: t.pageErrors })),
      }))
      .filter((p) => p.load.length || p.tabs.length);

    console.log(
      JSON.stringify(
        {
          packs: installResults,
          pages: report.length,
          tabsClicked: report.reduce((sum, p) => sum + p.tabs.length, 0),
          actionsTriggered: report.reduce(
            (sum, p) => sum + p.baseActions.length + p.tabs.reduce((s, t) => s + t.actionsTriggered.length, 0),
            0,
          ),
          lockedPages,
          pagesWith5xx,
          pagesWith4xx,
          pageErrors,
        },
        null,
        2,
      ),
    );

    expect(lockedPages, 'módulos ainda bloqueados após instalar os pacotes').toEqual([]);
    expect(pagesWith5xx, 'erros 5xx por módulo').toEqual([]);
    expect(pageErrors, 'exceções JS por módulo').toEqual([]);
  });
});
