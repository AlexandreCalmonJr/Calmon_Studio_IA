import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VAULT_PIN_FILE_NAME,
  resolveVaultDataDir,
  resolveVaultSecret,
  resolveVaultSecretPath,
} from './vaultSecret.ts';

const MANAGED_ENV_KEYS = ['JARVIS_VAULT_PIN', 'SQLITE_DATA_DIR'] as const;
const originalEnv = new Map<string, string | undefined>();

test.before(() => {
  for (const key of MANAGED_ENV_KEYS) {
    originalEnv.set(key, process.env[key]);
  }
});

test.after(() => {
  for (const key of MANAGED_ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

function createTempDataDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vault-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('JARVIS_VAULT_PIN tem precedência sobre arquivo persistido', (t) => {
  const dir = createTempDataDir(t);
  process.env.SQLITE_DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, VAULT_PIN_FILE_NAME), 'pin-persistido', 'utf8');
  process.env.JARVIS_VAULT_PIN = '  pin-do-ambiente  ';

  const result = resolveVaultSecret();

  assert.deepEqual(result, { secret: 'pin-do-ambiente', source: 'env' });
});

test('Sem env, gera e persiste; segunda chamada lê o mesmo segredo', (t) => {
  const dir = createTempDataDir(t);
  process.env.SQLITE_DATA_DIR = dir;
  delete process.env.JARVIS_VAULT_PIN;

  const first = resolveVaultSecret();
  assert.equal(first.source, 'generated');
  assert.ok(first.secret.length > 0, 'segredo gerado deve ser não vazio');

  const secretPath = path.join(dir, VAULT_PIN_FILE_NAME);
  assert.ok(fs.existsSync(secretPath), 'arquivo do PIN deve existir após geração');
  assert.equal(fs.readFileSync(secretPath, 'utf8').trim(), first.secret);

  const second = resolveVaultSecret();
  assert.deepEqual(second, { secret: first.secret, source: 'persisted' });
});

test('Arquivo gerado é não vazio e o caminho respeita SQLITE_DATA_DIR', (t) => {
  const dir = createTempDataDir(t);
  process.env.SQLITE_DATA_DIR = dir;
  delete process.env.JARVIS_VAULT_PIN;

  resolveVaultSecret();

  const secretPath = resolveVaultSecretPath();
  assert.equal(secretPath, path.join(dir, VAULT_PIN_FILE_NAME));
  const contents = fs.readFileSync(secretPath, 'utf8');
  assert.ok(contents.trim().length > 0, 'conteúdo do arquivo gerado deve ser não vazio');
});

test('SQLITE_DATA_DIR com prefixo ~ é expandido para o home do usuário', () => {
  process.env.SQLITE_DATA_DIR = '~/jarvis-vault-tilde-test';
  const expected = path.join(os.homedir(), 'jarvis-vault-tilde-test');
  assert.equal(resolveVaultDataDir(), expected);
  assert.equal(resolveVaultSecretPath(), path.join(expected, VAULT_PIN_FILE_NAME));
  assert.ok(!resolveVaultDataDir().includes('~'), 'não deve criar diretório literal "~"');
});
