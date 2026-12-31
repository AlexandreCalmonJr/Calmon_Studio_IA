#!/usr/bin/env node
/**
 * Prepara os artefatos do sidecar Node + runtime Python para o bundle Tauri 2.
 *
 * - Copia o `node` atual para `src-tauri/binaries/calmon-node-<target-triple>[.exe]`
 *   (externalBin: o Tauri instala o binário ao lado do executável do app).
 * - Copia o Axum (`src-rust/target/release/calmon-api[.exe]`) para
 *   `src-tauri/binaries/calmon-api-<target-triple>[.exe]` (externalBin da Fase 4b).
 * - Copia o servidor standalone para `src-tauri/resources/server.mjs`
 *   (resources: o Tauri instala em `resource_dir()`).
 * - Baixa o Python standalone 3.12 (python-build-standalone, Windows/Linux x64/ARM64) para
 *   `src-tauri/resources/python/` (gitignored, empacotado como recurso).
 *
 * Idempotente: arquivos já atualizados são ignorados e o runtime Python só é
 * baixado/extraído quando o marcador não confere (tamanho + sha256 pinados).
 * Gere o servidor antes com `npm run build:server:standalone` e o Axum com
 * `cargo build --release -p calmon-api --manifest-path src-rust/Cargo.toml`.
 *
 * Runtime Python: `CALMON_SKIP_PYTHON_RUNTIME=1` pula o passo;
 * `CALMON_PYTHON_RUNTIME_ARCHIVE` usa um .tar.gz local; `CALMON_PYTHON_RUNTIME_URL`
 * e `CALMON_PYTHON_RUNTIME_SHA256`/`_SIZE` sobrescrevem o pin (espelhos/offline).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tauriDir = path.join(repoRoot, 'src-tauri');

/**
 * Runtimes Python standalone 3.12.16 pinados por plataforma.
 * Tamanho e SHA-256 vêm dos assets da release oficial 20261215 do
 * astral-sh/python-build-standalone; atualize os campos juntos.
 */
const PYTHON_RUNTIMES = {
  'win32-x64': {
    version: '3.12.16', release: '20261215',
    asset: 'cpython-3.12.16+20261215-x86_64-pc-windows-msvc-install_only.tar.gz',
    size: 47572318,
    sha256: 'b5bd28026facbca690b9bd546d98e638a1fa9351298de0896f0d31073c4e7a81',
    url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only.tar.gz',
  },
  'win32-arm64': {
    version: '3.12.16', release: '20261215',
    asset: 'cpython-3.12.16+20261215-aarch64-pc-windows-msvc-install_only.tar.gz',
    size: 44880407,
    sha256: 'a842b95eceea309be6ab2bafc75c53babf777b8a587ea77d972bca227305e64c',
    url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-aarch64-pc-windows-msvc-install_only.tar.gz',
  },
  'linux-x64': {
    version: '3.12.16', release: '20261215',
    asset: 'cpython-3.12.16+20261215-x86_64-unknown-linux-gnu-install_only.tar.gz',
    size: 59846364,
    sha256: 'bcf13b51a5db1de95ae4e72498c0d46f14dd79a7fee55b58cb7f4166687b9093',
    url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only.tar.gz',
  },
  'linux-arm64': {
    version: '3.12.16', release: '20261215',
    asset: 'cpython-3.12.16+20261215-aarch64-unknown-linux-gnu-install_only.tar.gz',
    size: 47456695,
    sha256: '71bdb4f0109369e12e46517eaf12b0b665164afa7742845e7bca9344ae66e7ae',
    url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-aarch64-unknown-linux-gnu-install_only.tar.gz',
  },
};

function bundledPythonExecutable(root = pythonDestination) {
  return process.platform === 'win32'
    ? path.join(root, 'python.exe')
    : path.join(root, 'bin', 'python3');
}

const resourcesDir = path.join(tauriDir, 'resources');
const pythonDestination = path.join(resourcesDir, 'python');
const pythonCacheDir = path.join(tauriDir, 'target', 'python-runtime-cache');
const pythonMarker = path.join(pythonCacheDir, 'installed.json');
// Fica fora de `resources/python` para nunca ser empacotado.
const pythonStaging = path.join(resourcesDir, '.python-staging');

