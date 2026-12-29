import test from 'node:test';
import assert from 'node:assert/strict';

interface CapturedCall {
  url: string;
  init: RequestInit;
}

const calls: CapturedCall[] = [];

const fakeFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  calls.push({ url: String(input), init });
  return { ok: true, json: async () => ({}) } as Response;
};

const fakeWindow = {
  fetch: fakeFetch,
  location: { origin: 'http://tauri.localhost' },
};

(globalThis as unknown as { window: unknown }).window = fakeWindow;

const transport = await import('./sessionTransport');
const client = await import('../api/client');

function lastCall(): CapturedCall {
  const call = calls[calls.length - 1];
  assert.ok(call);
  return call;
}

function headersOf(call: CapturedCall): Headers {
  return new Headers(call.init.headers);
}

test('web/Electron mantêm as chamadas relativas', async () => {
  client.setBackendOrigin(null);
  await transport.apiFetch('/api/v1/agents');

  const call = lastCall();
  assert.equal(call.url, '/api/v1/agents');
  assert.equal(call.init.credentials, 'include');
  assert.equal(headersOf(call).get('X-Requested-With'), 'XMLHttpRequest');
});

test('no Tauri a base é prefixada e a sessão é anexada', async () => {
  client.setBackendOrigin('http://127.0.0.1:4317');
  transport.setClientSessionToken('tok-1');

  await transport.apiFetch('/api/v1/agents');

  const call = lastCall();
  assert.equal(call.url, 'http://127.0.0.1:4317/api/v1/agents');
  assert.equal(headersOf(call).get('X-calmon-Session'), 'tok-1');
});

test('URL absoluta do backend local também recebe a sessão', async () => {
  client.setBackendOrigin('http://127.0.0.1:4317');
  transport.setClientSessionToken('tok-1');

  await transport.apiFetch('http://127.0.0.1:4317/api/v1/agents');

  const call = lastCall();
  assert.equal(call.url, 'http://127.0.0.1:4317/api/v1/agents');
  assert.equal(headersOf(call).get('X-calmon-Session'), 'tok-1');
});

test('URLs fora da API não são prefixadas nem recebem sessão', async () => {
  client.setBackendOrigin('http://127.0.0.1:4317');
  transport.setClientSessionToken('tok-1');

  await transport.apiFetch('http://example.com/health');
  assert.equal(lastCall().url, 'http://example.com/health');
  assert.equal(headersOf(lastCall()).has('X-calmon-Session'), false);

  await transport.apiFetch('/health');
  assert.equal(lastCall().url, '/health');
});

test('installSessionTransport aplica a base ao fetch global', async () => {
  client.setBackendOrigin('http://127.0.0.1:4317');
  transport.installSessionTransport();

  await fakeWindow.fetch('/api/v1/wrapped');

  assert.equal(lastCall().url, 'http://127.0.0.1:4317/api/v1/wrapped');
});
