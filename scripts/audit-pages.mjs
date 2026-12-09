import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROUTES = [
  '/overview',
  '/chat',
  '/tasks',
  '/workflows',
  '/agents',
  '/skills',
  '/knowledge',
  '/models',
  '/approvals',
  '/security',
  '/advisor',
  '/logs',
  '/usage',
  '/store',
  '/backend-studio',
  '/quality',
  '/design',
  '/executive-report',
  '/learning',
  '/remote',
  '/settings',
  '/companion',
  '/creative-studio',
  '/app-builder',
  '/github-import',
  '/android-app',
  '/brain-server',
  '/architecture',
  '/pack-studio',
  '/studios',
  '/operacoes',
  '/assistente',
  '/office',
  '/workspace',
  '/mobile-companion',
];

const adminUser = process.env.AUDIT_ADMIN_USERNAME || 'admin';
const adminPassword =
  process.env.AUDIT_ADMIN_PASSWORD ||
  process.env.E2E_ADMIN_PASSWORD ||
  'AuditAdminPassword123!';

let serverProcess = null;
let dataDir = null;

async function healthOk(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/api/v1/system/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function tryLogin(baseUrl) {
  const res = await fetch(`${baseUrl}/api/v1/auth/password-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPassword }),
  });
  return res.ok;
}

async function waitForHealth(baseUrl, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await healthOk(baseUrl)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return false;
}

async function ensureServer() {
  const explicitBaseUrl = process.env.AUDIT_BASE_URL;
  if (explicitBaseUrl) {
    if (!(await healthOk(explicitBaseUrl))) {
      throw new Error(`Servidor de auditoria indisponível em ${explicitBaseUrl}`);
    }
    if (!(await tryLogin(explicitBaseUrl))) {
      throw new Error(`Login de auditoria falhou em ${explicitBaseUrl}`);
    }
    return explicitBaseUrl;
  }

  const candidatePorts = [3099, 3100, 3101, 3102];
  for (const port of candidatePorts) {
    const baseUrl = `http://127.0.0.1:${port}`;

    if (await healthOk(baseUrl)) {
      if (await tryLogin(baseUrl)) return baseUrl;
      continue;
    }

    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-audit-'));
    // No Windows, spawn('npx.cmd') com shell:false falha (EINVAL). Invocar o
    // runtime Node diretamente com o loader do tsx funciona em todas as plataformas.
    serverProcess = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        NODE_ENV: 'production',
        ADMIN_PASSWORD: adminPassword,
        SQLITE_DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const ready = await waitForHealth(baseUrl);
    if (ready && (await tryLogin(baseUrl))) {
      return baseUrl;
    }

    try {
      serverProcess.kill('SIGTERM');
    } catch {
      // ignora
    }
    serverProcess = null;
  }

  throw new Error('Não foi possível iniciar um servidor de auditoria com login válido.');
}

async function main() {
  const baseUrl = await ensureServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const loginRes = await context.request.post(`${baseUrl}/api/v1/auth/password-login`, {
    data: { username: adminUser, password: adminPassword },
  });
  if (!loginRes.ok()) {
    throw new Error(`Login de auditoria falhou: ${loginRes.status()}`);
  }

  const failures = [];

  for (const route of ROUTES) {
    const page = await context.newPage();
    const apiFailures = [];
    const pageErrors = [];

    page.on('response', (res) => {
      if (!res.url().includes('/api/')) return;
      if (res.status() >= 400) {
        apiFailures.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`);
      }
    });
    page.on('pageerror', (error) => {
      pageErrors.push(String(error?.message || error));
    });

    try {
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(1_000);

      const legacyButtons = await page.locator('button.btn').count();
      const blockingBanner = await page
        .locator('[role="alert"]')
        .filter({ hasText: /Requisição bloqueada|verificação de origem/i })
        .count();

      const reasons = [];
      if (apiFailures.length) reasons.push(`API: ${apiFailures.join('; ')}`);
      if (pageErrors.length) reasons.push(`pageerror: ${pageErrors.join('; ')}`);
      if (legacyButtons > 0) reasons.push(`.btn legado: ${legacyButtons}`);
      if (blockingBanner > 0) reasons.push(`banner de bloqueio: ${blockingBanner}`);

      if (reasons.length) {
        failures.push({ route, reasons });
        console.error(`FAIL ${route}: ${reasons.join(' | ')}`);
      } else {
        console.log(`OK   ${route}`);
      }
    } catch (error) {
      failures.push({ route, reasons: [String(error?.message || error)] });
      console.error(`FAIL ${route}: ${String(error?.message || error)}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  if (failures.length) {
    console.error('\nRotas com falha:');
    for (const failure of failures) {
      console.error(`- ${failure.route}: ${failure.reasons.join(' | ')}`);
    }
    process.exitCode = 1;
  } else {
    console.log(`\nAuditoria concluída: ${ROUTES.length} rotas sem falha.`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (serverProcess) {
      try {
        serverProcess.kill('SIGTERM');
      } catch {
        // ignora
      }
    }
    if (dataDir) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // ignora
      }
    }
  });