const HOST_TRIPLES = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
};

function hostTriple() {
  const key = `${process.platform}-${process.arch}`;
  const triple = HOST_TRIPLES[key];
  if (!triple) {
    console.error(
      `[prepare-sidecar] Plataforma não suportada: ${key}. ` +
        `Adicione o target triple correspondente em scripts/desktop/prepare-sidecar.mjs.`
    );
    process.exit(1);
  }
  return triple;
}

function copyIfChanged(source, destination, label) {
  if (!existsSync(source)) {
    console.error(`[prepare-sidecar] ${label}: origem não encontrada: ${source}`);
    return false;
  }
  const sourceStat = statSync(source);
  if (existsSync(destination)) {
    const destinationStat = statSync(destination);
    if (destinationStat.size === sourceStat.size && destinationStat.mtimeMs >= sourceStat.mtimeMs) {
      console.log(`[prepare-sidecar] ${label}: já atualizado (${destination})`);
      return true;
    }
  }
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  console.log(`[prepare-sidecar] ${label}: ${source} -> ${destination}`);
  return true;
}

/** Deixa um README quando o runtime não foi empacotado (build segue degradando). */
function ensurePythonPlaceholder(reason) {
  if (existsSync(bundledPythonExecutable())) return;
  mkdirSync(pythonDestination, { recursive: true });
  writeFileSync(
    path.join(pythonDestination, 'README.md'),
    [
      '# Runtime Python gerado',
      '',
      'Este diretório é preenchido por `npm run desktop:tauri:prepare-sidecar`',
      '(python-build-standalone 3.12, ADR-007) e nunca é versionado.',
      '',
      `Motivo atual: ${reason}`,
      '',
      'Sem o runtime, o Worker não é autossuficiente: o supervisor local tenta',
      '`CALMON_PYTHON_HOME`/`PYTHON_BIN`/`.venv`/`PATH` do usuário, se disponíveis.',
      '',
    ].join('\n')
  );
  console.warn(`[prepare-sidecar] runtime Python não empacotado: ${reason}`);
}

/** GET com redirects (GitHub → objects.githubusercontent.com) gravando em arquivo. */
function downloadFile(url, destination, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? httpsGet : httpGet;
    const request = client(url, (response) => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        if (redirectsLeft <= 0) {
          reject(new Error(`excesso de redirecionamentos ao baixar ${url}`));
          return;
        }
        const next = new URL(response.headers.location, url).toString();
        resolve(downloadFile(next, destination, redirectsLeft - 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`HTTP ${status} ao baixar ${url}`));
        return;
      }
      let received = 0;
      response.on('data', (chunk) => {
        received += chunk.length;
      });
      response.on('error', reject);
      const file = createWriteStream(destination);
      file.on('error', reject);
      file.on('finish', () => file.close(() => resolve({ bytes: received })));
      response.pipe(file);
    });
    request.on('error', reject);
    request.setTimeout(120000, () => request.destroy(new Error('timeout ao baixar o runtime Python')));
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function readPythonMarker() {
  try {
    return JSON.parse(readFileSync(pythonMarker, 'utf8'));
  } catch {
    return null;
  }
}

