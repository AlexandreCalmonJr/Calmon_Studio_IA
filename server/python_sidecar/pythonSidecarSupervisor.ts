/**
 * Supervisor do sidecar Python (FastAPI/uvicorn).
 *
 * Permite um único comando (`npm run dev`) subir Node + Python:
 *  - se já existir um sidecar saudável na URL configurada, apenas reutiliza;
 *  - senão, inicia `python -m uvicorn ...` usando o venv do projeto quando existe;
 *  - reinicia com backoff em caso de queda;
 *  - encerra o processo Python junto com o servidor Node;
 *  - desativa tudo com `CALMON_ENABLE_PYTHON_WORKER=0`.
 *
 * Sem Python/dependências instaladas o servidor Node continua normalmente e o
 * frontend usa o fallback (Edge Neural / voz nativa / busca por trigramas).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PYTHON_WORKER_URL,
  normalizeWorkerUrl,
  resolvePythonWorkerUrl,
} from './workerEndpoint.ts';
import { ensureWorkerToken } from './workerToken.ts';

export type SidecarState =
  | 'disabled'
  | 'external'
  | 'starting'
  | 'running'
  | 'degraded'
  | 'unavailable'
  | 'stopped';

export interface SidecarStatus {
  state: SidecarState;
  url: string;
  pid: number | null;
  restarts: number;
  lastError: string | null;
}

export interface SidecarSupervisor {
  status(): SidecarStatus;
  /** Inicia o sidecar sob demanda (mesmo com autostart desligado). */
  start(): Promise<boolean>;
  stop(): Promise<void>;
}

export interface SidecarSupervisorOptions {
  appRoot?: string;
  url?: string;
  maxRestarts?: number;
  log?: (line: string) => void;
  probeTimeoutMs?: number;
  probeIntervalMs?: number;
  healthyResetMs?: number;
}

export const DEFAULT_SIDECAR_URL = DEFAULT_PYTHON_WORKER_URL;

let registeredStatusSource: (() => SidecarStatus) | null = null;
let registeredSupervisor: SidecarSupervisor | null = null;

/** Expõe o estado do supervisor para rotas HTTP (ex.: /system/sidecar). */
export function registerSidecarStatusSource(source: (() => SidecarStatus) | null): void {
  registeredStatusSource = source;
}

/** Registra a instância para permitir start/stop via HTTP. */
export function registerSidecarSupervisor(supervisor: SidecarSupervisor | null): void {
  registeredSupervisor = supervisor;
}

/** Supervisor ativo (ou `null` quando o servidor não o iniciou). */
export function getRegisteredSidecarSupervisor(): SidecarSupervisor | null {
  return registeredSupervisor;
}

/** Estado atual do sidecar, ou `null` quando o supervisor não foi iniciado. */
export function getRegisteredSidecarStatus(): SidecarStatus | null {
  if (!registeredStatusSource) return null;
  try {
    return registeredStatusSource();
  } catch {
    return null;
  }
}

const RESTART_LADDER_MS = [1000, 5000, 15000, 60000];

/** Porta do sidecar extraída da URL (fallback 8001). */
export function parseSidecarPort(url: string, fallback = 8001): number {
  try {
    const parsed = new URL(url);
    const port = Number(parsed.port);
    return Number.isInteger(port) && port > 0 ? port : fallback;
  } catch {
    return fallback;
  }
}

/** `CALMON_ENABLE_PYTHON_WORKER=0` desliga o autostart (Electron e dev). */
export function isSidecarAutostartEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CALMON_ENABLE_PYTHON_WORKER !== '0';
}

/** Backoff determinístico entre tentativas de reinício. */
export function nextRestartDelay(attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), RESTART_LADDER_MS.length - 1);
  return RESTART_LADDER_MS[index];
}

export interface SidecarEntryPoint {
  module: string;
  cwd: string;
}

/**
 * Prefere o worker completo (`services/python-worker`, com /rag, /tts,
 * /embeddings); cai para o sidecar leve (`server/python_sidecar`).
 */
export function resolveSidecarEntry(
  appRoot: string,
  pathExists: (candidate: string) => boolean = fs.existsSync
): SidecarEntryPoint | null {
  // Dentro do pacote final os sidecars rodam a partir de app.asar.unpacked
  // (não é possível executar um processo com cwd dentro de um asar).
  const root =
    appRoot.includes('app.asar') && pathExists(appRoot.replace('app.asar', 'app.asar.unpacked'))
      ? appRoot.replace('app.asar', 'app.asar.unpacked')
      : appRoot;
  const workerDir = path.join(root, 'services', 'python-worker');
  if (pathExists(path.join(workerDir, 'app', 'main.py'))) {
    return { module: 'app.main:app', cwd: workerDir };
  }
  const sidecarDir = path.join(root, 'server', 'python_sidecar');
  if (pathExists(path.join(sidecarDir, 'main.py'))) {
    return { module: 'server.python_sidecar.main:app', cwd: root };
  }
  return null;
}

