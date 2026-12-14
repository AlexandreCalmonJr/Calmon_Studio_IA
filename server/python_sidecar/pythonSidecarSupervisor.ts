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

/** PYTHON_BIN explícito → venv do projeto → python do PATH. */
export function resolvePythonBinary(
  appRoot: string,
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  pathExists: (candidate: string) => boolean = fs.existsSync
): string {
  const explicit = (env.PYTHON_BIN || '').trim();
  if (explicit) return explicit;
  const venv =
    platform === 'win32'
      ? path.join(appRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(appRoot, '.venv', 'bin', 'python3');
  if (pathExists(venv)) return venv;
  return platform === 'win32' ? 'python' : 'python3';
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
  const pythonBin = entry ? resolvePythonBinary(appRoot) : null;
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