async function preparePythonRuntime() {
  const skip = ['1', 'true', 'yes'].includes(
    (process.env.CALMON_SKIP_PYTHON_RUNTIME || '').trim().toLowerCase()
  );
  if (skip) {
    ensurePythonPlaceholder('CALMON_SKIP_PYTHON_RUNTIME definido');
    return;
  }
  const runtime = PYTHON_RUNTIMES[`${process.platform}-${process.arch}`];
  if (!runtime) {
    ensurePythonPlaceholder(
      `não há runtime Python 3.12 pinado para ${process.platform}-${process.arch}`
    );
    return;
  }

  const url = (process.env.CALMON_PYTHON_RUNTIME_URL || '').trim() || runtime.url;
  const expectedSha = (
    (process.env.CALMON_PYTHON_RUNTIME_SHA256 || '').trim() || runtime.sha256
  ).toLowerCase();
  const expectedSize =
    Number((process.env.CALMON_PYTHON_RUNTIME_SIZE || '').trim()) || runtime.size;
  const localArchive = (process.env.CALMON_PYTHON_RUNTIME_ARCHIVE || '').trim();

  const installed = readPythonMarker();
  if (
    installed?.sha256 === expectedSha &&
    existsSync(bundledPythonExecutable())
  ) {
    console.log(
      `[prepare-sidecar] runtime Python ${installed.version}+${installed.release}: já instalado (${path.relative(repoRoot, pythonDestination)})`
    );
    return;
  }

  mkdirSync(pythonCacheDir, { recursive: true });
  const archivePath = localArchive
    ? path.resolve(localArchive)
    : path.join(
        pythonCacheDir,
        decodeURIComponent(path.basename(new URL(url).pathname)) || runtime.asset
      );

  if (localArchive) {
    if (!existsSync(archivePath)) {
      throw new Error(`arquivo local do runtime Python não encontrado: ${archivePath}`);
    }
    console.log(`[prepare-sidecar] usando arquivo local do runtime Python: ${archivePath}`);
  } else if (!existsSync(archivePath) || statSync(archivePath).size !== expectedSize) {
    rmSync(archivePath, { force: true });
    console.log(
      `[prepare-sidecar] baixando Python ${runtime.version} standalone ` +
        `(${(expectedSize / 1024 / 1024).toFixed(1)} MB): ${url}`
    );
    const { bytes } = await downloadFile(url, archivePath);
    if (expectedSize && bytes !== expectedSize) {
      rmSync(archivePath, { force: true });
      throw new Error(`tamanho inesperado do runtime Python: ${bytes} bytes (esperado ${expectedSize})`);
    }
  } else {
    console.log(`[prepare-sidecar] runtime Python em cache: ${archivePath}`);
  }

  if (!expectedSize || statSync(archivePath).size !== expectedSize) {
    throw new Error(
      `tamanho do runtime Python não confere: ${statSync(archivePath).size} bytes (esperado ${expectedSize})`
    );
  }
  const actualSha = await sha256File(archivePath);
  if (expectedSha && actualSha !== expectedSha) {
    // Só descarta o cache que nós baixamos; arquivo local do usuário fica intacto.
    if (!localArchive) rmSync(archivePath, { force: true });
    throw new Error(`sha256 do runtime Python não confere: obtido ${actualSha}, esperado ${expectedSha}`);
  }

  rmSync(pythonStaging, { recursive: true, force: true });
  mkdirSync(pythonStaging, { recursive: true });
  const tar = spawnSync('tar', ['-xzf', archivePath, '-C', pythonStaging], { stdio: 'inherit' });
  if (tar.error || tar.status !== 0) {
    throw new Error(
      `falha ao extrair ${archivePath} com tar: ${tar.error?.message ?? `status ${tar.status}`}`
    );
  }
  const extracted = path.join(pythonStaging, 'python');
  if (!existsSync(bundledPythonExecutable(extracted))) {
    throw new Error(`interpretador Python ausente no runtime extraído: ${bundledPythonExecutable(extracted)}`);
  }

  // Troca atômica: staging e destino ficam no mesmo volume.
  rmSync(pythonDestination, { recursive: true, force: true });
  renameSync(extracted, pythonDestination);
  rmSync(pythonStaging, { recursive: true, force: true });

  writeFileSync(
    pythonMarker,
    `${JSON.stringify(
      {
        version: runtime.version,
        release: runtime.release,
        sha256: actualSha,
        archiveBytes: expectedSize,
        source: localArchive ? 'local-archive' : url,
        installedAt: new Date().toISOString(),
      },
      null,
      2
    )}\n`
  );
  console.log(
    `[prepare-sidecar] runtime Python ${runtime.version}+${runtime.release} instalado em ${path.relative(repoRoot, pythonDestination)} (sha256 ${actualSha.slice(0, 12)}…)`
  );
}

/** Empacota o código do worker no mesmo app root que o Axum usa em produção. */
function preparePythonWorkerSource() {
  const source = path.join(repoRoot, 'services', 'python-worker', 'app');
  const destination = path.join(resourcesDir, 'services', 'python-worker', 'app');
  if (!existsSync(path.join(source, 'main.py'))) {
    throw new Error(`entrada do worker Python não encontrada: ${path.join(source, 'main.py')}`);
  }
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, {
    recursive: true,
    filter: (entry) => !entry.includes('__pycache__') && !entry.endsWith('.pyc'),
  });
  console.log(`[prepare-sidecar] código do worker Python: ${path.relative(repoRoot, destination)}`);
}