/** Origem do runtime Python resolvido (útil para logs e testes). */
export type PythonBinarySource = 'calmon-python-home' | 'python-bin' | 'app-venv' | 'path';

export interface PythonBinaryResolution {
  binary: string;
  source: PythonBinarySource;
}

export interface ResolvePythonBinaryOptions {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  pathExists?: (candidate: string) => boolean;
  cwd?: string;
  homeDir?: string;
}

function platformPath(platform: string): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** Expande `~` e devolve sempre um caminho absoluto normalizado. */
export function normalizeRuntimePath(
  raw: string,
  options: { platform?: string; cwd?: string; homeDir?: string } = {}
): string {
  const platform = options.platform ?? process.platform;
  const pathImpl = platformPath(platform);
  const homeDir = options.homeDir ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const trimmed = raw.trim();
  const expanded = trimmed === '~' ? homeDir : trimmed.replace(/^~(?=[\\/])/, homeDir);
  const absolute = pathImpl.isAbsolute(expanded) ? expanded : pathImpl.resolve(cwd, expanded);
  return pathImpl.normalize(absolute);
}

/** Executáveis candidatos dentro de um venv/prefixo Python. */
export function pythonExecutableCandidates(
  prefix: string,
  platform: string = process.platform
): string[] {
  const pathImpl = platformPath(platform);
  return platform === 'win32'
    ? [pathImpl.join(prefix, 'Scripts', 'python.exe'), pathImpl.join(prefix, 'python.exe')]
    : [pathImpl.join(prefix, 'bin', 'python3'), pathImpl.join(prefix, 'bin', 'python')];
}

function looksLikePath(value: string, platform: string): boolean {
  const pathImpl = platformPath(platform);
  return value.startsWith('~') || /[\\/]/.test(value) || pathImpl.isAbsolute(value);
}

