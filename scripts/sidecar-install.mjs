#!/usr/bin/env node
/**
 * Instalador idempotente do worker Python.
 *
 * Uso:
 *   node scripts/sidecar-install.mjs                 # perfil core (rápido)
 *   node scripts/sidecar-install.mjs --profile full  # RAG/TTS completos
 *   node scripts/sidecar-install.mjs --check         # só valida o ambiente
 *   node scripts/sidecar-install.mjs --force         # reinstala dependências
 *
 * Garante:
 *  - um `.venv` na raiz do projeto (preferindo Python 3.12, depois 3.11);
 *  - dependências instaladas apenas quando o requirements muda;
 *  - validação de imports essenciais ao final.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WINDOWS = process.platform === 'win32';
const VENV_DIR = path.join(ROOT, '.venv');
const VENV_PYTHON = IS_WINDOWS
  ? path.join(VENV_DIR, 'Scripts', 'python.exe')
  : path.join(VENV_DIR, 'bin', 'python3');
const MARKER = path.join(VENV_DIR, '.calmon-requirements.sha256');

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const checkOnly = argv.includes('--check');
const profileIndex = argv.indexOf('--profile');
const profile = profileIndex >= 0 ? String(argv[profileIndex + 1] || '').trim() : 'core';

const PROFILES = {
  core: 'services/python-worker/requirements-core.txt',
  full: 'services/python-worker/requirements.txt',
};

function fail(message, hint) {
  console.error(`\n✖ ${message}`);
  if (hint) console.error(`  ${hint}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.quiet ? 'pipe' : 'inherit',
    env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' },
  });
}

function pythonVersion(command, args) {
  const result = spawnSync(
    command,
    [...args, '-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  if (result.status !== 0) return null;
  return String(result.stdout || '').trim();
}

function findBasePython() {
  const explicit = (process.env.PYTHON_BIN || '').trim();
  if (explicit) {
    const version = pythonVersion(explicit, []);
    if (!version) fail(`PYTHON_BIN inválido: ${explicit}`);
    return { command: explicit, args: [], version };
  }

  const candidates = IS_WINDOWS
    ? [
        { command: 'py', args: ['-3.12'] },
        { command: 'py', args: ['-3.11'] },
        { command: 'python3.12', args: [] },
        { command: 'python3.11', args: [] },
        { command: 'python', args: [] },
      ]
    : [
        { command: 'python3.12', args: [] },
        { command: 'python3.11', args: [] },
        { command: 'python3', args: [] },
        { command: 'python', args: [] },
      ];

  for (const candidate of candidates) {
    const version = pythonVersion(candidate.command, candidate.args);
    if (version) return { ...candidate, version };
  }
  return null;
}

function hashRequirements(filePath, profileName) {
  const content = fs.readFileSync(filePath, 'utf8');
  return crypto
    .createHash('sha256')
    .update(`${profileName}\n${content}`)
    .digest('hex');
}

function readMarker() {
  try {
    return fs.readFileSync(MARKER, 'utf8').trim();
  } catch {
    return '';
  }
}

function verifyImports() {
  const required = ['fastapi', 'uvicorn', 'pydantic', 'sqlalchemy'];
  const script = [
    'import importlib.util',
    `mods = ${JSON.stringify(required)}`,
    'missing = [m for m in mods if importlib.util.find_spec(m) is None]',
    'print("missing=" + ",".join(missing))',
    'print("chromadb=" + str(importlib.util.find_spec("chromadb") is not None))',
    'print("sentence_transformers=" + str(importlib.util.find_spec("sentence_transformers") is not None))',
  ].join('\n');

  const result = spawnSync(VENV_PYTHON, ['-c', script], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    return { ok: false, missing: required, chromadb: false, sentenceTransformers: false };
  }
  const output = String(result.stdout || '');
  const missingLine = output.match(/missing=(.*)/)?.[1]?.trim() || '';
  const missing = missingLine ? missingLine.split(',').filter(Boolean) : [];
  return {
    ok: missing.length === 0,
    missing,
    chromadb: /chromadb=True/.test(output),
    sentenceTransformers: /sentence_transformers=True/.test(output),
  };
}

function main() {
  if (!PROFILES[profile]) {
    fail(`Perfil desconhecido: "${profile}"`, 'Use --profile core ou --profile full.');
  }
  const requirementsPath = path.join(ROOT, PROFILES[profile]);
  if (!fs.existsSync(requirementsPath)) {
    fail(`Requirements não encontrado: ${requirementsPath}`);
  }

  console.log(`\n▶ Worker Python — perfil "${profile}"`);
  console.log(`  raiz: ${ROOT}`);

  if (checkOnly) {
    if (!fs.existsSync(VENV_PYTHON)) fail('Ambiente virtual não encontrado.', 'Rode: npm run sidecar:install');
    const imports = verifyImports();
    console.log(`  python: ${pythonVersion(VENV_PYTHON, []) || 'desconhecido'}`);
    console.log(`  imports essenciais: ${imports.ok ? 'ok' : `faltando ${imports.missing.join(', ')}`}`);
    console.log(`  chromadb: ${imports.chromadb ? 'ok' : 'ausente (perfil full)'}`);
    console.log(`  sentence-transformers: ${imports.sentenceTransformers ? 'ok' : 'ausente (perfil full)'}`);
    process.exit(imports.ok ? 0 : 1);
  }

  if (!fs.existsSync(VENV_PYTHON)) {
    const base = findBasePython();
    if (!base) {
      fail(
        'Python não encontrado.',
        'Instale Python 3.12 (ou 3.11) e rode novamente. No Windows: winget install Python.Python.3.12'
      );
    }
    const [major, minor] = base.version.split('.').map(Number);
    if (major !== 3 || minor < 10) {
      fail(`Python ${base.version} é antigo demais.`, 'Use Python 3.11 ou 3.12.');
    }
    if (minor > 12) {
      console.warn(
        `\n⚠ Python ${base.version} detectado. chromadb/onnxruntime podem não ter wheels para esta versão.`
      );
      console.warn('  Recomendado: Python 3.12 (ou 3.11).');
    }

    console.log(`  criando .venv com Python ${base.version}...`);
    const created = run(base.command, [...base.args, '-m', 'venv', VENV_DIR]);
    if (created.status !== 0 || !fs.existsSync(VENV_PYTHON)) {
      fail('Falha ao criar o ambiente virtual (.venv).');
    }
  }

  const wantedHash = hashRequirements(requirementsPath, profile);
  const installedHash = readMarker();
  const imports = verifyImports();

  if (!force && wantedHash === installedHash && imports.ok) {
    console.log('  dependências já estão atualizadas (nada a fazer).');
    report(imports);
    return;
  }

  console.log('  atualizando pip...');
  run(VENV_PYTHON, ['-m', 'pip', 'install', '--upgrade', 'pip'], { quiet: true });

  console.log(`  instalando ${PROFILES[profile]}...`);
  const installed = run(VENV_PYTHON, ['-m', 'pip', 'install', '-r', requirementsPath]);
  if (installed.status !== 0) {
    fail(
      'Falha ao instalar as dependências Python.',
      'Verifique a conexão e a versão do Python (recomendado 3.12).'
    );
  }

  fs.writeFileSync(MARKER, `${wantedHash}\n`, 'utf8');
  const finalImports = verifyImports();
  if (!finalImports.ok) {
    fail(`Imports essenciais ausentes após instalação: ${finalImports.missing.join(', ')}`);
  }
  report(finalImports);
}

function report(imports) {
  console.log('\n✔ Worker Python pronto.');
  console.log(`  binário: ${VENV_PYTHON}`);
  console.log(`  chromadb: ${imports.chromadb ? 'ok' : 'ausente (use --profile full)'}`);
  console.log(
    `  sentence-transformers: ${imports.sentenceTransformers ? 'ok' : 'ausente (use --profile full)'}`
  );
  console.log('\n  O supervisor usa este .venv automaticamente. Reinicie o servidor.\n');
}

main();
