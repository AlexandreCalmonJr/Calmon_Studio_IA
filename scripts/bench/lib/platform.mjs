/**
 * Camada de sistema do harness: metadados do ambiente, árvore de processos do
 * Windows (PowerShell/CIM), porta livre, git e detecção de Electron/Playwright.
 *
 * Nenhuma função deste arquivo encerra processos. A coleta é somente leitura.
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const isWindows = process.platform === 'win32';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTimeout(promise, timeoutMs, label = 'operação') {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} excedeu ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Porta TCP livre em loopback (o servidor sobe nela; o app Electron escolhe a própria). */
export function getFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('Não foi possível alocar porta livre.'))));
    });
  });
}

/** Testa se a porta pode ser ligada agora (guarda de porta do alvo Tauri). */
export function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

/** Remove diretório temporário tolerando locks transitórios do SQLite no Windows. */
export async function removeDirWithRetry(dir, attempts = 6) {
  if (!dir) return { removed: true, attempts: 0 };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return { removed: true, attempts: attempt };
    } catch (error) {
      if (attempt === attempts) {
        return { removed: false, attempts: attempt, error: error instanceof Error ? error.message : String(error) };
      }
      await sleep(250);
    }
  }
  return { removed: false, attempts };
}

function parseUnixCpuTime(raw) {
  // Formato ps: [[dd-]hh:]mm:ss
  const text = String(raw || '').trim();
  if (!text) return 0;
  const [daysPart, clockPart] = text.includes('-') ? text.split('-') : ['0', text];
  const days = Number(daysPart) || 0;
  const parts = clockPart.split(':').map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + (Number(part) || 0);
  return days * 86400 + seconds;
}

/** Lista processos normalizados: { pid, ppid, name, rssBytes, cpuSeconds }. */
export async function listProcesses() {
  if (isWindows) {
    const script =
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,UserModeTime,KernelModeTime | ConvertTo-Json -Compress';
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      timeout: 60_000,
    });
    const parsed = JSON.parse(stdout || '[]');
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map((row) => ({
      pid: Number(row.ProcessId) || 0,
      ppid: Number(row.ParentProcessId) || 0,
      name: String(row.Name || ''),
      rssBytes: Number(row.WorkingSetSize) || 0,
      cpuSeconds: ((Number(row.UserModeTime) || 0) + (Number(row.KernelModeTime) || 0)) / 1e7,
    }));
  }

  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,rss=,time=,comm='], { maxBuffer: 16 * 1024 * 1024 });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
      if (!match) return null;
      return {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        name: path.basename(match[5]),
        rssBytes: (Number(match[3]) || 0) * 1024,
        cpuSeconds: parseUnixCpuTime(match[4]),
      };
    })
    .filter(Boolean);
}

/** Mapeia nome do processo para o componente agregado do relatório. */
export function componentForProcess(name) {
  const normalized = String(name || '').toLowerCase().replace(/\.exe$/, '');
  if (normalized.startsWith('calmon-desktop')) return 'tauri-shell';
  if (normalized.startsWith('msedgewebview2')) return 'webview2';
  if (normalized.startsWith('crashpad')) return 'webview2';
  if (normalized.startsWith('electron')) return 'electron';
  if (normalized.startsWith('node')) return 'node';
  if (normalized.startsWith('python')) return 'python';
  if (normalized.startsWith('postgres')) return 'postgres';
  return 'other';
}

/**
 * Filtra a árvore descendente de `rootPid` e agrega RSS/CPU por componente.
 *
 * Atenção: a soma de WorkingSetSize conta páginas compartilhadas mais de uma
 * vez; serve para comparar execuções, não como consumo físico absoluto.
 */
