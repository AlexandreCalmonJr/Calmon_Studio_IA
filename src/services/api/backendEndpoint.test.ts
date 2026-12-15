import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bootstrapBackendEndpoint,
  discoverBackendOrigin,
  normalizeBackendOrigin,
} from './backendEndpoint';

function fakeSleep() {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

test('normalizeBackendOrigin aceita apenas http/https em 127.0.0.1', () => {
  assert.equal(normalizeBackendOrigin('http://127.0.0.1:4317'), 'http://127.0.0.1:4317');
  assert.equal(normalizeBackendOrigin(' https://127.0.0.1:4317 '), 'https://127.0.0.1:4317');
  assert.equal(normalizeBackendOrigin('http://127.0.0.1:4317/'), 'http://127.0.0.1:4317');
  // Path/query/hash arbitrários são descartados: sobra só a origem.
  assert.equal(
    normalizeBackendOrigin('http://127.0.0.1:4317/api/v1?x=1#y'),
    'http://127.0.0.1:4317'
  );

  assert.equal(normalizeBackendOrigin('http://localhost:4317'), null);
  assert.equal(normalizeBackendOrigin('http://evil.example:4317'), null);
  assert.equal(normalizeBackendOrigin('http://127.0.0.1.evil.example:4317'), null);
  assert.equal(normalizeBackendOrigin('ftp://127.0.0.1:4317'), null);
  assert.equal(normalizeBackendOrigin('javascript:alert(1)'), null);
  assert.equal(normalizeBackendOrigin('http://user:pass@127.0.0.1:4317'), null);
  assert.equal(normalizeBackendOrigin(''), null);
  assert.equal(normalizeBackendOrigin(null), null);
  assert.equal(normalizeBackendOrigin(42), null);
});

test('bootstrapBackendEndpoint mantém base relativa no web e no Electron', async () => {
  for (const runtime of ['web', 'electron'] as const) {
    let called = false;
    const origin = await bootstrapBackendEndpoint({
      runtime,
      getBackendEndpoint: async () => {
        called = true;
        return { url: 'http://127.0.0.1:4317', status: 'ready' };
      },
    });
    assert.equal(origin, '');
    assert.equal(called, false);
  }
});

test('bootstrapBackendEndpoint aplica a origem no Tauri de produção', async () => {
  const origin = await bootstrapBackendEndpoint(
    {
      runtime: 'tauri',
      getBackendEndpoint: async () => ({ url: 'http://127.0.0.1:4317', status: 'ready' }),
    },
    { pageOrigin: 'http://tauri.localhost' }
  );
  assert.equal(origin, 'http://127.0.0.1:4317');
});

test('bootstrapBackendEndpoint mantém relativo no tauri dev (mesmo servidor loopback)', async () => {
  const origin = await bootstrapBackendEndpoint(
    {
      runtime: 'tauri',
      getBackendEndpoint: async () => ({ url: 'http://127.0.0.1:3000', status: 'ready' }),
    },
    { pageOrigin: 'http://localhost:3000' }
  );
  assert.equal(origin, '');
});

test('discoverBackendOrigin usa a origem quando o Tauri já está ready', async () => {
  const { delays, sleep } = fakeSleep();
  const origin = await discoverBackendOrigin(
    async () => ({ url: 'http://127.0.0.1:4317', status: 'ready' }),
    { sleep }
  );
  assert.equal(origin, 'http://127.0.0.1:4317');
  assert.deepEqual(delays, []);
});

test('discoverBackendOrigin repete enquanto o backend está starting', async () => {
  const { delays, sleep } = fakeSleep();
  let calls = 0;
  const origin = await discoverBackendOrigin(
    async () => {
      calls += 1;
      return calls < 3
        ? { url: 'http://127.0.0.1:4317', status: 'starting' }
        : { url: 'http://127.0.0.1:4317', status: 'ready' };
    },
    { attempts: 5, delayMs: 10, sleep }
  );

  assert.equal(origin, 'http://127.0.0.1:4317');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10, 10]);
});

test('discoverBackendOrigin cai para relativo com aviso único e sem vazar a URL', async () => {
  const { delays, sleep } = fakeSleep();
  const warnings: string[] = [];

  const origin = await discoverBackendOrigin(
    async () => ({ url: 'http://127.0.0.1:4317', status: 'starting' }),
    {
      attempts: 3,
      delayMs: 5,
      sleep,
      warn: (message) => warnings.push(message),
    }
  );

  assert.equal(origin, '');
  assert.deepEqual(delays, [5, 5]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes('4317'), false);
  assert.equal(warnings[0].includes('127.0.0.1'), false);
});

test('discoverBackendOrigin tolera falha da ponte e URL inválida', async () => {
  const { sleep } = fakeSleep();
  const warnings: string[] = [];

  const throwing = await discoverBackendOrigin(
    async () => {
      throw new Error('comando ausente');
    },
    { attempts: 2, delayMs: 0, sleep, warn: (m) => warnings.push(m) }
  );
  assert.equal(throwing, '');

  const invalid = await discoverBackendOrigin(
    async () => ({ url: 'http://evil.example:4317', status: 'ready' }),
    { attempts: 2, delayMs: 0, sleep, warn: (m) => warnings.push(m) }
  );
  assert.equal(invalid, '');
  assert.equal(warnings.length, 2);
});
