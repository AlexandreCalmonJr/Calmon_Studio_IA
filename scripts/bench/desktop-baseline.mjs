#!/usr/bin/env node
/**
 * Baseline desktop (Electron → Tauri, Fase 1) — harness reprodutível.
 *
 * Mede o app desktop (Electron via Playwright), o shell Tauri 2 em modo dev ou,
 * quando o binário do Electron não está disponível, o servidor embarcado
 * (dist-server/server.mjs) que o Electron executa. Cada cenário roda N vezes
 * (padrão 3) em instâncias novas, com diretório de dados temporário, porta livre
 * e árvore de processos própria.
 *
 * Uso:
 *   node scripts/bench/desktop-baseline.mjs --quick
 *   node scripts/bench/desktop-baseline.mjs --scenarios=A,B,F,G --runs=3
 *   node scripts/bench/desktop-baseline.mjs --target=electron --scenarios=A,C,H
 *   node scripts/bench/desktop-baseline.mjs --target=tauri --scenarios=A,B,F,G,H
 *   node scripts/bench/desktop-baseline.mjs --target=tauri --dry-run
 *
 * Nada aqui mata processos que o harness não iniciou.
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import {
  concatSamples,
  flattenNumbers,
  percentile,
  round,
  summarize,
  summarizeLatency,
} from './lib/metrics.mjs';
import {
  collectGitInfo,
  collectProcessTree,
  collectSystemMetadata,
  detectElectronRuntime,
  detectPlaywright,
  detectTauriRuntime,
  getFreePort,
  isPortAvailable,
  listProcesses,
  readJsonIfExists,
  removeDirWithRetry,
  sleep,
  withTimeout,
} from './lib/platform.mjs';
import { establishBenchSession, measureEndpoint, requestJson, waitForReady } from './lib/http.mjs';
import {
  detectAiProviders,
  measureSseRequest,
  PROVIDER_ENV_VARS,
  providerEnvFromProcess,
  summarizeSseMeasurements,
} from './lib/ai-stream.mjs';
import { writeReports } from './lib/report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const isWindows = process.platform === 'win32';
const execFileAsync = promisify(execFile);

const ADMIN_PASSWORD = 'BenchAdminPassword123!';
const NEW_ADMIN_PASSWORD = 'BenchAdminPassword456!';
const SCENARIO_ORDER = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const SCENARIO_META = {
  A: { name: 'cold-start', metricLabel: 'Tempo até /readyz responder' },
  B: { name: 'idle', metricLabel: 'RSS/CPU em repouso (2 e 10 min)' },
  C: { name: 'navigation-10-modules', metricLabel: 'Navegação de 10 módulos (UI)' },
  D: { name: 'chat-streaming', metricLabel: 'Chat em streaming (backend SSE, sem UI)' },
  E: { name: 'agent-execution', metricLabel: 'Execução de agente (backend SSE, sem UI)' },
  F: { name: 'rag-embeddings', metricLabel: 'RAG/embeddings locais' },
  G: { name: 'sqlite-operations', metricLabel: 'Operações SQLite via API' },
  H: { name: 'shutdown-restart', metricLabel: 'Encerramento e reinício' },
};
const DEFAULT_MODULE_TABS = ['overview', 'chat', 'agents', 'knowledge', 'models', 'tasks', 'skills', 'workflows', 'settings', 'server_logs'];
const SQLITE_ENDPOINTS = [
  { name: 'chat_sessions', method: 'GET', path: '/api/v1/chat/sessions' },
  { name: 'audit_logs', method: 'GET', path: '/api/v1/audit/logs' },
  { name: 'chat_runs_stats', method: 'GET', path: '/api/v1/chat/runs/stats' },
  { name: 'brain_memories', method: 'GET', path: '/api/v1/brain/memories' },
  {
    name: 'knowledge_index_write',
    method: 'POST',
    path: '/api/v1/knowledge/index-text',
    bodyFactory: (index) => ({ doc_name: `sqlite-bench-${index}.md`, category: 'bench', content: `sqlite write ${index}` }),
  },
];

const LIMITATIONS = [
  'RSS é a soma de WorkingSetSize por processo; páginas compartilhadas são contadas mais de uma vez. Use para comparar execuções, não como consumo físico absoluto.',
  'A árvore de processos é amostrada via PowerShell/CIM (~1 s por amostra); processos de vida curta podem escapar entre amostras.',
  '"Cold start" não descarta cache do SO entre execuções; a primeira execução tende a ser mais lenta que as seguintes.',
  'No alvo server, o encerramento no Windows é TerminateProcess: o SO não entrega SIGTERM de verdade. Shutdown gracioso só é medido no alvo Electron/Playwright.',
  'O alvo server mede o servidor embarcado sem shell Electron/renderer; não substitui a linha de base completa do app desktop.',
  'Quick encurta janelas, iterações e usa 1 execução: é smoke test, não conclusão de baseline.',
  'p95/p99 com poucas iterações são indicativos; o relatório expõe n, mínimo, máximo, IQR e MAD.',
  'Nenhum provedor de IA é configurado pelo harness: D/E só medem quando o operador já tem uma chave no ambiente (NVIDIA_API_KEY, GEMINI_API_KEY, ...) e medem o backend Express via SSE, não o paint da UI.',
  'D/E: "tokens recebidos" são eventos de token SSE (os provedores podem agrupar vários tokens por evento); TTFT é o ms até o primeiro evento de token e tokens/s usa eventos de token, não a contagem exata do tokenizador do modelo.',
  'D/E herdam as chaves de provedor do ambiente do operador apenas no processo sob teste; os valores nunca aparecem em logs ou relatórios. Os demais cenários continuam sem provedor para manter a medição determinística.',
  'No alvo Electron o app sobe em modo E2E (janela oculta, sem tray/updater), conforme tests/e2e-electron; o custo do Playwright no startup está incluído.',
  'Cenários de UI exigem binário do Electron + Playwright; sem eles, ficam requires-follow-up em vez de números inventados.',
  'No alvo tauri o shell roda em modo dev (build debug) reutilizando um backend Node externo via CALMON_TAURI_DEV_URL; a janela real do WebView2 é aberta e não é dirigida por automação de UI.',
  'Startup no alvo tauri vai até /readyz responder e os processos shell Tauri + WebView2 existirem; não mede paint do DOM nem interatividade do renderer.',
  'No alvo tauri o backend roda com NODE_ENV=production (mesmo bundle do alvo server/Electron), não com o middleware Vite do `npm run dev`; compare entre alvos com isso em mente.',
  'No alvo tauri, C (navegação) fica requires-follow-up (sem driver de UI WebView2); D/E medem o backend Node compartilhado via SSE quando há provedor, sem paint da UI.',
  'Porta 3000 ocupada aborta o alvo tauri: o devUrl do shell é fixo em http://localhost:3000 (src-tauri/tauri.conf.json), então o backend precisa dela e o harness nunca reaproveita um servidor/app já em execução.',
  'No alvo tauri, APPDATA/LOCALAPPDATA/WEBVIEW2_USER_DATA_FOLDER apontam para o diretório temporário da execução; logs do plugin Tauri podem escapar do isolamento.',
  'Encerramento do alvo tauri: WM_CLOSE é postado direto no HWND das janelas top-level do processo raiz (EnumWindows, inclusive ocultas); sem HWND ou sem saída da raiz no timeout, a árvore é forçada com taskkill e os órfãos são verificados. shutdownMs mede WM_CLOSE→saída da raiz, sem o custo de subir o PowerShell.',
];

function log(message) {
  console.log(`[bench] ${message}`);
}

function parseArgs(argv) {
  const options = {
    scenarios: null,
    runs: null,
    iterations: null,
    aiIterations: null,
    aiModel: null,
    streamTimeout: null,
    agentRole: null,
    quick: false,
    out: null,
    target: 'auto',
    keepData: false,
    verbose: false,
    dryRun: false,
    help: false,
  };
  const explicit = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const hasInlineValue = arg.includes('=');
    const inlineValue = hasInlineValue ? arg.slice(arg.indexOf('=') + 1) : null;
    const readValue = () => {
      if (hasInlineValue) return inlineValue;
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`faltou valor para ${arg}`);
      index += 1;
      return next;
    };
    if (arg === '--quick') options.quick = true;
    else if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--scenarios' || arg.startsWith('--scenarios=')) {
      options.scenarios = readValue();
      explicit.add('scenarios');
    } else if (arg === '--runs' || arg.startsWith('--runs=')) {
      options.runs = Number(readValue());
      explicit.add('runs');
    } else if (arg === '--iterations' || arg.startsWith('--iterations=')) {
      options.iterations = Number(readValue());
      explicit.add('iterations');
    } else if (arg === '--ai-iterations' || arg.startsWith('--ai-iterations=')) {
      options.aiIterations = Number(readValue());
      explicit.add('aiIterations');
    } else if (arg === '--ai-model' || arg.startsWith('--ai-model=')) {
      options.aiModel = readValue();
      explicit.add('aiModel');
    } else if (arg === '--stream-timeout' || arg.startsWith('--stream-timeout=')) {
      options.streamTimeout = Number(readValue());
      explicit.add('streamTimeout');
    } else if (arg === '--agent-role' || arg.startsWith('--agent-role=')) {
      options.agentRole = readValue();
      explicit.add('agentRole');
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      options.out = readValue();
      explicit.add('out');
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      options.target = readValue();
      explicit.add('target');
    } else {
      throw new Error(`argumento desconhecido: ${arg}`);
    }
  }
  return { options, explicit };
}

function printHelp() {
  console.log(`Baseline desktop Electron → Tauri (Fase 1)

Uso: node scripts/bench/desktop-baseline.mjs [flags]

  --scenarios=A,B,F   cenários a executar (padrão: A,B,C,D,E,F,G,H)
  --runs=3            execuções por cenário (padrão 3; quick usa 1)
  --iterations=25     iterações de latência por endpoint (quick usa 5)
  --ai-iterations=3   iterações de streaming SSE em D/E (quick usa 1)
  --ai-model=MODELO   modelo opcional enviado em D/E (padrão: o do provedor)
  --stream-timeout=180000  timeout total de cada stream SSE em ms
  --agent-role=calmon_master  agente usado no cenário E
  --quick             smoke test curto (1 execução, janelas encurtadas)
  --out=bench-results diretório de saída (JSON + Markdown)
  --target=auto       auto | server | electron | tauri
  --dry-run           mostra o plano (alvo, portas, cenários) sem iniciar nada
  --keep-data         mantém diretórios temporários de dados
  --verbose           log detalhado
  -h, --help          esta ajuda

Cenários: A cold-start, B idle, C navegação, D chat streaming, E agente,
F RAG/embeddings, G SQLite, H encerramento/reinício.`);
}

function parseScenarios(raw) {
  if (!raw) return [...SCENARIO_ORDER];
  const list = raw
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  for (const id of list) {
    if (!SCENARIO_ORDER.includes(id)) throw new Error(`cenário inválido: ${id} (válidos: ${SCENARIO_ORDER.join(',')})`);
  }
  return [...new Set(list)].sort((a, b) => SCENARIO_ORDER.indexOf(a) - SCENARIO_ORDER.indexOf(b));
}

function positiveInteger(value, flag, fallback) {
  if (value === null || value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) throw new Error(`${flag} precisa ser um inteiro positivo`);
  return value;
}

// ---------------------------------------------------------------------------
// Alvos: servidor embarcado e Electron via Playwright
// ---------------------------------------------------------------------------

class TargetStartError extends Error {
  constructor(message, logTail = '') {
    super(message);
    this.name = 'TargetStartError';
    this.logTail = String(logTail || '').slice(-4000);
  }
}

function resolveServerEntry(repoRoot) {
  const bundle = path.join(repoRoot, 'dist-server', 'server.mjs');
  if (fs.existsSync(bundle)) {
    return { mode: 'bundle', command: process.execPath, args: [bundle], description: 'node dist-server/server.mjs', bundlePath: bundle };
  }
  const source = path.join(repoRoot, 'server.ts');
  if (!fs.existsSync(source)) throw new Error('nem dist-server/server.mjs nem server.ts existem');
  return { mode: 'source', command: process.execPath, args: ['--import', 'tsx', source], description: 'node --import tsx server.ts', bundlePath: null };
}

function newestMtimeMs(targets) {
  let newest = 0;
  const visit = (target) => {
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) visit(path.join(target, entry));
    } else {
      newest = Math.max(newest, stat.mtimeMs);
    }
  };
  for (const target of targets) visit(target);
  return newest;
}

function checkBundleFreshness(repoRoot, bundlePath) {
  const bundleMtime = fs.statSync(bundlePath).mtimeMs;
  const sourcesMtime = newestMtimeMs([path.join(repoRoot, 'server.ts'), path.join(repoRoot, 'server'), path.join(repoRoot, 'frontend-antigo')]);
  if (sourcesMtime > bundleMtime + 1000) {
    return `dist-server/server.mjs (${new Date(bundleMtime).toISOString()}) está mais antigo que as fontes (${new Date(sourcesMtime).toISOString()}); rode o build do servidor antes de medir.`;
  }
  return null;
}

function checkTauriFreshness(repoRoot, executablePath) {
  try {
    const exeMtime = fs.statSync(executablePath).mtimeMs;
    const sourcesMtime = newestMtimeMs([
      path.join(repoRoot, 'src-tauri', 'src'),
      path.join(repoRoot, 'src-tauri', 'Cargo.toml'),
      path.join(repoRoot, 'src-tauri', 'tauri.conf.json'),
    ]);
    if (sourcesMtime > exeMtime + 1000) {
      return `executável Tauri (${new Date(exeMtime).toISOString()}) está mais antigo que as fontes (${new Date(sourcesMtime).toISOString()}); rode \`npm run desktop:tauri:dev\` ou \`cargo build\` em src-tauri antes de medir.`;
    }
  } catch {
    // stat indisponível: a detecção já reporta ausência do exe
  }
  return null;
}

function sanitizedBaseEnv() {
  const env = { ...process.env };
  for (const key of [
    'DATABASE_URL',
    'PGHOST',
    'PGPORT',
    'PGUSER',
    'PGPASSWORD',
    'PGDATABASE',
    'calmon_ALLOW_LAN',
    'calmon_ADMIN_TOKEN',
    'calmon_BOOTSTRAP_TOKEN',
    'CALMON_USER_DATA_DIR',
    'CALMON_APP_ROOT',
    'CALMON_APP_VERSION',
    'PORT',
    'HOST',
    'STATIC_DIST_DIR',
    'SQLITE_DATA_DIR',
    'JWT_SECRET',
    'KEYVAULT_MASTER_KEY',
  ]) {
    delete env[key];
  }
  // Chaves de provedores de IA só entram em D/E (ver providerEnvFromProcess).
  for (const name of PROVIDER_ENV_VARS) delete env[name];
  return env;
}

function buildServerEnv(ctx, { port, dataDir, inheritProviderEnv = false }) {
  const env = sanitizedBaseEnv();
  Object.assign(env, {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    SQLITE_DATA_DIR: dataDir,
    STATIC_DIST_DIR: path.join(REPO_ROOT, 'dist'),
    CALMON_APP_ROOT: REPO_ROOT,
    CALMON_ENABLE_PYTHON_WORKER: '0',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    KEYVAULT_MASTER_KEY: crypto.randomBytes(32).toString('hex'),
    ADMIN_PASSWORD,
    CALMON_APP_VERSION: ctx.appVersion || 'bench',
    CALMON_BENCH: '1',
  });
  // Somente D/E herdam provedores; sem chave o cenário fica requires-follow-up.
  if (inheritProviderEnv) Object.assign(env, providerEnvFromProcess());
  return env;
}

function buildElectronEnv(ctx, { userDataDir, inheritProviderEnv = false }) {
  const env = sanitizedBaseEnv();
  Object.assign(env, {
    NODE_ENV: 'production',
    CALMON_E2E: '1',
    CALMON_USER_DATA_DIR: userDataDir,
    CALMON_ENABLE_PYTHON_WORKER: '0',
    CALMON_DISABLE_GPU: '1',
    ADMIN_PASSWORD,
  });
  if (inheritProviderEnv) Object.assign(env, providerEnvFromProcess());
  return env;
}

function createLogCollector(child, limit = 20_000) {
  let stdout = '';
  let stderr = '';
  child?.stdout?.on?.('data', (data) => {
    stdout = (stdout + data.toString('utf8')).slice(-limit);
  });
  child?.stderr?.on?.('data', (data) => {
    stderr = (stderr + data.toString('utf8')).slice(-limit);
  });
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    tail: (chars = 4000) => (`${stdout}\n${stderr}`).trim().slice(-chars),
  };
}

async function waitForChildExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return true;
    await sleep(50);
  }
  return child.exitCode !== null || child.signalCode !== null;
}

async function startServerTarget(ctx, opts = {}) {
  const ownDataDir = !opts.dataDir;
  const entry = resolveServerEntry(REPO_ROOT);
  const port = opts.port || (await getFreePort());
  const dataDir = opts.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-bench-'));
  const startedAt = performance.now();
  let child;
  try {
    child = spawn(entry.command, entry.args, {
      cwd: REPO_ROOT,
      env: buildServerEnv(ctx, { port, dataDir, inheritProviderEnv: Boolean(opts.inheritProviderEnv) }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    if (ownDataDir) await removeDirWithRetry(dataDir);
    throw new TargetStartError(`falha ao iniciar o servidor: ${error.message}`);
  }

  const logs = createLogCollector(child);
  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
  });

  try {
    await waitForReady(`http://127.0.0.1:${port}`, {
      timeoutMs: ctx.startupTimeoutMs,
      isAlive: () => !spawnError && child.exitCode === null && child.signalCode === null,
    });
  } catch (error) {
    try {
      child.kill('SIGKILL');
    } catch {
      // processo pode já ter saído
    }
    await waitForChildExit(child, 5_000);
    if (ownDataDir) await removeDirWithRetry(dataDir);
    throw new TargetStartError(`${error.message}${spawnError ? ` · spawn: ${spawnError.message}` : ''}`, logs.tail());
  }

  const readyMs = performance.now() - startedAt;
  if (ctx.keepData) log(`dados preservados (--keep-data): ${dataDir}`);
  let stopped = false;
  const target = {
    kind: 'server',
    baseUrl: `http://127.0.0.1:${port}`,
    rootPid: child.pid,
    child,
    page: null,
    electronApp: null,
    dataDir,
    ownDataDir,
    readyMs,
    entry,
    logs,
    async stop({ keepData = false } = {}) {
      if (stopped) return { ms: 0, exitCode: child.exitCode, signal: child.signalCode, graceful: false, forced: false, cleanup: null };
      stopped = true;
      const startedStop = performance.now();
      let forced = false;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        if (!(await waitForChildExit(child, 15_000))) {
          forced = true;
          try {
            child.kill('SIGKILL');
          } catch {
            // já saiu
          }
          await waitForChildExit(child, 5_000);
        }
      }
      const ms = performance.now() - startedStop;
      const cleanup = !keepData && ownDataDir ? await removeDirWithRetry(dataDir) : null;
      ACTIVE_TARGETS.delete(target);
      return {
        ms,
        exitCode: child.exitCode,
        signal: child.signalCode,
        graceful: !isWindows,
        forced,
        windowsTerminate: isWindows,
        cleanup,
      };
    },
  };
  ACTIVE_TARGETS.add(target);
  return target;
}

async function startElectronTarget(ctx, opts = {}) {
  if (!ctx.electron.available) throw new TargetStartError(ctx.electron.reason || 'Electron indisponível');
  if (!ctx.playwright.available) throw new TargetStartError(ctx.playwright.reason || 'Playwright indisponível');

  let playwright;
  try {
    playwright = await import('playwright');
  } catch (error) {
    throw new TargetStartError(`playwright não pôde ser importado: ${error.message}`);
  }

  const ownDataDir = !opts.dataDir;
  const userDataDir = opts.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-bench-electron-'));
  const startedAt = performance.now();
  let electronApp = null;
  try {
    electronApp = await playwright._electron.launch({
      args: [REPO_ROOT],
      cwd: REPO_ROOT,
      env: buildElectronEnv(ctx, { userDataDir, inheritProviderEnv: Boolean(opts.inheritProviderEnv) }),
      timeout: ctx.startupTimeoutMs,
    });
    const page = await electronApp.firstWindow({ timeout: ctx.startupTimeoutMs });
    await page.waitForURL(/127\.0\.0\.1:\d+/, { timeout: ctx.startupTimeoutMs });
    const baseUrl = new URL(page.url()).origin;
    const rootPid = electronApp.process().pid;
    const logs = createLogCollector(electronApp.process());
    await waitForReady(baseUrl, { timeoutMs: ctx.startupTimeoutMs, isAlive: () => !electronApp.process().killed });
    const readyMs = performance.now() - startedAt;
    if (ctx.keepData) log(`dados preservados (--keep-data): ${userDataDir}`);

    let stopped = false;
    const target = {
      kind: 'electron',
      baseUrl,
      rootPid,
      child: null,
      page,
      electronApp,
      dataDir: userDataDir,
      ownDataDir,
      readyMs,
      entry: { description: 'playwright _electron.launch' },
      logs,
      async stop({ keepData = false } = {}) {
        if (stopped) return { ms: 0, graceful: false, forced: false, cleanup: null };
        stopped = true;
        const startedStop = performance.now();
        let graceful = false;
        let forced = false;
        try {
          await withTimeout(electronApp.close(), 20_000, 'fechamento do Electron');
          graceful = true;
        } catch {
          forced = true;
          try {
            electronApp.process().kill();
          } catch {
            // processo já saiu
          }
          await sleep(1_000);
        }
        const ms = performance.now() - startedStop;
        const cleanup = !keepData && ownDataDir ? await removeDirWithRetry(userDataDir) : null;
        ACTIVE_TARGETS.delete(target);
        return { ms, graceful, forced, cleanup };
      },
    };
    ACTIVE_TARGETS.add(target);
    return target;
  } catch (error) {
    try {
      if (electronApp) await withTimeout(electronApp.close(), 10_000, 'cleanup do Electron');
    } catch {
      try {
        electronApp?.process().kill();
      } catch {
        // já saiu
      }
    }
    if (ownDataDir) await removeDirWithRetry(userDataDir);
    throw new TargetStartError(`Electron não ficou pronto: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Alvo Tauri: shell Tauri 2 em modo dev + backend Node externo controlado
// ---------------------------------------------------------------------------

const TAURI_DEV_PORT = 3000;

/**
 * Ambiente do shell Tauri. Redireciona tudo o que o shell/WebView2 grava para o
 * diretório temporário da execução (APPDATA/LOCALAPPDATA/WEBVIEW2_USER_DATA_FOLDER)
 * e aponta o endpoint de dev para o backend iniciado pelo harness.
 */
