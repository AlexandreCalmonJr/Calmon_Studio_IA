import test from 'node:test';
import assert from 'node:assert/strict';

(globalThis as unknown as { window: unknown }).window = {
  location: {
    origin: 'http://localhost:3000',
    protocol: 'http:',
    host: 'localhost:3000',
  },
};
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const client = await import('./client');

test('API_BASE começa relativo no web/Electron', () => {
  assert.equal(client.getBackendOrigin(), '');
  assert.equal(client.API_BASE, '/api/v1');
  assert.equal(client.getApiBase(), '/api/v1');
});

test('setBackendOrigin aplica a origem absoluta do Tauri no API_BASE', () => {
  assert.equal(client.setBackendOrigin('http://127.0.0.1:4317'), 'http://127.0.0.1:4317/api/v1');
  assert.equal(client.API_BASE, 'http://127.0.0.1:4317/api/v1');
  assert.equal(client.getBackendOrigin(), 'http://127.0.0.1:4317');
});

test('setBackendOrigin ignora URLs fora do contrato loopback', () => {
  client.setBackendOrigin('http://evil.example:4317');
  assert.equal(client.getBackendOrigin(), '');
  assert.equal(client.API_BASE, '/api/v1');
});

test('getBackendWsUrl prefixa o WebSocket com a origem do backend', () => {
  client.setBackendOrigin('http://127.0.0.1:4317');
  assert.equal(client.getBackendWsUrl('/ws'), 'ws://127.0.0.1:4317/ws');
  assert.equal(client.getBackendWsUrl('chat/ws'), 'ws://127.0.0.1:4317/chat/ws');

  client.setBackendOrigin('https://127.0.0.1:4317');
  assert.equal(client.getBackendWsUrl(), 'wss://127.0.0.1:4317/ws');

  client.setBackendOrigin(null);
  assert.equal(client.getBackendWsUrl(), 'ws://localhost:3000/ws');
});
