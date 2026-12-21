/**
 * Encaminhamento Express → Axum do `broadcastRealtimeEvent` quando o
 * WebSocket nativo é dono dos clientes (`CALMON_RUST_WS=1`).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import {
  broadcastRealtimeEvent,
  flushRealtimeBridge,
  sendRealtimeEventToTarget,
} from './telemetryLogger.ts';

const ENV_KEYS = ['CALMON_RUST_WS', 'CALMON_INTERNAL_EVENT_TOKEN', 'CALMON_AXUM_PORT'] as const;

function saveEnv(): Record<string, string | undefined> {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

type Captured = { headers: http.IncomingHttpHeaders; body: string };

/** Servidor local que captura os POSTs do encaminhamento e responde 200. */
async function captureServer(): Promise<{
  port: number;
  captured: Captured[];
  close: () => Promise<void>;
}> {
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      captured.push({
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('sem CALMON_RUST_WS=1 nada é encaminhado ao Axum', async () => {
  const saved = saveEnv();
  const hub = await captureServer();
  try {
    delete process.env.CALMON_RUST_WS;
    process.env.CALMON_INTERNAL_EVENT_TOKEN = 'token';
    process.env.CALMON_AXUM_PORT = String(hub.port);
    broadcastRealtimeEvent('probe', { n: 1 });
    await flushRealtimeBridge();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(hub.captured.length, 0);
  } finally {
    restoreEnv(saved);
    await hub.close();
  }
});

test('com CALMON_RUST_WS=1 encaminha broadcast e alvo, preservando a ordem', async () => {
  const saved = saveEnv();
  const hub = await captureServer();
  try {
    process.env.CALMON_RUST_WS = '1';
    process.env.CALMON_INTERNAL_EVENT_TOKEN = 'token-interno';
    process.env.CALMON_AXUM_PORT = String(hub.port);

    broadcastRealtimeEvent('primeiro', { n: 1 });
    sendRealtimeEventToTarget({ username: 'ana' }, 'segundo', { n: 2 });
    broadcastRealtimeEvent('terceiro', null);
    await flushRealtimeBridge();

    assert.equal(hub.captured.length, 3);
    assert.equal(hub.captured[0].headers['x-calmon-internal-token'], 'token-interno');
    assert.match(String(hub.captured[0].headers['content-type']), /application\/json/);
    assert.deepEqual(JSON.parse(hub.captured[0].body), {
      type: 'primeiro',
      payload: { n: 1 },
    });
    assert.deepEqual(JSON.parse(hub.captured[1].body), {
      type: 'segundo',
      payload: { n: 2 },
      target: { username: 'ana' },
    });
    assert.deepEqual(JSON.parse(hub.captured[2].body), {
      type: 'terceiro',
      payload: null,
    });
  } finally {
    restoreEnv(saved);
    await hub.close();
  }
});

test('falha do hub não derruba o broadcast local', async () => {
  const saved = saveEnv();
  try {
    // Porta loopback fechada: o POST falha e é engolido (best-effort).
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    process.env.CALMON_RUST_WS = '1';
    process.env.CALMON_INTERNAL_EVENT_TOKEN = 'token-interno';
    process.env.CALMON_AXUM_PORT = String(port);
    assert.doesNotThrow(() => broadcastRealtimeEvent('probe', { n: 1 }));
    await flushRealtimeBridge();
  } finally {
    restoreEnv(saved);
  }
});
