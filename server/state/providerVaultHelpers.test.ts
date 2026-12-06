import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request } from 'express';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  EXTERNAL_PROVIDER_IDS,
  EXTERNAL_PROVIDERS,
  encryptProviderSecret,
  maskApiKey,
} from '../providers/providerEngine.ts';
import { resolveExternalCredentialForRequest } from './providerVaultHelpers.ts';

function makeRequest(): Request {
  return { headers: {}, secure: false } as unknown as Request;
}

function withIsolatedEnv(
  overrides: Record<string, string | undefined>,
  fn: () => void
): void {
  const saved = new Map<string, string | undefined>();
  for (const id of EXTERNAL_PROVIDER_IDS) {
    const envVar = EXTERNAL_PROVIDERS[id].envVar;
    saved.set(envVar, process.env[envVar]);
    delete process.env[envVar];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function createTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-vault-resolve-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  return {
    store,
    cleanup: () => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('resolveExternalCredentialForRequest usa chave de ambiente quando não há cofre', () => {
  const { store, cleanup } = createTempStore();
  try {
    withIsolatedEnv({ NVIDIA_API_KEY: 'nvapi-env-test-1234567890' }, () => {
      const credential = resolveExternalCredentialForRequest(makeRequest(), store, 'admin');
      assert.ok(credential);
      assert.equal(credential.provider, 'nvidia');
      assert.equal(credential.source, 'env');
      assert.equal(credential.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
      assert.equal(credential.apiKey, 'nvapi-env-test-1234567890');
    });
  } finally {
    cleanup();
  }
});

test('resolveExternalCredentialForRequest prioriza o provedor padrão do cofre sobre o ambiente', () => {
  const { store, cleanup } = createTempStore();
  try {
    const apiKey = 'nvapi-vault-test-1234567890';
    store.upsertProviderVaultKey({
      key_id: 'session_nvidia',
      owner_user_id: 'admin',
      provider: 'nvidia',
      label: 'NVIDIA NIM',
      encrypted_api_key: encryptProviderSecret(apiKey),
      masked_key: maskApiKey(apiKey),
      base_url: 'https://integrate.api.nvidia.com/v1',
      default_model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      is_active: true,
      is_default: true,
    });

    withIsolatedEnv({ NVIDIA_API_KEY: 'nvapi-env-test-1234567890' }, () => {
      const credential = resolveExternalCredentialForRequest(makeRequest(), store, 'admin');
      assert.ok(credential);
      assert.equal(credential.source, 'session_vault');
      assert.equal(credential.apiKey, apiKey);
    });
  } finally {
    cleanup();
  }
});
