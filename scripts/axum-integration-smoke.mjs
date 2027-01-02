#!/usr/bin/env node
/**
 * Contrato de integração real do backend Axum (sem Express).
 *
 * Sobe o binário `calmon-api` compilado com SQLite temporário e valida:
 *  - health check público;
 *  - autenticação local (rejeita senha inválida, cria sessão válida);
 *  - rota protegida com e sem sessão (401 × 200);
 *  - persistência SQLite entre reinícios do processo;
 *  - erro estruturado (404 JSON) e encerramento limpo do processo.
 *
 * Uso: node scripts/axum-integration-smoke.mjs
 * Binário: CALMON_AXUM_BIN (opcional) ou target/{release,debug}/calmon-api[.exe].
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = process.platform === 'win32' ? 'calmon-api.exe' : 'calmon-api';
const VENV_PYTHON =
  process.platform === 'win32'
    ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, '.venv', 'bin', 'python3');
const PYTHON_BIN =
  process.env.CALMON_PYTHON_BIN || (fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : '');
const WORKER_TOKEN = '0123456789abcdef'.repeat(4);
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2EAdminPassword123!';
const WRITES =
  'skills,notebooks,workflows,workspace,knowledge,packs,maestro,remote-control,studios,studio-extensions,agents,chat,security,auth,voice,assistant,brain,integrations,models,brand-kits,presentations';

function axumBinary() {
  if (process.env.CALMON_AXUM_BIN) return process.env.CALMON_AXUM_BIN;
  const candidates = [
    path.join(ROOT, 'src-rust', 'target', 'release', EXE),
    path.join(ROOT, 'src-rust', 'target', 'debug', EXE),
    path.join(ROOT, 'src-tauri', 'binaries', `${process.platform === 'win32' ? 'calmon-api-x86_64-pc-windows-msvc.exe' : 'calmon-api'}`),
  ].filter((candidate) => fs.existsSync(candidate));
  if (candidates.length === 0) {
    throw new Error('Binário calmon-api não encontrado. Rode cargo build -p calmon-api --manifest-path src-rust/Cargo.toml');
  }
  // O mais recente vence.
  return candidates
    .map((candidate) => ({ candidate, mtime: fs.statSync(candidate).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0].candidate;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, logs) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Axum encerrou antes do health check (código ${child.exitCode}).\n${logs.join('')}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/system/health`);
      if (response.ok) return;
    } catch {
      // ainda subindo
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Axum não respondeu health em 60s.\n${logs.join('')}`);
}

function startBackend(binary, port, dataDir, workerPort, logs) {
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      CALMON_AXUM_PORT: String(port),
      CALMON_AXUM_STANDALONE: '1',
      CALMON_SQLITE_AUTO_MIGRATE: '1',
      // O Worker Python sobe junto com o Axum (autostart).
      CALMON_ENABLE_PYTHON_WORKER: '1',
      CALMON_PYTHON_WORKER_ROOT: ROOT,
      CALMON_APP_ROOT: dataDir,
      INTERNAL_WORKER_TOKEN: WORKER_TOKEN,
      PYTHON_SIDECAR_URL: `http://127.0.0.1:${workerPort}`,
      ...(PYTHON_BIN ? { CALMON_PYTHON_BIN: PYTHON_BIN } : {}),
      CALMON_RUST_WRITES: WRITES,
      SQLITE_DATA_DIR: dataDir,
      ADMIN_PASSWORD,
      JWT_SECRET: '0123456789abcdef'.repeat(4),
      KEYVAULT_MASTER_KEY: 'fedcba9876543210'.repeat(4),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  return child;
}

async function stopBackend(child) {
  if (child.exitCode !== null) return;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, sleep(3_000)]);
  if (child.exitCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
    await Promise.race([exited, sleep(3_000)]);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function cookieHeader(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((cookie) => cookie.split(';')[0]).join('; ');
}

async function login(base) {
  const response = await fetch(`${base}/api/v1/auth/password-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const body = await response.json().catch(() => ({}));
  assert(response.status === 200, `login admin falhou: ${response.status} ${JSON.stringify(body)}`);
  const cookies = cookieHeader(response);
  assert(cookies.includes('calmon_session='), 'login não devolveu cookie de sessão');
  const csrf = /calmon_csrf=([^;]+)/.exec(cookies)?.[1] ?? '';
  return { cookies, csrf };
}

async function waitForWorker(base, session, child, logs) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Axum encerrou esperando o Worker Python (código ${child.exitCode}).\n${logs.join('')}`);
    }
    const response = await fetch(`${base}/api/v1/brain/python/status`, {
      headers: { cookie: session.cookies },
    });
    if (response.status === 200) {
      const body = await response.json();
      if (body.worker?.status === 'online') return body;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Worker Python não ficou online em 20s.\n${logs.join('')}`);
}

async function main() {
  const binary = axumBinary();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-smoke-'));
  const port = await freePort();
  const workerPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  console.log(`[smoke] binário: ${binary}`);
  console.log(`[smoke] porta: ${port} · worker: ${workerPort} · dados: ${dataDir}`);

  let child = startBackend(binary, port, dataDir, workerPort, logs);
  let ok = false;
  let lastSession = null;
  try {
    await waitForHealth(base, child, logs);
    console.log('✓ health público');

    const health = await fetch(`${base}/api/v1/system/health`).then((r) => r.json());
    assert(health.status === 'healthy', `health inesperado: ${JSON.stringify(health)}`);

    const unauth = await fetch(`${base}/api/v1/auth/me`);
    assert(unauth.status === 401, `rota protegida sem sessão deveria ser 401, veio ${unauth.status}`);
    console.log('✓ autenticação obrigatória (401 sem sessão)');

    const badLogin = await fetch(`${base}/api/v1/auth/password-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'admin', password: 'senha-errada' }),
    });
    assert(badLogin.status === 401, `login inválido deveria ser 401, veio ${badLogin.status}`);
    console.log('✓ login inválido rejeitado');

    const session = await login(base);
    lastSession = session;
    const me = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: session.cookies } });
    assert(me.status === 200, `/auth/me autenticado deveria ser 200, veio ${me.status}`);
    const meBody = await me.json();
    assert(meBody.username === 'admin', `/auth/me inesperado: ${JSON.stringify(meBody)}`);
    console.log('✓ sessão local + /auth/me');

    // Worker Python sobe junto com o Axum (autostart) e responde online.
    const workerStatus = await waitForWorker(base, session, child, logs);
    assert(
      workerStatus.worker?.status === 'online',
      `Worker Python deveria estar online: ${JSON.stringify(workerStatus).slice(0, 400)}`,
    );
    const sidecar = await fetch(`${base}/api/v1/system/sidecar`, {
      headers: { cookie: session.cookies },
    });
    const sidecarBody = await sidecar.json().catch(() => ({}));
    assert(
      sidecar.status === 200 && ['running', 'external'].includes(sidecarBody.state),
      `/system/sidecar inesperado: ${sidecar.status} ${JSON.stringify(sidecarBody)}`,
    );
    console.log(`✓ Worker Python online (sidecar ${sidecarBody.state})`);

    const errorRoute = await fetch(`${base}/api/v1/rota-que-nao-existe`);
    const errorBody = await errorRoute.json().catch(() => ({}));
    assert(
      [404, 501].includes(errorRoute.status),
      `rota inexistente deveria ser 404/501, veio ${errorRoute.status}`,
    );
    assert(
      errorBody.error || errorBody.detail,
      `erro deveria ter corpo JSON estruturado: ${JSON.stringify(errorBody)}`,
    );
    console.log(`✓ erro estruturado (${errorRoute.status})`);

    // Cria um recurso persistido no SQLite via rota de escrita nativa.
    const headers = {
      cookie: session.cookies,
      'content-type': 'application/json',
      Origin: base,
      'x-csrf-token': session.csrf,
    };
    const created = await fetch(`${base}/api/v1/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Smoke Axum Persistencia',
        description: 'workflow do contrato de integração',
        nodes: [{ id: 'n1', type: 'trigger', label: 'Início' }],
        edges: [],
      }),
    });
    const createdBody = await created.json().catch(() => ({}));
    assert(
      created.status === 201 || created.status === 200,
      `criação de workflow falhou: ${created.status} ${JSON.stringify(createdBody)}`,
    );
    const workflowId = createdBody.workflow?.id ?? createdBody.id;
    assert(workflowId, `resposta sem id de workflow: ${JSON.stringify(createdBody)}`);
    console.log(`✓ escrita SQLite (workflow ${workflowId})`);

    // Encerra o Worker Python antes do restart para validar o ciclo de vida.
    const stopSidecar = await fetch(`${base}/api/v1/system/sidecar/stop`, {
      method: 'POST',
      headers: {
        cookie: session.cookies,
        Origin: base,
        'x-csrf-token': session.csrf,
      },
    });
    assert(stopSidecar.status === 200, `stop do sidecar falhou: ${stopSidecar.status}`);

    // Reinicia o processo apontando para o mesmo diretório de dados.
    await stopBackend(child);
    child = startBackend(binary, port, dataDir, workerPort, logs);
    await waitForHealth(base, child, logs);
    const session2 = await login(base);
    lastSession = session2;
    await waitForWorker(base, session2, child, logs);
    console.log('✓ Worker Python sobe de novo após restart');
    const list = await fetch(`${base}/api/v1/workflows`, {
      headers: { cookie: session2.cookies },
    });
    assert(list.status === 200, `listagem após restart deveria ser 200, veio ${list.status}`);
    const listBody = await list.json();
    const items = listBody.workflows ?? listBody.items ?? listBody;
    assert(
      Array.isArray(items) && items.some((item) => item.id === workflowId),
      `workflow não persistiu após restart: ${JSON.stringify(listBody).slice(0, 400)}`,
    );
    console.log('✓ persistência SQLite entre reinícios');

    if (lastSession) {
      await fetch(`${base}/api/v1/system/sidecar/stop`, {
        method: 'POST',
        headers: {
          cookie: lastSession.cookies,
          Origin: base,
          'x-csrf-token': lastSession.csrf,
        },
      }).catch(() => undefined);
    }
    await stopBackend(child);
    assert(child.exitCode !== null || child.signalCode !== null, 'backend não encerrou após sinal de término');
    console.log('✓ encerramento do backend');
    ok = true;
    console.log('\nContrato de integração Axum aprovado.');
  } finally {
    await stopBackend(child);
    if (!ok) {
      console.error('\n--- logs do backend ---');
      console.error(logs.join('').slice(-4000));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`\n✗ ${error.message}`);
  process.exit(1);
});