function pathEntries(env: NodeJS.ProcessEnv, platform: string): string[] {
  const delimiter = platform === 'win32' ? ';' : ':';
  return (env.PATH || env.Path || '')
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

/**
 * Resolve o runtime Python seguindo o ADR-007:
 *  1. `CALMON_PYTHON_HOME` (venv/prefixo do usuário em userData);
 *  2. `PYTHON_BIN` explícito;
 *  3. `.venv` do `appRoot` (fallback de desenvolvimento);
 *  4. `python`/`python3` encontrados no `PATH`.
 *
 * `CALMON_PYTHON_HOME` sem executável válido cai para os próximos candidatos
 * (o ADR prevê fallback); se nada existir, lança erro explícito com os
 * caminhos tentados. Nenhum processo é iniciado aqui.
 */
export function resolvePythonRuntime(
  appRoot: string,
  options: ResolvePythonBinaryOptions = {}
): PythonBinaryResolution {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathExists = options.pathExists ?? fs.existsSync;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const pathImpl = platformPath(platform);
  const tried: string[] = [];

  const firstExisting = (candidates: string[]): string | null => {
    for (const candidate of candidates) {
      tried.push(candidate);
      if (pathExists(candidate)) return candidate;
    }
    return null;
  };

  const pythonHome = (env.CALMON_PYTHON_HOME || '').trim();
  if (pythonHome) {
    const prefix = normalizeRuntimePath(pythonHome, { platform, cwd, homeDir });
    const found = firstExisting(pythonExecutableCandidates(prefix, platform));
    if (found) return { binary: found, source: 'calmon-python-home' };
  }

  const explicit = (env.PYTHON_BIN || '').trim();
  if (explicit) {
    // `PYTHON_BIN=python` continua sendo comando do PATH; caminhos são normalizados.
    const binary = looksLikePath(explicit, platform)
      ? normalizeRuntimePath(explicit, { platform, cwd, homeDir })
      : explicit;
    return { binary, source: 'python-bin' };
  }

  const venvBinary = firstExisting(
    pythonExecutableCandidates(pathImpl.join(appRoot, '.venv'), platform)
  );
  if (venvBinary) return { binary: venvBinary, source: 'app-venv' };

  const commands = platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  const pathBinary = firstExisting(
    pathEntries(env, platform).flatMap((dir) => commands.map((command) => pathImpl.join(dir, command)))
  );
  if (pathBinary) return { binary: pathBinary, source: 'path' };

  const uniqueTried = [...new Set(tried)];
  throw new Error(
    `Runtime Python não encontrado. Tentei: ${
      uniqueTried.length ? uniqueTried.join(', ') : 'nenhum caminho configurado'
    }. Defina CALMON_PYTHON_HOME ou PYTHON_BIN, instale o Python, ou rode "npm run sidecar:install".`
  );
}

/**
 * Assinatura histórica: devolve apenas o binário.
 * @throws quando nenhum runtime existe (ver `resolvePythonRuntime`).
 */
export function resolvePythonBinary(
  appRoot: string,
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  pathExists: (candidate: string) => boolean = fs.existsSync
): string {
  return resolvePythonRuntime(appRoot, { platform, env, pathExists }).binary;
}

/** Health check curto: não bloqueia a subida do Node se o Python estiver lento. */
export async function probeSidecarHealth(url: string, timeoutMs = 700): Promise<boolean> {
  try {
    const response = await fetch(`${url.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function startPythonSidecarSupervisor(
  options: SidecarSupervisorOptions = {}
): SidecarSupervisor {
  const appRoot = options.appRoot || process.env.CALMON_APP_ROOT || process.cwd();
  const url = options.url ? normalizeWorkerUrl(options.url) : resolvePythonWorkerUrl();
  const log = options.log || ((line: string) => console.log(`[python-sidecar] ${line}`));
  const maxRestarts = Math.max(0, options.maxRestarts ?? 5);
  const probeTimeoutMs = Math.max(200, options.probeTimeoutMs ?? 700);
  const probeIntervalMs = Math.max(1000, options.probeIntervalMs ?? 30_000);
  const healthyResetMs = Math.max(5000, options.healthyResetMs ?? 300_000);

  const state: SidecarStatus = {
    state: 'starting',
    url,
    pid: null,
    restarts: 0,
    lastError: null,
  };

  let child: ChildProcess | null = null;
  let stopping = false;
  let unavailable = false;
  let restartTimer: NodeJS.Timeout | null = null;
  let probeTimer: NodeJS.Timeout | null = null;
  let healthySinceMs: number | null = null;

  const snapshot = (): SidecarStatus => ({ ...state });
  registerSidecarStatusSource(snapshot);

  const entry = resolveSidecarEntry(appRoot);
  let pythonBin: string | null = null;
  if (entry) {
    try {
      pythonBin = resolvePythonBinary(appRoot);
    } catch (error) {
      // O worker Python é opcional: sem runtime o Node continua e o frontend
      // usa o fallback. Mantém o comando do PATH para o spawn reportar o erro
      // e para o probe ainda detectar um sidecar externo já ativo.
      pythonBin = process.platform === 'win32' ? 'python' : 'python3';
      log(error instanceof Error ? error.message : String(error));
    }
  }
  const port = parseSidecarPort(url);

  // Garante que o roteador consulte a mesma URL usada pelo supervisor.
  if (!process.env.PYTHON_SIDECAR_URL) {
    process.env.PYTHON_SIDECAR_URL = url;
  }

  if (!entry) {
    state.state = 'unavailable';
    state.lastError = 'sidecar Python não encontrado no projeto';
    log('não encontrado (services/python-worker/app/main.py). Seguindo sem Python.');
  }

  const scheduleRestart = (reason: string): void => {
    if (stopping || unavailable) return;
    healthySinceMs = null;
    if (state.restarts >= maxRestarts) {
      state.state = 'degraded';
      state.lastError = reason;
      log(`modo degradado após ${state.restarts} tentativa(s) — ${reason}. Probe contínuo ativo.`);
      return;
    }
    const delay = nextRestartDelay(state.restarts);
    state.restarts += 1;
    log(`encerrou (${reason}); reiniciando em ${delay}ms (tentativa ${state.restarts}/${maxRestarts}).`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void maybeSpawn();
    }, delay);
    restartTimer.unref?.();
  };

  const ensureProbeLoop = (): void => {
    if (probeTimer || stopping || unavailable || !entry || !pythonBin) return;
    probeTimer = setInterval(() => {
      if (stopping || unavailable) return;
      void (async () => {
        const ok = await probeSidecarHealth(url, probeTimeoutMs);
        if (ok) {
          if (state.state === 'degraded' || state.state === 'starting') {
            state.state = child ? 'running' : 'external';
            state.lastError = null;
          }
          if (healthySinceMs === null) {
            healthySinceMs = Date.now();
          } else if (state.restarts > 0 && Date.now() - healthySinceMs >= healthyResetMs) {
            state.restarts = 0;
            state.lastError = null;
          }
          return;
        }
        healthySinceMs = null;
        if (!child && !restartTimer && state.state !== 'stopped' && state.state !== 'disabled') {
          if (state.restarts < maxRestarts) {
            scheduleRestart('probe de saúde falhou');
          } else {
            state.state = 'degraded';
            state.lastError = 'probe de saúde falhou';
          }
        }
      })();
    }, probeIntervalMs);
    probeTimer.unref?.();
  };

  const spawnOnce = (): void => {
    if (!entry || !pythonBin) return;
    // Mesmo token dos dois lados: o arquivo compartilhado evita worker aberto
    // quando ninguém configurou INTERNAL_WORKER_TOKEN.
    const workerToken = ensureWorkerToken(appRoot);
    let stderrBuffer = '';
    const proc = spawn(
      pythonBin,
      ['-m', 'uvicorn', entry.module, '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: entry.cwd,
        env: { ...process.env, PYTHONUNBUFFERED: '1', INTERNAL_WORKER_TOKEN: workerToken },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
    child = proc;
    state.state = 'starting';
    state.pid = proc.pid ?? null;

    proc.stdout?.on('data', (chunk: Buffer | string) => {
      const line = String(chunk).trim();
      if (line) log(line);
    });
    proc.stderr?.on('data', (chunk: Buffer | string) => {
      const text = String(chunk);
      stderrBuffer = (stderrBuffer + text).slice(-4000);
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) log(trimmed);
      }
    });

    proc.on('spawn', () => {
      state.state = 'running';
      log(`iniciado em ${url} (pid ${proc.pid}, módulo ${entry.module}).`);
    });

    proc.on('error', (error: Error) => {
      state.lastError = error.message;
      state.pid = null;
      state.state = 'unavailable';
      unavailable = true;
      log(`falha ao iniciar: ${error.message}`);
    });

    proc.on('exit', (code) => {
      if (child === proc) {
        child = null;
        state.pid = null;
      }
      if (stopping) {
        state.state = 'stopped';
        return;
      }
      if (state.state === 'external') return;
      if (
        /address already in use|EADDRINUSE|Errno 10048|Only one usage of each socket address|apenas uma utiliza/i.test(
          stderrBuffer
        )
      ) {
        // Corrida com outro processo (ex.: Electron) que já subiu o sidecar.
        state.state = 'external';
        state.lastError = null;
        log(`porta ${port} já ocupada por outro sidecar — reutilizando.`);
        return;
      }
      if (/ModuleNotFoundError|No module named/i.test(stderrBuffer)) {
        state.state = 'unavailable';
        state.lastError = 'dependências Python ausentes';
        unavailable = true;
        log('dependências Python ausentes. Rode: npm run sidecar:install');
        return;
      }
      scheduleRestart(`código ${code ?? 'desconhecido'}`);
    });
  };

  const maybeSpawn = async (): Promise<void> => {
    if (stopping || unavailable) return;
    // Evita duplicar processo caso alguém já tenha subido o sidecar manualmente.
    if (await probeSidecarHealth(url, probeTimeoutMs)) {
      state.state = 'external';
      log(`sidecar já ativo em ${url} — reutilizando sem iniciar outro.`);
      return;
    }
    if (stopping || unavailable) return;
    spawnOnce();
  };

  const stop = async (): Promise<void> => {
    stopping = true;
    healthySinceMs = null;
    if (probeTimer) {
      clearInterval(probeTimer);
      probeTimer = null;
    }
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    const proc = child;
    if (!proc) {
      state.state = 'stopped';
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // processo já encerrado
        }
        finish();
      }, 3000);
      timer.unref?.();
      proc.once('exit', finish);
      try {
        proc.kill();
      } catch {
        finish();
      }
    });
    state.state = 'stopped';
    state.pid = null;
    log('encerrado.');
  };

  const start = async (): Promise<boolean> => {
    if (!entry || !pythonBin) {
      state.state = 'unavailable';
      state.lastError = 'sidecar Python não encontrado no projeto';
      return false;
    }
    if (child) return true;
    stopping = false;
    unavailable = false;
    state.restarts = 0;
    state.lastError = null;
    state.state = 'starting';
    ensureProbeLoop();
    await maybeSpawn();
    return snapshot().state !== 'unavailable';
  };

  // Autostart: ligado por padrão; `CALMON_ENABLE_PYTHON_WORKER=0` apenas
  // impede a subida automática (o start manual continua disponível).
  if (entry && pythonBin) {
    if (isSidecarAutostartEnabled()) {
      ensureProbeLoop();
      void maybeSpawn();
    } else {
      state.state = 'disabled';
      log('autostart desativado (CALMON_ENABLE_PYTHON_WORKER=0).');
    }
  }

  const supervisor: SidecarSupervisor = { status: snapshot, start, stop };
  registerSidecarSupervisor(supervisor);
  return supervisor;
}