export function collectProcessTree(allProcesses, rootPid) {
  const root = Number(rootPid);
  const childrenByParent = new Map();
  for (const proc of allProcesses) {
    if (!childrenByParent.has(proc.ppid)) childrenByParent.set(proc.ppid, []);
    childrenByParent.get(proc.ppid).push(proc);
  }
  const seen = new Set();
  const queue = [root];
  const selected = [];
  while (queue.length) {
    const pid = queue.shift();
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    const proc = allProcesses.find((item) => item.pid === pid);
    if (proc) selected.push(proc);
    for (const child of childrenByParent.get(pid) || []) queue.push(child.pid);
  }

  const byComponent = {};
  let totalRssBytes = 0;
  let totalCpuSeconds = 0;
  for (const proc of selected) {
    const component = componentForProcess(proc.name);
    if (!byComponent[component]) {
      byComponent[component] = { processCount: 0, rssMB: 0, cpuSeconds: 0 };
    }
    byComponent[component].processCount += 1;
    byComponent[component].rssMB += proc.rssBytes / 1024 / 1024;
    byComponent[component].cpuSeconds += proc.cpuSeconds;
    totalRssBytes += proc.rssBytes;
    totalCpuSeconds += proc.cpuSeconds;
  }
  for (const entry of Object.values(byComponent)) {
    entry.rssMB = Math.round(entry.rssMB * 10) / 10;
    entry.cpuSeconds = Math.round(entry.cpuSeconds * 100) / 100;
  }

  return {
    sampledAt: new Date().toISOString(),
    rootPid: root,
    processCount: selected.length,
    totalRssMB: Math.round((totalRssBytes / 1024 / 1024) * 10) / 10,
    totalCpuSeconds: Math.round(totalCpuSeconds * 100) / 100,
    byComponent,
    processes: selected
      .map((proc) => ({
        pid: proc.pid,
        ppid: proc.ppid,
        name: proc.name,
        component: componentForProcess(proc.name),
        rssMB: Math.round((proc.rssBytes / 1024 / 1024) * 10) / 10,
        cpuSeconds: Math.round(proc.cpuSeconds * 100) / 100,
      }))
      .sort((a, b) => a.component.localeCompare(b.component) || a.pid - b.pid),
  };
}