function buildTauriEnv({ devUrl, runDir }) {
  const env = sanitizedBaseEnv();
  const dirs = {
    appData: path.join(runDir, 'appdata'),
    localAppData: path.join(runDir, 'localappdata'),
    webview2: path.join(runDir, 'webview2'),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  Object.assign(env, {
    CALMON_TAURI_DEV_URL: devUrl,
    CALMON_BENCH_MODE: '1',
    WEBVIEW2_USER_DATA_FOLDER: dirs.webview2,
    APPDATA: dirs.appData,
    LOCALAPPDATA: dirs.localAppData,
    CALMON_ENABLE_PYTHON_WORKER: '0',
  });
  if (!isWindows) {
    env.XDG_DATA_HOME = path.join(runDir, 'xdg-data');
    env.XDG_CONFIG_HOME = path.join(runDir, 'xdg-config');
    env.XDG_CACHE_HOME = path.join(runDir, 'xdg-cache');
  }
  return { env, dirs };
}

/** Espera o exe Tauri e ao menos um processo WebView2 aparecerem na árvore. */
async function waitForTauriShell({ rootPid, timeoutMs, isAlive }) {
  const started = performance.now();
  let lastTree = null;
  let lastError = null;
  while (performance.now() - started < timeoutMs) {
    if (typeof isAlive === 'function' && !isAlive()) {
      throw new Error('processo do shell Tauri encerrou antes da janela/WebView2 iniciar');
    }
    try {
      const all = await listProcesses();
      const tree = collectProcessTree(all, rootPid);
      lastTree = tree;
      const hasShell = tree.processes.some((proc) => proc.component === 'tauri-shell');
      const hasWebview = tree.processes.some((proc) => proc.component === 'webview2');
      if (hasShell && hasWebview) return { ms: performance.now() - started, tree };
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(
    `shell Tauri/WebView2 não apareceu na árvore do pid ${rootPid} em ${timeoutMs} ms` +
      `${lastTree ? ` (última árvore: ${lastTree.processCount} processos)` : ''}` +
      `${lastError ? ` · ${lastError.message}` : ''}`,
  );
}

async function execTaskkill(args) {
  try {
    await execFileAsync('taskkill', args, { windowsHide: true, timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

async function snapshotTreePids(rootPid) {
  try {
    const all = await listProcesses();
    return collectProcessTree(all, rootPid).processes.map((proc) => proc.pid);
  } catch {
    return [];
  }
}

/** PIDs ainda vivos; null quando a amostragem falhou (não dá para afirmar nada). */
async function pidsAlive(pids) {
  if (!pids.length) return [];
  try {
    const all = await listProcesses();
    const alive = new Set(all.map((proc) => proc.pid));
    return pids.filter((pid) => alive.has(pid));
  } catch {
    return null;
  }
}

/**
 * Envia WM_CLOSE (0x0010) para o HWND das janelas top-level do processo raiz,
 * INCLUSIVE as ocultas (EnumWindows enumera todas), ignorando janelas de
 * console. `taskkill /T` não entrega WM_CLOSE à janela Tauri oculta; o post
 * direto no HWND entrega.
 *
 * As janelas são tentadas em ordem de prioridade ("Tauri Window" primeiro,
 * depois as com título, depois helpers de tray/hotkey/IME) e o post para assim
 * que o processo raiz sai: postar WM_CLOSE em janelas helper antes da principal
 * pode travar o event loop e impedir o encerramento.
 *
 * O Add-Type/PostMessage/WaitForExit roda no mesmo PowerShell e o tempo
 * (Stopwatch) começa imediatamente antes do primeiro post: `ms` é o intervalo
 * real WM_CLOSE → saída do processo raiz, sem o custo de subir o PowerShell.
 */
async function postWmCloseToRootWindows(rootPid, { timeoutMs = 5_000 } = {}) {
  if (!isWindows) return { posted: false, windows: [], exited: false, ms: null, error: 'WM_CLOSE só existe no Windows' };
  const script = `Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class BenchWmClose {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);

  public static string[] Candidates(uint targetPid) {
    List<string> main = new List<string>();
    List<string> titled = new List<string>();
    List<string> rest = new List<string>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid) return true;
      StringBuilder classBuffer = new StringBuilder(256);
      GetClassName(hWnd, classBuffer, 256);
      string className = classBuffer.ToString();
      if (className == "ConsoleWindowClass" || className == "PseudoConsoleWindow") return true;
      StringBuilder titleBuffer = new StringBuilder(512);
      GetWindowText(hWnd, titleBuffer, 512);
      string entry = String.Format("{0}|{1}|{2}|{3}", hWnd.ToInt64(), IsWindowVisible(hWnd) ? "visible" : "hidden", className, titleBuffer.ToString());
      if (className == "Tauri Window") main.Add(entry);
      else if (titleBuffer.Length > 0) titled.Add(entry);
      else rest.Add(entry);
      return true;
    }, IntPtr.Zero);
    List<string> all = new List<string>();
    all.AddRange(main);
    all.AddRange(titled);
    all.AddRange(rest);
    return all.ToArray();
  }

  public static bool PostClose(long hwnd) {
    return PostMessage(new IntPtr(hwnd), 0x0010, IntPtr.Zero, IntPtr.Zero);
  }
}
'@
$proc = Get-Process -Id ${Number(rootPid)} -ErrorAction SilentlyContinue
$budget = ${Number(timeoutMs)}
$watch = [Diagnostics.Stopwatch]::StartNew()
$candidates = @([BenchWmClose]::Candidates(${Number(rootPid)}))
$posted = 0
$exited = $false
foreach ($candidate in $candidates) {
  if ($exited) { break }
  $left = $budget - $watch.ElapsedMilliseconds
  if ($left -le 0) { break }
  $hwnd = [int64]($candidate.Split('|')[0])
  $ok = [BenchWmClose]::PostClose($hwnd)
  if ($ok) { $posted++ }
  "WMCLOSE|$candidate|$(if ($ok) { 'posted' } else { 'failed' })"
  if ($proc -ne $null) { $exited = $proc.WaitForExit([int][Math]::Min(1000, $left)) }
}
if ($posted -gt 0 -and -not $exited -and $proc -ne $null) {
  $left = $budget - $watch.ElapsedMilliseconds
  if ($left -gt 0) { $exited = $proc.WaitForExit([int]$left) }
}
$watch.Stop()
"WMCLOSE_SUMMARY|posted=$posted|exited=$($exited.ToString().ToLower())|elapsedMs=$($watch.ElapsedMilliseconds)"
`;
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: timeoutMs + 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const windows = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('WMCLOSE|')) continue;
      const parts = line.slice('WMCLOSE|'.length).split('|');
      if (parts.length < 5) continue;
      const result = parts[parts.length - 1];
      windows.push({
        hwnd: Number(parts[0]) || null,
        visibility: parts[1],
        className: parts[2],
        title: parts.slice(3, -1).join('|'),
        posted: result === 'posted',
      });
    }
    const summary = stdout.match(/WMCLOSE_SUMMARY\|posted=(\d+)\|exited=(true|false)\|elapsedMs=(\d+)/);
    const posted = windows.some((win) => win.posted);
    return {
      posted,
      windows,
      exited: summary ? summary[2] === 'true' : false,
      ms: summary ? Number(summary[3]) : null,
      error: posted ? null : 'nenhuma janela top-level do processo raiz recebeu WM_CLOSE',
    };
  } catch (error) {
    return { posted: false, windows: [], exited: false, ms: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Encerra SOMENTE a árvore descendente de rootPid (processo iniciado pelo harness).
 *
 * Windows: posta WM_CLOSE no HWND das janelas top-level da raiz (inclusive
 * ocultas) e espera a raiz sair; sem HWND ou sem saída no timeout, cai no
 * `taskkill /T` e depois `/T /F`. Unix: sinal ao process group (o filho é
 * iniciado com detached: true). Ao final confirma que nenhum PID observado
 * sobreviveu; remanescentes são forçados um a um.
 */
async function terminateTree(rootPid, { timeoutMs = 10_000 } = {}) {
  if (!rootPid) {
    return { graceful: false, forced: false, remaining: [], observed: [], shutdownMs: null, wmClose: null };
  }
  const observed = await snapshotTreePids(rootPid);
  const pids = [...new Set([rootPid, ...observed])];

  let wmClose = null;
  let fallbackStarted = null;
  if (isWindows) {
    wmClose = await postWmCloseToRootWindows(rootPid, { timeoutMs });
    if (!wmClose.posted) {
      // Sem HWND: comportamento anterior (taskkill /T tenta WM_CLOSE na árvore).
      fallbackStarted = performance.now();
      await execTaskkill(['/PID', String(rootPid), '/T']);
    }
  } else {
    try {
      process.kill(-rootPid, 'SIGTERM');
    } catch {
      // grupo já saiu
    }
  }

  // Se o WM_CLOSE foi postado e a raiz não saiu dentro do timeout do
  // PowerShell, não há por que esperar de novo: força direto.
  const waitMs = wmClose?.posted && !wmClose.exited ? 0 : timeoutMs;
  const deadline = Date.now() + waitMs;
  let remaining = await pidsAlive(pids);
  // Critério de saída graciosa = processo raiz (shell) encerrado. Processos
  // compartilhados do WebView2 podem sobreviver por instantes e não devem
  // inflar o shutdownMs medido.
  while (remaining && remaining.includes(rootPid) && Date.now() < deadline) {
    await sleep(150);
    remaining = await pidsAlive(pids);
  }
  // Amostragem indisponível: não é possível provar que saiu; força por segurança.
  const verified = remaining !== null;
  const graceful = verified && !remaining.includes(rootPid);

  let forced = false;
  if (!graceful) {
    forced = true;
    if (isWindows) {
      await execTaskkill(['/PID', String(rootPid), '/T', '/F']);
      for (const pid of remaining || pids) await execTaskkill(['/PID', String(pid), '/F']);
    } else {
      try {
        process.kill(-rootPid, 'SIGKILL');
      } catch {
        // já saiu
      }
      for (const pid of remaining || pids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // já saiu
        }
      }
    }
    const forceDeadline = Date.now() + 10_000;
    let after = await pidsAlive(pids);
    while (after && after.length && Date.now() < forceDeadline) {
      await sleep(250);
      after = await pidsAlive(pids);
    }
    remaining = after;
  } else if (remaining.length) {
    // Raiz saiu: dá aos descendentes (WebView2) um curto prazo para drenar
    // sozinhos antes de forçá-los, para `forced` refletir a realidade.
    const drainDeadline = Date.now() + 3_000;
    while (remaining.length && Date.now() < drainDeadline) {
      await sleep(250);
      remaining = await pidsAlive(remaining);
    }
    if (remaining && remaining.length) {
      forced = true;
      for (const pid of remaining) {
        if (isWindows) await execTaskkill(['/PID', String(pid), '/F']);
        else {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // já saiu
          }
        }
      }
      const after = await pidsAlive(remaining);
      remaining = after || [];
    }
  }

  const shutdownMs =
    wmClose?.posted && wmClose.exited
      ? wmClose.ms
      : graceful && fallbackStarted !== null
        ? Math.round(performance.now() - fallbackStarted)
        : null;

  if (remaining && remaining.length) log(`aviso: processos remanescentes após encerramento: ${remaining.join(', ')}`);
  return { graceful, forced, remaining: remaining || [], observed: pids, shutdownMs, wmClose };
}

async function startTauriTarget(ctx, opts = {}) {
  if (!ctx.tauri?.available) throw new TargetStartError(ctx.tauri?.reason || 'Tauri indisponível');
  if (!(await isPortAvailable(TAURI_DEV_PORT))) {
    throw new TargetStartError(
      `porta ${TAURI_DEV_PORT} ocupada: encerre o servidor de dev (npm run dev) ou o app Calmon Studio em execução antes de medir o alvo tauri`,
    );
  }

  const ownDataDir = !opts.dataDir;
  const runDir = opts.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-bench-tauri-'));
  const startedAt = performance.now();
  let backend = null;
  let child = null;
  let logs = null;

  try {
    // O devUrl do shell Tauri é fixo em http://localhost:3000 (tauri.conf.json);
    // por isso o backend sobe na 3000, já verificada livre acima.
    backend = await startServerTarget(ctx, {
      dataDir: path.join(runDir, 'sqlite'),
      port: TAURI_DEV_PORT,
      inheritProviderEnv: Boolean(opts.inheritProviderEnv),
    });
    const { env } = buildTauriEnv({ devUrl: backend.baseUrl, runDir });
    child = spawn(ctx.tauri.executablePath, [], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !isWindows,
    });
    logs = createLogCollector(child);
    PENDING_SHELLS.add(child.pid);
    let spawnError = null;
    child.on('error', (error) => {
      spawnError = error;
    });

    const shell = await waitForTauriShell({
      rootPid: child.pid,
      timeoutMs: ctx.startupTimeoutMs,
      isAlive: () => !spawnError && child.exitCode === null && child.signalCode === null,
    });

    const readyMs = performance.now() - startedAt;
    if (ctx.keepData) log(`dados preservados (--keep-data): ${runDir}`);
    const knownTreePids = [...new Set(shell.tree.processes.map((proc) => proc.pid))];
    let stopped = false;
    const target = {
      kind: 'tauri',
      baseUrl: backend.baseUrl,
      rootPid: child.pid,
      treeRoots: [child.pid, backend.rootPid],
      child,
      backend,
      page: null,
      electronApp: null,
      dataDir: runDir,
      ownDataDir,
      readyMs,
      startupToReadyzMs: backend.readyMs,
      shellStartupMs: shell.ms,
      shellTree: shell.tree,
      entry: { description: `${ctx.tauri.executablePath} + ${backend.entry.description}` },
      logs,
      async stop({ keepData = false } = {}) {
        if (stopped) return { ms: 0, graceful: false, forced: false, cleanup: null };
        stopped = true;
        const startedStop = performance.now();
        let tree = { graceful: false, forced: false, remaining: [], shutdownMs: null, wmClose: null };
        if (child && child.exitCode === null && child.signalCode === null) {
          tree = await terminateTree(child.pid, { timeoutMs: 5_000 });
          if (isWindows && tree.wmClose && !tree.wmClose.posted) {
            ctx.warnings.push(
              `Alvo tauri: WM_CLOSE não pôde ser entregue (${tree.wmClose.error || 'HWND não encontrado'}); encerramento caiu no taskkill /T.`,
            );
          }
        } else if (knownTreePids.length) {
          // Shell já saiu (crash): garante que nenhum descendente observado no
          // startup sobreviveu. Só toca em PIDs que eram comprovadamente nossos.
          const alive = await pidsAlive(knownTreePids);
          if (alive && alive.length) {
            for (const pid of alive) {
              if (isWindows) await execTaskkill(['/PID', String(pid), '/F']);
              else {
                try {
                  process.kill(pid, 'SIGKILL');
                } catch {
                  // já saiu
                }
              }
            }
            const after = await pidsAlive(alive);
            tree = { graceful: false, forced: true, remaining: after || [], shutdownMs: null, wmClose: null };
          }
        }
        const backendStop = backend ? await backend.stop({ keepData: true }) : null;
        const ms = performance.now() - startedStop;
        const cleanup = !keepData && ownDataDir ? await removeDirWithRetry(runDir) : null;
        ACTIVE_TARGETS.delete(target);
        return {
          ms,
          shutdownMs: tree.shutdownMs ?? null,
          graceful: tree.graceful,
          forced: tree.forced,
          wmClose: tree.wmClose ?? null,
          orphans: tree.remaining,
          backend: backendStop,
          windowsTerminate: isWindows,
          cleanup,
        };
      },
    };
    ACTIVE_TARGETS.add(target);
    PENDING_SHELLS.delete(child.pid);
    return target;
  } catch (error) {
    try {
      if (child && child.exitCode === null && child.signalCode === null) await terminateTree(child.pid, { timeoutMs: 5_000 });
    } catch {
      // best-effort
    }
    if (child) PENDING_SHELLS.delete(child.pid);
    if (backend) {
      try {
        await backend.stop({ keepData: true });
      } catch {
        // best-effort
      }
    }
    if (ownDataDir) await removeDirWithRetry(runDir);
    if (error instanceof TargetStartError) throw error;
    throw new TargetStartError(`Tauri não ficou pronto: ${error.message}`, logs?.tail?.() || '');
  }
}

function startTarget(ctx, opts = {}) {
  if (ctx.target === 'electron') return startElectronTarget(ctx, opts);
  if (ctx.target === 'tauri') return startTauriTarget(ctx, opts);
  return startServerTarget(ctx, opts);
}

/** Soma árvores de processos de raízes distintas (ex.: shell Tauri + backend Node). */
function mergeProcessTrees(trees, rootPids) {
  const processes = [];
  const seen = new Set();
  for (const tree of trees) {
    for (const proc of tree.processes || []) {
      if (seen.has(proc.pid)) continue;
      seen.add(proc.pid);
      processes.push(proc);
    }
  }
  const byComponent = {};
  let totalRssMB = 0;
  let totalCpuSeconds = 0;
  for (const proc of processes) {
    const component = proc.component || 'other';
    if (!byComponent[component]) byComponent[component] = { processCount: 0, rssMB: 0, cpuSeconds: 0 };
    byComponent[component].processCount += 1;
    byComponent[component].rssMB += proc.rssMB;
    byComponent[component].cpuSeconds += proc.cpuSeconds;
    totalRssMB += proc.rssMB;
    totalCpuSeconds += proc.cpuSeconds;
  }
  for (const entry of Object.values(byComponent)) {
    entry.rssMB = Math.round(entry.rssMB * 10) / 10;
    entry.cpuSeconds = Math.round(entry.cpuSeconds * 100) / 100;
  }
  return {
    sampledAt: new Date().toISOString(),
    rootPids,
    processCount: processes.length,
    totalRssMB: Math.round(totalRssMB * 10) / 10,
    totalCpuSeconds: Math.round(totalCpuSeconds * 100) / 100,
    byComponent,
    processes: processes.sort((a, b) => a.component.localeCompare(b.component) || a.pid - b.pid),
  };
}

async function sampleProcessTree(rootPidOrPids) {
  const rootPids = (Array.isArray(rootPidOrPids) ? rootPidOrPids : [rootPidOrPids]).filter(Boolean);
  try {
    const all = await listProcesses();
    const trees = rootPids.map((pid) => collectProcessTree(all, pid));
    if (trees.length === 1) return trees[0];
    return mergeProcessTrees(trees, rootPids);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function treeDelta(start, end) {
  if (!start || !end || start.error || end.error) return null;
  const components = {};
  for (const key of new Set([...Object.keys(start.byComponent || {}), ...Object.keys(end.byComponent || {})])) {
    const before = start.byComponent?.[key] || { rssMB: 0, cpuSeconds: 0 };
    const after = end.byComponent?.[key] || { rssMB: 0, cpuSeconds: 0 };
    components[key] = {
      rssDeltaMB: Math.round((after.rssMB - before.rssMB) * 10) / 10,
      cpuSeconds: Math.round(Math.max(0, after.cpuSeconds - before.cpuSeconds) * 100) / 100,
    };
  }
  return {
    rssStartMB: start.totalRssMB,
    rssEndMB: end.totalRssMB,
    rssDeltaMB: Math.round((end.totalRssMB - start.totalRssMB) * 10) / 10,
    cpuSeconds: Math.round(Math.max(0, end.totalCpuSeconds - start.totalCpuSeconds) * 100) / 100,
    components,
  };
}

// ---------------------------------------------------------------------------
// Cenários
// ---------------------------------------------------------------------------

function followUp(id, name, reason) {
  return { id, name, status: 'requires-follow-up', reason, runs: [], summary: {}, warnings: [] };
}

function finalizeScenario({ id, name, metricLabel, runs, notes = [], warnings = [] }) {
  const measured = runs.filter((run) => run.status === 'measured');
  const summary = {};
  if (measured.length) {
    const flattened = measured.map((run) => flattenNumbers(run.metrics || {}));
    const keys = [...new Set(flattened.flatMap((entry) => Object.keys(entry)))];
    for (const key of keys) summary[key] = summarize(flattened.map((entry) => entry[key]));
  }
  return {
    id,
    name,
    metricLabel,
    status: measured.length ? 'measured' : 'failed',
    runs,
    summary,
    notes,
    warnings,
  };
}

async function runRepeated(ctx, scenarioId, fn) {
  const runs = [];
  for (let index = 1; index <= ctx.runs; index += 1) {
    log(`${scenarioId} · execução ${index}/${ctx.runs}...`);
    try {
      runs.push(await fn(index));
    } catch (error) {
      if (ctx.verbose) {
        console.error(error);
        if (error?.logTail) console.error(String(error.logTail).slice(-4000));
      }
      runs.push({
        run: index,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        logTail: error?.logTail ? String(error.logTail).slice(-4000) : null,
      });
    }
  }
  return runs;
}

function compactLatency(result) {
  return {
    p50: round(result.summary?.p50, 2),
    p95: round(result.summary?.p95, 2),
    p99: round(result.summary?.p99, 2),
    ok: result.okCount,
    n: result.samples.length,
  };
}

async function scenarioA(ctx) {
  const runs = await runRepeated(ctx, 'A', async (runIndex) => {
    const target = await startTarget(ctx);
    try {
      const tree = await sampleProcessTree(target.treeRoots || target.rootPid);
      const session = await establishBenchSession(target.baseUrl, ctx);
      const livez = await measureEndpoint({
        baseUrl: target.baseUrl,
        path: '/livez',
        label: 'livez',
        iterations: ctx.iterations,
        warmup: ctx.warmup,
      });
      const readyz = await measureEndpoint({
        baseUrl: target.baseUrl,
        path: '/readyz',
        label: 'readyz',
        iterations: ctx.iterations,
        warmup: ctx.warmup,
      });
      const authenticated = await measureEndpoint({
        baseUrl: target.baseUrl,
        path: '/api/v1/system/health/details',
        label: 'authenticated health/details',
        headers: session.headers,
        iterations: ctx.iterations,
        warmup: ctx.warmup,
      });
      if (!livez.okCount || !readyz.okCount || !authenticated.okCount) {
        throw new Error(
          `probes inválidos: livez ok=${livez.okCount}, readyz ok=${readyz.okCount}, authenticated ok=${authenticated.okCount}`,
        );
      }
      return {
        run: runIndex,
        status: 'measured',
        metrics: {
          startupMs: round(target.readyMs, 1),
          ...(target.kind === 'tauri'
            ? {
                startupToReadyzMs: round(target.startupToReadyzMs, 1),
                shellStartupMs: round(target.shellStartupMs, 1),
              }
            : {}),
          readyRssMB: tree?.totalRssMB ?? null,
          readyCpuSeconds: tree?.totalCpuSeconds ?? null,
          livez: compactLatency(livez),
          readyz: compactLatency(readyz),
          authenticated: compactLatency(authenticated),
        },
        latency: { livez, readyz, authenticated },
        session: { steps: session.steps, warnings: session.warnings },
        processTree: tree,
      };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({ id: 'A', name: SCENARIO_META.A.name, metricLabel: SCENARIO_META.A.metricLabel, runs });
}

async function scenarioB(ctx) {
  const runs = await runRepeated(ctx, 'B', async (runIndex) => {
    const target = await startTarget(ctx);
    try {
      const startTree = await sampleProcessTree(target.treeRoots || target.rootPid);
      const started = performance.now();
      await sleep(ctx.idle2Ms);
      const after2 = await sampleProcessTree(target.treeRoots || target.rootPid);
      const elapsed2 = performance.now() - started;
      await sleep(Math.max(0, ctx.idle10Ms - ctx.idle2Ms));
      const after10 = await sampleProcessTree(target.treeRoots || target.rootPid);
      const elapsed10 = performance.now() - started;
      const delta2 = treeDelta(startTree, after2);
      const delta10 = treeDelta(startTree, after10);
      return {
        run: runIndex,
        status: 'measured',
        metrics: {
          idle2DurationMs: round(elapsed2, 1),
          idle2CpuSeconds: delta2?.cpuSeconds ?? null,
          idle2CpuPercent: delta2 ? round((delta2.cpuSeconds / (elapsed2 / 1000)) * 100, 2) : null,
          idle2RssDeltaMB: delta2?.rssDeltaMB ?? null,
          idle2RssEndMB: after2?.totalRssMB ?? null,
          idle10DurationMs: round(elapsed10, 1),
          idle10CpuSeconds: delta10?.cpuSeconds ?? null,
          idle10CpuPercent: delta10 ? round((delta10.cpuSeconds / (elapsed10 / 1000)) * 100, 2) : null,
          idle10RssDeltaMB: delta10?.rssDeltaMB ?? null,
          idle10RssEndMB: after10?.totalRssMB ?? null,
        },
        processTree: { start: startTree, after2, after10 },
      };
    } finally {
      await target.stop();
    }
  });
  const notes = ctx.quick
    ? [`Quick: repouso encurtado para ${ctx.idle2Ms} ms + ${Math.max(0, ctx.idle10Ms - ctx.idle2Ms)} ms (em vez de 2 min + 8 min).`]
    : [];
  return finalizeScenario({ id: 'B', name: SCENARIO_META.B.name, metricLabel: SCENARIO_META.B.metricLabel, runs, notes });
}

function discoverModuleRoutes(repoRoot) {
  try {
    const source = fs.readFileSync(path.join(repoRoot, 'frontend-antigo', 'router.ts'), 'utf8');
    const block = source.match(/TAB_PATHS[^{]*\{([\s\S]*?)\};/)?.[1] || '';
    const map = {};
    for (const match of block.matchAll(/(\w+):\s*'([^']+)'/g)) map[match[1]] = match[2];
    const preferred = DEFAULT_MODULE_TABS.map((tab) => (map[tab] ? { tab, path: map[tab] } : null)).filter(Boolean);
    if (preferred.length >= 10) return { routes: preferred.slice(0, 10), source: 'frontend-antigo/router.ts · TAB_PATHS' };
    const all = Object.entries(map).slice(0, 10).map(([tab, routePath]) => ({ tab, path: routePath }));
    if (all.length >= 10) return { routes: all, source: 'frontend-antigo/router.ts · TAB_PATHS (primeiros 10)' };
  } catch {
    // fallback abaixo
  }
  return {
    routes: DEFAULT_MODULE_TABS.map((tab) => ({ tab, path: `/${tab === 'server_logs' ? 'logs' : tab.replace(/_/g, '-')}` })),
    source: 'fallback embutido (frontend-antigo/router.ts indisponível)',
  };
}

async function authenticateElectronTarget(target, ctx) {
  const context = target.electronApp.context();
  const request = context.request;
  const base = target.baseUrl;
  const warnings = [];
  let login = await request.post(`${base}/api/v1/auth/local`);
  if (!login.ok()) {
    login = await request.post(`${base}/api/v1/auth/password-login`, { data: { username: 'admin', password: ctx.adminPassword } });
  }
  if (!login.ok()) {
    throw new Error(`login no Electron falhou: HTTP ${login.status()} ${(await login.text()).slice(0, 300)}`);
  }
  const cookies = await context.cookies(base);
  const csrf = cookies.find((cookie) => cookie.name === 'calmon_csrf')?.value;
  if (csrf) {
    const change = await request.post(`${base}/api/v1/auth/change-password`, {
      headers: { 'x-csrf-token': csrf, origin: base },
      data: { current_password: ctx.adminPassword, new_password: ctx.newPassword },
    });
    if (!change.ok()) warnings.push(`troca de senha inicial no Electron: HTTP ${change.status()} ${(await change.text()).slice(0, 300)}`);
  } else {
    warnings.push('cookie calmon_csrf ausente no contexto Electron; a troca de senha inicial não foi tentada');
  }
  return { warnings };
}

async function navigateModules(target, ctx) {
  const { routes, source } = discoverModuleRoutes(REPO_ROOT);
  const page = target.page;
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error.message).slice(0, 300)));
  const samples = [];
  for (const route of routes) {
    const started = performance.now();
    try {
      await page.goto(target.baseUrl + route.path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForFunction(
        () => {
          const root = document.querySelector('#root');
          return Boolean(root && root.children.length > 0);
        },
        undefined,
        { timeout: 60_000 },
      );
      samples.push({ tab: route.tab, path: route.path, status: 'ok', ms: round(performance.now() - started, 1) });
    } catch (error) {
      samples.push({ tab: route.tab, path: route.path, status: 'failed', ms: round(performance.now() - started, 1), error: String(error.message).slice(0, 300) });
    }
  }
  return { routes, source, samples, pageErrors };
}

async function scenarioC(ctx) {
  if (ctx.target !== 'electron') {
    const reason =
      ctx.target === 'tauri'
        ? 'Alvo tauri sem automação de UI: a janela Tauri/WebView2 não é dirigida pelo harness (não há driver WebView2). Use --target=electron para navegação ou adote um driver de UI em follow-up.'
        : `Requer Electron + Playwright; alvo efetivo é '${ctx.target}'. ${ctx.electron.reason || ''}`.trim();
    return followUp('C', SCENARIO_META.C.name, reason);
  }
  if (!ctx.playwright.available) return followUp('C', SCENARIO_META.C.name, ctx.playwright.reason);
  const runs = await runRepeated(ctx, 'C', async (runIndex) => {
    const target = await startElectronTarget(ctx);
    try {
      const auth = await authenticateElectronTarget(target, ctx);
      const navigation = await navigateModules(target, ctx);
      const ok = navigation.samples.filter((sample) => sample.status === 'ok').map((sample) => sample.ms);
      if (!ok.length) throw new Error('nenhum módulo navegou com sucesso (ver samples/pageErrors)');
      return {
        run: runIndex,
        status: 'measured',
        metrics: {
          navigationP50Ms: round(percentile(ok, 0.5), 1),
          navigationP95Ms: round(percentile(ok, 0.95), 1),
          modulesOk: ok.length,
          modulesFailed: navigation.samples.length - ok.length,
        },
        samples: navigation.samples,
        routeSource: navigation.source,
        pageErrors: navigation.pageErrors,
        auth,
      };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({ id: 'C', name: SCENARIO_META.C.name, metricLabel: SCENARIO_META.C.metricLabel, runs });
}

const AI_CHAT_PROMPT = 'Responda em uma frase curta: quanto é 2 + 2?';
const AI_AGENT_PROMPT = 'Tarefa de benchmark: responda em uma frase curta o que é 2 + 2.';

function aiProviderReason(id) {
  return (
    `Nenhuma chave de provedor de IA no ambiente (${PROVIDER_ENV_VARS.join(', ')}); ` +
    `o harness não configura provedores e o cenário ${id} mede o backend via SSE quando o operador fornece uma chave.`
  );
}

function compactSseSample(sample) {
  return {
    status: sample.status,
    ok: sample.ok,
    completed: sample.completed,
    completionType: sample.completionType,
    headersMs: round(sample.headersMs, 1),
    firstEventMs: round(sample.firstEventMs, 1),
    ttftMs: round(sample.ttftMs, 1),
    durationMs: round(sample.durationMs, 1),
    tokenEvents: sample.tokenEvents,
    tokenChars: sample.tokenChars,
    tokensPerSecond: sample.tokensPerSecond,
    generationTokensPerSecond: sample.generationTokensPerSecond,
    eventCounts: sample.eventCounts,
    aborted: sample.aborted,
    abortReason: sample.abortReason,
    errors: sample.errors.slice(0, 3),
  };
}

async function measureAiStream(ctx, target, session, { runIndex, path: routePath, prompt, isTokenEvent, completionTypes }) {
  const measurements = [];
  for (let index = 0; index < ctx.aiIterations; index += 1) {
    measurements.push(
      await measureSseRequest({
        baseUrl: target.baseUrl,
        path: routePath,
        label: `${routePath} · iteração ${index + 1}`,
        headers: session.headers,
        body: {
          prompt,
          session_id: `bench_${runIndex}_${index}_${Date.now()}`,
          ...(ctx.aiModel ? { model: ctx.aiModel } : {}),
        },
        timeoutMs: ctx.streamTimeoutMs,
        isTokenEvent,
        completionTypes,
      }),
    );
  }
  const summary = summarizeSseMeasurements(measurements);
  if (!summary.iterationsOk) {
    const firstError = measurements.find((entry) => entry.errors.length)?.errors[0] || 'sem evento de token';
    throw new Error(`nenhuma iteração SSE válida (${firstError})`);
  }
  return { summary, samples: measurements.map(compactSseSample), session: { steps: session.steps, warnings: session.warnings } };
}

async function scenarioD(ctx) {
  if (!ctx.aiProviders.length) return followUp('D', SCENARIO_META.D.name, aiProviderReason('D'));
  const runs = await runRepeated(ctx, 'D', async (runIndex) => {
    const target = await startTarget(ctx, { inheritProviderEnv: true });
    try {
      const session = await establishBenchSession(target.baseUrl, ctx);
      const result = await measureAiStream(ctx, target, session, {
        runIndex,
        path: '/api/v1/chat/stream',
        prompt: AI_CHAT_PROMPT,
        isTokenEvent: (event) => event?.type === 'token',
        completionTypes: ['done'],
      });
      return { run: runIndex, status: 'measured', metrics: result.summary, samples: result.samples, session: result.session };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({
    id: 'D',
    name: SCENARIO_META.D.name,
    metricLabel: SCENARIO_META.D.metricLabel,
    runs,
    notes: [`Mede POST /api/v1/chat/stream (SSE) no backend, sem UI. Provedor(es) no ambiente: ${ctx.aiProviders.map((provider) => provider.id).join(', ')}.`],
  });
}

async function scenarioE(ctx) {
  if (!ctx.aiProviders.length) return followUp('E', SCENARIO_META.E.name, aiProviderReason('E'));
  const runs = await runRepeated(ctx, 'E', async (runIndex) => {
    const target = await startTarget(ctx, { inheritProviderEnv: true });
    try {
      const session = await establishBenchSession(target.baseUrl, ctx);
      const result = await measureAiStream(ctx, target, session, {
        runIndex,
        path: `/api/v1/agents/${encodeURIComponent(ctx.agentRole)}/stream`,
        prompt: AI_AGENT_PROMPT,
        isTokenEvent: (event) =>
          event?.type === 'assistant' &&
          ((typeof event?.chunk === 'string' && event.chunk.length > 0) ||
            (typeof event?.content === 'string' && event.content.length > 0)),
        completionTypes: ['final'],
      });
      return { run: runIndex, status: 'measured', metrics: result.summary, samples: result.samples, session: result.session };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({
    id: 'E',
    name: SCENARIO_META.E.name,
    metricLabel: SCENARIO_META.E.metricLabel,
    runs,
    notes: [`Mede POST /api/v1/agents/${ctx.agentRole}/stream (SSE) no backend, sem UI. Provedor(es) no ambiente: ${ctx.aiProviders.map((provider) => provider.id).join(', ')}.`],
  });
}

async function scenarioF(ctx) {
  const runs = await runRepeated(ctx, 'F', async (runIndex) => {
    const target = await startTarget(ctx);
    try {
      const session = await establishBenchSession(target.baseUrl, ctx);
      const seedStarted = performance.now();
      for (let doc = 0; doc < 20; doc += 1) {
        const seed = await requestJson(target.baseUrl, '/api/v1/knowledge/index-text', {
          method: 'POST',
          headers: session.headers,
          body: {
            doc_name: `bench-${runIndex}-${doc}.md`,
            category: 'bench',
            content: `benchmark rag ${doc} calmon studio embedding local `.repeat(8),
          },
        });
        if (!seed.ok) throw new Error(`seed de knowledge falhou: HTTP ${seed.status} ${seed.text}`);
      }
      const seedMs = performance.now() - seedStarted;
      const retrieval = await measureEndpoint({
        baseUrl: target.baseUrl,
        path: '/api/v1/knowledge/search',
        label: 'knowledge/search',
        method: 'POST',
        headers: session.headers,
        body: { query: 'benchmark', limit: 10 },
        iterations: ctx.iterations,
        warmup: ctx.warmup,
      });
      const embeddingWrite = await measureEndpoint({
        baseUrl: target.baseUrl,
        path: '/api/v1/brain/memories',
        label: 'brain/memories (embedding + write)',
        method: 'POST',
        headers: session.headers,
        bodyFactory: (index) => ({
          title: `bench-mem-${runIndex}-${index}`,
          content: `memória de benchmark ${index} com texto para embedding local determinístico`,
        }),
        iterations: ctx.iterations,
        warmup: ctx.warmup,
      });
      if (!retrieval.okCount || !embeddingWrite.okCount) {
        throw new Error(`medição de RAG inválida: retrieval ok=${retrieval.okCount}, embeddingWrite ok=${embeddingWrite.okCount}`);
      }
      return {
        run: runIndex,
        status: 'measured',
        metrics: {
          seedIndexMs: round(seedMs, 1),
          retrieval: {
            p50: round(retrieval.summary?.p50, 2),
            p95: round(retrieval.summary?.p95, 2),
            p99: round(retrieval.summary?.p99, 2),
            ok: retrieval.okCount,
          },
          embeddingWrite: {
            p50: round(embeddingWrite.summary?.p50, 2),
            p95: round(embeddingWrite.summary?.p95, 2),
            p99: round(embeddingWrite.summary?.p99, 2),
            ok: embeddingWrite.okCount,
          },
        },
        latency: { retrieval, embeddingWrite },
        session: { steps: session.steps, warnings: session.warnings },
      };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({ id: 'F', name: SCENARIO_META.F.name, metricLabel: SCENARIO_META.F.metricLabel, runs });
}

async function scenarioG(ctx) {
  const runs = await runRepeated(ctx, 'G', async (runIndex) => {
    const target = await startTarget(ctx);
    try {
      const session = await establishBenchSession(target.baseUrl, ctx);
      const metrics = {};
      const latency = {};
      for (const endpoint of SQLITE_ENDPOINTS) {
        const result = await measureEndpoint({
          baseUrl: target.baseUrl,
          path: endpoint.path,
          label: endpoint.name,
          method: endpoint.method,
          headers: session.headers,
          bodyFactory: endpoint.bodyFactory,
          iterations: ctx.iterations,
          warmup: ctx.warmup,
        });
        latency[endpoint.name] = result;
        metrics[endpoint.name] = {
          p50: round(result.summary?.p50, 2),
          p95: round(result.summary?.p95, 2),
          p99: round(result.summary?.p99, 2),
          ok: result.okCount,
        };
      }
      const failedEndpoints = Object.entries(latency)
        .filter(([, result]) => !result.okCount)
        .map(([name]) => name);
      if (failedEndpoints.length) throw new Error(`endpoints SQLite sem resposta válida: ${failedEndpoints.join(', ')}`);
      const overall = summarizeLatency(concatSamples(Object.values(latency)));
      metrics.overall = {
        p50: round(overall.p50, 2),
        p95: round(overall.p95, 2),
        p99: round(overall.p99, 2),
        samples: overall.count,
      };
      return { run: runIndex, status: 'measured', metrics, latency, session: { steps: session.steps, warnings: session.warnings } };
    } finally {
      await target.stop();
    }
  });
  return finalizeScenario({ id: 'G', name: SCENARIO_META.G.name, metricLabel: SCENARIO_META.G.metricLabel, runs });
}

async function scenarioH(ctx) {
  const runs = await runRepeated(ctx, 'H', async (runIndex) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-bench-restart-'));
    let first = null;
    let second = null;
    let firstStop = null;
    let secondStop = null;
    try {
      first = await startTarget(ctx, { dataDir });
      firstStop = await first.stop({ keepData: true });
      second = await startTarget(ctx, { dataDir });
      secondStop = await second.stop();
      return {
        run: runIndex,
        status: 'measured',
        metrics: {
          initialReadyMs: round(first.readyMs, 1),
          shutdownMs: round(firstStop.shutdownMs ?? firstStop.ms, 1),
          restartReadyMs: round(second.readyMs, 1),
          secondShutdownMs: round(secondStop.shutdownMs ?? secondStop.ms, 1),
          shutdownGraceful: firstStop.graceful ? 1 : 0,
          shutdownForced: firstStop.forced ? 1 : 0,
        },
        shutdown: firstStop,
        restart: { readyMs: second.readyMs, stop: secondStop },
      };
    } finally {
      if (first && !firstStop) {
        try {
          await first.stop({ keepData: true });
        } catch {
          // best-effort
        }
      }
      if (second && !secondStop) {
        try {
          await second.stop();
        } catch {
          // best-effort
        }
      }
      await removeDirWithRetry(dataDir);
    }
  });
  const notes = [];
  if (isWindows && ctx.target === 'server') {
    notes.push('No Windows, o alvo server é encerrado via TerminateProcess: shutdownMs mede término forçado, não drenagem graciosa.');
  }
  if (ctx.target === 'tauri') {
    notes.push(
      'No alvo tauri, shutdownMs mede do WM_CLOSE (postado no HWND da janela Tauri, mesmo oculta) até a saída do processo raiz do shell; backend Node e limpeza ficam fora da métrica (total do stop em shutdown.ms) e o término forçado da árvore é apenas fallback.',
    );
  }
  return finalizeScenario({ id: 'H', name: SCENARIO_META.H.name, metricLabel: SCENARIO_META.H.metricLabel, runs, notes });
}

const SCENARIO_RUNNERS = { A: scenarioA, B: scenarioB, C: scenarioC, D: scenarioD, E: scenarioE, F: scenarioF, G: scenarioG, H: scenarioH };

// Alvos vivos do harness. Em SIGINT/SIGTERM encerramos SOMENTE o que iniciamos.
const ACTIVE_TARGETS = new Set();
// Shells Tauri iniciados mas ainda não registrados como alvo (durante o startup).
const PENDING_SHELLS = new Set();
let shuttingDown = false;

async function stopActiveTargets() {
  for (const pid of [...PENDING_SHELLS]) {
    try {
      await terminateTree(pid, { timeoutMs: 2_000 });
    } catch {
      // best-effort
    }
    PENDING_SHELLS.delete(pid);
  }
  for (const target of [...ACTIVE_TARGETS]) {
    try {
      await target.stop();
    } catch {
      // best-effort: a limpeza não pode esconder o motivo original
    }
    ACTIVE_TARGETS.delete(target);
  }
}

function installCleanupHandlers() {
  const handle = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`${signal} recebido; encerrando apenas os processos iniciados pelo harness...`);
    void stopActiveTargets().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', () => handle('SIGINT'));
  process.once('SIGTERM', () => handle('SIGTERM'));
}

// ---------------------------------------------------------------------------
// Relatório
// ---------------------------------------------------------------------------

function logScenarioSummary(scenario) {
  if (scenario.status === 'requires-follow-up') {
    log(`${scenario.id} ${scenario.name}: requires-follow-up (${scenario.reason})`);
    return;
  }
  if (scenario.status === 'failed') {
    log(`${scenario.id} ${scenario.name}: FALHOU (${scenario.runs?.[0]?.error || 'sem execuções'})`);
    return;
  }
  const allEntries = Object.entries(scenario.summary || {}).filter(([, value]) => value?.count);
  const preferred = allEntries
    .filter(([key]) => /(startupMs|shutdownMs|restartReadyMs|\.p95$|idle(2|10)CpuPercent|idle(2|10)RssDeltaMB)/.test(key))
    .slice(0, 5);
  const entries = preferred.length ? preferred : allEntries.slice(0, 4);
  log(
    `${scenario.id} ${scenario.name}: ` +
      entries
        .map(
          ([key, value]) =>
            `${key}=${round(value.median, 2)} (min ${round(value.min, 2)}, max ${round(value.max, 2)}, IQR ${round(value.iqr, 2)})`,
        )
        .join(' · '),
  );
}

async function main() {
  const { options } = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  installCleanupHandlers();

  const quick = options.quick;
  const runs = positiveInteger(options.runs, '--runs', quick ? 1 : 3);
  const iterations = positiveInteger(options.iterations, '--iterations', quick ? 5 : 25);
  const aiIterations = positiveInteger(options.aiIterations, '--ai-iterations', quick ? 1 : 3);
  const streamTimeoutMs = positiveInteger(options.streamTimeout, '--stream-timeout', quick ? 60_000 : 180_000);
  const agentRole = options.agentRole || 'calmon_master';
  const warmup = quick ? 1 : 3;
  const idle2Ms = quick ? 2_000 : 2 * 60_000;
  const idle10Ms = quick ? 5_000 : 10 * 60_000;
  const scenariosSelected = parseScenarios(options.scenarios);
  const outDir = path.resolve(options.out || 'bench-results');

  const appPackage = readJsonIfExists(path.join(REPO_ROOT, 'package.json')) || {};
  const electron = detectElectronRuntime(REPO_ROOT);
  const playwright = detectPlaywright(REPO_ROOT);
  const tauri = detectTauriRuntime(REPO_ROOT);
  const aiProviders = detectAiProviders();

  if (!['auto', 'server', 'electron', 'tauri'].includes(options.target)) {
    throw new Error(`--target inválido: ${options.target} (use auto, server, electron ou tauri)`);
  }
  let target = options.target;
  if (target === 'auto') target = electron.available ? 'electron' : 'server';
  const warnings = [];

  if (options.dryRun) {
    log(`dry-run: nada será iniciado · alvo solicitado: ${options.target} · alvo efetivo: ${target}`);
    if (target === 'tauri') {
      log(`Tauri: ${tauri.available ? `${tauri.executablePath} (config ${tauri.configPath})` : `INDISPONÍVEL (${tauri.reason})`}`);
      log(`porta ${TAURI_DEV_PORT}: ${(await isPortAvailable(TAURI_DEV_PORT)) ? 'livre' : 'OCUPADA (o alvo tauri abortaria)'}`);
      try {
        log(`backend: ${resolveServerEntry(REPO_ROOT).description}`);
      } catch (error) {
        log(`backend: INDISPONÍVEL (${error.message})`);
      }
    } else if (target === 'electron') {
      log(`Electron: ${electron.available ? electron.executablePath : `INDISPONÍVEL (${electron.reason})`}`);
      log(`Playwright: ${playwright.available ? playwright.version : `INDISPONÍVEL (${playwright.reason})`}`);
    } else {
      try {
        log(`backend: ${resolveServerEntry(REPO_ROOT).description}`);
      } catch (error) {
        log(`backend: INDISPONÍVEL (${error.message})`);
      }
    }
    for (const id of scenariosSelected) {
      let state = 'medido';
      if (id === 'C' && target !== 'electron') state = 'requires-follow-up';
      else if ((id === 'D' || id === 'E') && !aiProviders.length) state = 'requires-follow-up';
      else if (id === 'D' || id === 'E') state = 'medido (backend SSE, sem UI)';
      log(`cenário ${id} (${SCENARIO_META[id].name}): ${state}`);
    }
    return;
  }

  if (target === 'electron' && !electron.available) {
    if (options.target === 'electron') throw new Error(`alvo electron indisponível: ${electron.reason}`);
    target = 'server';
  }
  if (target === 'tauri' && !tauri.available) {
    throw new Error(`alvo tauri indisponível: ${tauri.reason}`);
  }
  if (target === 'server' && !electron.available && options.target !== 'server') {
    warnings.push(`Electron indisponível (${electron.reason}); linha de base medida apenas no servidor embarcado, sem shell/renderer Electron.`);
  }
  if (runs < 3) warnings.push(`Apenas ${runs} execução(ões) por cenário: resultado não conclusivo (o harness exige >= 3 para concluir).`);
  if (quick) warnings.push('Modo quick: janelas/iterações encurtadas e 1 execução por padrão; use apenas como smoke test.');
  if (isWindows && target === 'server') warnings.push('No Windows o encerramento do alvo server é TerminateProcess; H mede término forçado.');
  if (target === 'server') warnings.push('Cenário de UI (C) não é medido no alvo server; D/E medem o backend (SSE), não o paint da UI.');
  if (target === 'tauri') {
    warnings.push('Alvo tauri: C fica requires-follow-up (sem driver de UI WebView2); D/E medem o backend Node compartilhado via SSE, sem paint da UI.');
    warnings.push('Alvo tauri: startup vai até shell Tauri + WebView2 prontos e /readyz responder; não mede paint do DOM.');
    if (isWindows) warnings.push('Alvo tauri no Windows: encerramento posta WM_CLOSE no HWND das janelas do shell (inclusive ocultas) e força a árvore só como fallback; verifique órfãos no relatório.');
  }
  const aiScenariosSelected = scenariosSelected.some((id) => id === 'D' || id === 'E');
  if (aiScenariosSelected && !aiProviders.length) {
    warnings.push('D/E selecionados sem chave de provedor de IA no ambiente: ficam requires-follow-up.');
  }
  if (aiScenariosSelected && aiProviders.length) {
    warnings.push(
      `D/E herdam as chaves do ambiente apenas no processo sob teste (${aiProviders.map((provider) => provider.envVar).join(', ')}); valores não entram em logs/relatórios.`,
    );
  }

  const ctx = {
    repoRoot: REPO_ROOT,
    target,
    electron,
    playwright,
    tauri,
    runs,
    iterations,
    aiIterations,
    aiModel: options.aiModel || null,
    streamTimeoutMs,
    agentRole,
    aiProviders,
    warmup,
    idle2Ms,
    idle10Ms,
    quick,
    keepData: options.keepData,
    verbose: options.verbose,
    adminPassword: ADMIN_PASSWORD,
    newPassword: NEW_ADMIN_PASSWORD,
    appVersion: appPackage.version,
    startupTimeoutMs: 120_000,
    warnings,
  };

  let serverEntryDescription = null;
  if (target === 'server' || target === 'tauri') {
    const entry = resolveServerEntry(REPO_ROOT);
    serverEntryDescription = entry.description;
    if (entry.mode === 'bundle') {
      const stale = checkBundleFreshness(REPO_ROOT, entry.bundlePath);
      if (stale) warnings.push(stale);
    }
  }
  if (target === 'tauri') {
    const stale = checkTauriFreshness(REPO_ROOT, tauri.executablePath);
    if (stale) warnings.push(stale);
  }

  const environment = await collectSystemMetadata();
  environment.app = { name: appPackage.name, version: appPackage.version };
  environment.electron = electron;
  environment.playwright = playwright;
  environment.tauri = tauri;
  environment.git = await collectGitInfo(REPO_ROOT);
  if (environment.warning) warnings.push(environment.warning);

  const targetLabel =
    target === 'server'
      ? ' (servidor embarcado)'
      : target === 'electron'
        ? ' (Electron via Playwright)'
        : ' (shell Tauri 2 + WebView2, backend dev reutilizado)';
  log(`alvo efetivo: ${target}${targetLabel}`);
  log(`cenários: ${scenariosSelected.join(', ')} · execuções: ${runs} · iterações: ${iterations}${quick ? ' · quick' : ''}`);
  if (aiScenariosSelected) {
    log(
      aiProviders.length
        ? `provedor de IA no ambiente: ${aiProviders.map((provider) => `${provider.id} (${provider.envVar})`).join(', ')} · D/E medem o backend via SSE (sem UI)`
        : 'nenhuma chave de provedor de IA no ambiente: D/E ficam requires-follow-up',
    );
  }
  for (const warning of [...new Set(warnings)]) log(`aviso: ${warning}`);

  const scenarioResults = [];
  for (const id of scenariosSelected) {
    log(`cenário ${id} (${SCENARIO_META[id].name})...`);
    try {
      const result = await SCENARIO_RUNNERS[id](ctx);
      scenarioResults.push(result);
      logScenarioSummary(result);
    } catch (error) {
      scenarioResults.push({
        id,
        name: SCENARIO_META[id].name,
        metricLabel: SCENARIO_META[id].metricLabel,
        status: 'failed',
        runs: [],
        summary: {},
        warnings: [],
        error: error instanceof Error ? error.message : String(error),
      });
      log(`${id} falhou: ${error.message}`);
    }
  }

  const report = {
    schemaVersion: 1,
    tool: 'calmon-desktop-baseline',
    generatedAt: new Date().toISOString(),
    quick,
    environment,
    config: {
      targetRequested: options.target,
      target,
      scenarios: scenariosSelected,
      runs,
      iterations,
      aiIterations,
      aiModel: options.aiModel || null,
      streamTimeoutMs,
      agentRole,
      aiProviders: aiProviders.map((provider) => ({ id: provider.id, envVar: provider.envVar })),
      warmup,
      idle2Ms,
      idle10Ms,
      outDir,
      quick,
      serverEntry: serverEntryDescription,
      tauriEntry: target === 'tauri' ? `${tauri.executablePath} + ${serverEntryDescription}` : null,
      adminPassword: '<redacted>',
      keepData: options.keepData,
    },
    scenarios: scenarioResults,
    warnings: [...new Set(warnings)],
    limitations: LIMITATIONS,
  };

  const { jsonPath, markdownPath } = writeReports(report, outDir);
  log(`JSON: ${jsonPath}`);
  log(`Markdown: ${markdownPath}`);

  if (scenarioResults.some((scenario) => scenario.status === 'failed')) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[bench] erro fatal:', error);
  process.exitCode = 1;
});
