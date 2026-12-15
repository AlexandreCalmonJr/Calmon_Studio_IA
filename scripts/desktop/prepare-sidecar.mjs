#!/usr/bin/env node
/**
 * Prepara os artefatos do sidecar Node para o bundle Tauri 2.
 *
 * - Copia o `node` atual para `src-tauri/binaries/calmon-node-<target-triple>[.exe]`
 *   (externalBin: o Tauri instala o binário ao lado do executável do app).
 * - Copia o servidor standalone para `src-tauri/resources/server.mjs`
 *   (resources: o Tauri instala em `resource_dir()`).
 *
 * Não baixa nada e é idempotente: arquivos já atualizados são ignorados.
 * Gere o servidor antes com `npm run build:server:standalone`.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tauriDir = path.join(repoRoot, 'src-tauri');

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

const triple = hostTriple();
const nodeSource = process.execPath;
const nodeExtension = process.platform === 'win32' ? '.exe' : '';
const nodeDestination = path.join(tauriDir, 'binaries', `calmon-node-${triple}${nodeExtension}`);

const serverSource = path.join(repoRoot, 'dist-server', 'server.standalone.mjs');
const serverDestination = path.join(tauriDir, 'resources', 'server.mjs');

if (!copyIfChanged(nodeSource, nodeDestination, 'node embarcado')) {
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

console.log(
  `[prepare-sidecar] pronto para ${triple}: ` +
    `externalBin=${path.relative(repoRoot, nodeDestination)} ` +
    `resource=${path.relative(repoRoot, serverDestination)}`
);