async function queryWindowsSystemInfo() {
  const script = [
    '$os = Get-CimInstance Win32_OperatingSystem;',
    '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1;',
    '[pscustomobject]@{',
    'osCaption = $os.Caption;',
    'osVersion = $os.Version;',
    'osBuild = $os.BuildNumber;',
    'totalMemoryKB = [int64]$os.TotalVisibleMemorySize;',
    'freeMemoryKB = [int64]$os.FreePhysicalMemory;',
    'cpuName = $cpu.Name;',
    'cpuCores = $cpu.NumberOfCores;',
    'cpuLogical = $cpu.NumberOfLogicalProcessors;',
    'cpuMaxClockMHz = $cpu.MaxClockSpeed',
    '} | ConvertTo-Json -Compress',
  ].join(' ');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

/** Metadados do SO/CPU/RAM/runtime usados para reprodutibilidade do relatório. */
export async function collectSystemMetadata() {
  const cpus = os.cpus();
  const metadata = {
    os: {
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      version: typeof os.version === 'function' ? os.version() : null,
      hostname: os.hostname(),
      caption: null,
      build: null,
    },
    cpu: {
      model: cpus[0]?.model?.trim() || null,
      speedMHz: cpus[0]?.speed || null,
      cores: cpus.length || null,
      logicalProcessors: cpus.length,
      maxClockMHz: null,
    },
    memory: {
      totalMB: Math.round(os.totalmem() / 1024 / 1024),
      freeMB: Math.round(os.freemem() / 1024 / 1024),
    },
    node: process.version,
    powershell: isWindows ? 'powershell.exe' : null,
  };

  if (isWindows) {
    try {
      const info = await queryWindowsSystemInfo();
      metadata.os.caption = info.osCaption || null;
      metadata.os.version = info.osVersion || metadata.os.version;
      metadata.os.build = info.osBuild || null;
      metadata.cpu.model = info.cpuName?.trim() || metadata.cpu.model;
      metadata.cpu.cores = Number(info.cpuCores) || metadata.cpu.cores;
      metadata.cpu.logicalProcessors = Number(info.cpuLogical) || metadata.cpu.logicalProcessors;
      metadata.cpu.maxClockMHz = Number(info.cpuMaxClockSpeed) || null;
      metadata.memory.totalMB = Math.round((Number(info.totalMemoryKB) || 0) / 1024) || metadata.memory.totalMB;
      metadata.memory.freeMB = Math.round((Number(info.freeMemoryKB) || 0) / 1024) || metadata.memory.freeMB;
    } catch (error) {
      metadata.warning = `PowerShell/CIM indisponível para metadados do SO: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return metadata;
}

/** Commit/branch/estado sujo do repositório (nunca falha o benchmark). */
export async function collectGitInfo(repoRoot) {
  const run = async (args) => {
    try {
      const { stdout } = await execFileAsync('git', args, { cwd: repoRoot, windowsHide: true, timeout: 15_000 });
      return stdout.trim();
    } catch {
      return null;
    }
  };
  const commit = await run(['rev-parse', 'HEAD']);
  const branch = await run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = await run(['status', '--porcelain=v1']);
  const dirtyFiles = status ? status.split(/\r?\n/).filter(Boolean) : [];
  return {
    commit,
    shortCommit: commit ? commit.slice(0, 7) : null,
    branch,
    dirty: dirtyFiles.length > 0,
    dirtyFileCount: dirtyFiles.length,
  };
}

/**
 * Detecta o runtime Electron instalado. Neste repositório o binário fica em
 * node_modules/electron/dist/electron.exe; se o download pós-install não rodou,
 * o pacote existe mas não há executável.
 */
export function detectElectronRuntime(repoRoot) {
  const electronPackage = readJsonIfExists(path.join(repoRoot, 'node_modules', 'electron', 'package.json'));
  const version = electronPackage?.version || null;
  const expectedBinary = isWindows
    ? path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron');
  let resolvedPath = null;
  let resolveError = null;
  try {
    const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
    resolvedPath = requireFromRepo('electron');
  } catch (error) {
    resolveError = error instanceof Error ? error.message : String(error);
  }
  const executablePath = resolvedPath && fs.existsSync(resolvedPath) ? resolvedPath : fs.existsSync(expectedBinary) ? expectedBinary : null;
  const available = Boolean(version && executablePath);
  const reason = available
    ? null
    : !version
      ? 'pacote electron não instalado em node_modules'
      : `binário do Electron ausente (${expectedBinary})${resolveError ? `: ${resolveError}` : ''}`;
  return { version, executablePath, available, reason, expectedBinary };
}

/** Detecta o Playwright instalado (usado apenas para os cenários de UI). */
export function detectPlaywright(repoRoot) {
  const playwright = readJsonIfExists(path.join(repoRoot, 'node_modules', 'playwright', 'package.json'));
  const playwrightTest = readJsonIfExists(path.join(repoRoot, 'node_modules', '@playwright', 'test', 'package.json'));
  const version = playwright?.version || playwrightTest?.version || null;
  const available = Boolean(version);
  return {
    version,
    available,
    reason: available ? null : 'playwright/@playwright/test não instalado em node_modules',
  };
}

/**
 * Detecta o shell Tauri 2 de desenvolvimento.
 *
 * O harness inicia o executável de dev (`src-tauri/target/debug/calmon-desktop`)
 * e reutiliza o backend Node via `CALMON_TAURI_DEV_URL`; o exe é obrigatório.
 */
export function detectTauriRuntime(repoRoot) {
  const configPath = path.join(repoRoot, 'src-tauri', 'tauri.conf.json');
  const config = readJsonIfExists(configPath);
  // Padrão: build de dev. `CALMON_BENCH_TAURI_PROFILE=release` mede o binário otimizado.
  const profile = process.env.CALMON_BENCH_TAURI_PROFILE === 'release' ? 'release' : 'debug';
  const expectedBinary = path.join(
    repoRoot,
    'src-tauri',
    'target',
    profile,
    isWindows ? 'calmon-desktop.exe' : 'calmon-desktop',
  );
  const executablePath = fs.existsSync(expectedBinary) ? expectedBinary : null;
  const cli = readJsonIfExists(path.join(repoRoot, 'node_modules', '@tauri-apps', 'cli', 'package.json'));
  const available = Boolean(config && executablePath);
  const reason = available
    ? null
    : !config
      ? 'src-tauri/tauri.conf.json ausente'
      : `executável ${profile} do Tauri ausente (${expectedBinary}); rode \`npm run desktop:tauri:dev\` ou \`cargo build\` em src-tauri`;
  return {
    version: config?.version || null,
    identifier: config?.identifier || null,
    configPath,
    executablePath,
    expectedBinary,
    cliVersion: cli?.version || null,
    available,
    reason,
  };
}