/** Instala o perfil core no interpretador empacotado para o worker subir sem .venv externo. */
function installBundledPythonWorker() {
  const python = bundledPythonExecutable();
  const requirements = path.join(repoRoot, 'services', 'python-worker', 'requirements-core.txt');
  if (!existsSync(python)) {
    const skipped = ['1', 'true', 'yes'].includes(
      (process.env.CALMON_SKIP_PYTHON_RUNTIME || '').trim().toLowerCase()
    );
    if (skipped) {
      console.warn('[prepare-sidecar] runtime Python ignorado; worker ficará indisponível neste bundle');
      return;
    }
    throw new Error(`Python empacotado não encontrado: ${python}`);
  }
  const result = spawnSync(
    python,
    ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', requirements],
    { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' } }
  );
  if (result.error || result.status !== 0) {
    throw new Error(`falha ao instalar dependências core no Python empacotado: ${result.error?.message ?? result.status}`);
  }
  console.log('[prepare-sidecar] dependências core instaladas no Python empacotado');
}

const triple = hostTriple();
const nodeSource = process.execPath;
const executableExtension = process.platform === 'win32' ? '.exe' : '';
const nodeDestination = path.join(tauriDir, 'binaries', `calmon-node-${triple}${executableExtension}`);

// Fase 4b: o Axum é empacotado como externalBin ao lado do Node. O binário vem
// do workspace src-rust (build release próprio, fora do cargo do shell).
const axumSource = path.join(
  repoRoot,
  'src-rust',
  'target',
  'release',
  `calmon-api${executableExtension}`
);
const axumDestination = path.join(
  tauriDir,
  'binaries',
  `calmon-api-${triple}${executableExtension}`
);

const serverSource = path.join(repoRoot, 'dist-server', 'server.standalone.mjs');
const serverDestination = path.join(tauriDir, 'resources', 'server.mjs');

if (!copyIfChanged(nodeSource, nodeDestination, 'node embarcado')) {
  process.exit(1);
}

if (!existsSync(axumSource)) {
  console.error(
    `[prepare-sidecar] binário Axum ausente: ${axumSource}\n` +
      `[prepare-sidecar] rode antes: cargo build --release -p calmon-api --manifest-path src-rust/Cargo.toml`
  );
  process.exit(1);
}
if (!copyIfChanged(axumSource, axumDestination, 'Axum (calmon-api)')) {
  process.exit(1);
}

if (!existsSync(serverSource)) {
  console.error(
    `[prepare-sidecar] servidor standalone ausente: ${serverSource}\n` +
      `[prepare-sidecar] rode antes: npm run build:server:standalone`
  );
  process.exit(1);
}
if (!copyIfChanged(serverSource, serverDestination, 'servidor standalone')) {
  process.exit(1);
}

// Por último: os outros artefatos já estão prontos mesmo se o download falhar.
let pythonReady = true;
try {
  await preparePythonRuntime();
  preparePythonWorkerSource();
  if (existsSync(bundledPythonExecutable())) {
    installBundledPythonWorker();
  }
} catch (error) {
  pythonReady = false;
  ensurePythonPlaceholder(error.message);
  console.error(`[prepare-sidecar] FALHA ao preparar o runtime Python: ${error.message}`);
  console.error(
    '[prepare-sidecar] os demais artefatos foram preparados; corrija a rede/arquivo e rode de novo ' +
      '(ou defina CALMON_SKIP_PYTHON_RUNTIME=1 para empacotar sem runtime Python).'
  );
}

console.log(
  `[prepare-sidecar] pronto para ${triple}: ` +
    `externalBin=${path.relative(repoRoot, nodeDestination)} + ${path.relative(repoRoot, axumDestination)} ` +
    `resource=${path.relative(repoRoot, serverDestination)} + ${path.relative(repoRoot, pythonDestination)}`
);

if (!pythonReady) process.exitCode = 1;
