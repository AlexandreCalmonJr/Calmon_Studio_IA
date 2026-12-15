import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import {
  CORS_ALLOWED_HEADERS,
  corsAllowlist,
  getConfiguredAllowedOrigins,
  isOriginAllowed,
  normalizeOrigin,
} from './corsAllowlist.ts';

test('normalizeOrigin: origem exata, sem path/credenciais e fail closed', () => {
  assert.equal(normalizeOrigin('http://tauri.localhost/'), 'http://tauri.localhost');
  assert.equal(normalizeOrigin('TAURI://LOCALHOST'), 'tauri://localhost');
  assert.equal(normalizeOrigin('https://example.com/app?x=1'), 'https://example.com');
  assert.equal(normalizeOrigin('https://user:pass@example.com'), null);
  assert.equal(normalizeOrigin('*'), null);
  assert.equal(normalizeOrigin('null'), null);
  assert.equal(normalizeOrigin('not a url'), null);
  assert.equal(normalizeOrigin(''), null);
  assert.equal(normalizeOrigin(undefined), null);
});

test('isOriginAllowed: shell Tauri, env explícito, same-host e loopback em dev', () => {
  // Shell Tauri é default seguro.
  assert.equal(isOriginAllowed('http://tauri.localhost', { envValue: '' }), true);
  assert.equal(isOriginAllowed('tauri://localhost', { envValue: '' }), true);

  // Origem arbitrária não passa sem configuração explícita.
  assert.equal(isOriginAllowed('https://evil.example', { envValue: '' }), false);
  assert.equal(isOriginAllowed('https://app.example.com', { envValue: 'https://app.example.com' }), true);

  // `*` nunca é aceito como origem.
  assert.equal(isOriginAllowed('https://evil.example', { envValue: '*' }), false);

  // Same-host equivale a same-origin.
  assert.equal(
    isOriginAllowed('http://192.168.0.10:3000', { hostHeader: '192.168.0.10:3000', envValue: '' }),
    true
  );

  // Loopback do backend só em desenvolvimento, e só na porta efetiva.
  assert.equal(
    isOriginAllowed('http://localhost:4100', {
      hostHeader: '127.0.0.1:4100',
      localPort: 4100,
      isProduction: false,
      envValue: '',
    }),
    true
  );
  assert.equal(
    isOriginAllowed('http://localhost:4100', {
      hostHeader: '127.0.0.1:4100',
      localPort: 4100,
      isProduction: true,
      envValue: '',
    }),
    false
  );
  assert.equal(
    isOriginAllowed('http://localhost:9999', {
      hostHeader: '127.0.0.1:4100',
      localPort: 4100,
      isProduction: false,
      envValue: '',
    }),
    false
  );

  // Origem malformada/opaca nunca passa.
  assert.equal(isOriginAllowed('null', { envValue: '' }), false);
});

test('getConfiguredAllowedOrigins: defaults do shell + entradas válidas do env', () => {
  const configured = getConfiguredAllowedOrigins(' https://app.example.com/ , *, lixo ');
  assert.ok(configured.has('http://tauri.localhost'));
  assert.ok(configured.has('tauri://localhost'));
  assert.ok(configured.has('https://app.example.com'));
  assert.equal(configured.has('*'), false);
});

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string> } = {}
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: options.method || 'GET',
        path: options.path || '/ping',
        headers: options.headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, headers: res.headers, body });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('corsAllowlist: preflight e respostas reais só para origens da allowlist', async (t) => {
  const app = express();
  app.use(corsAllowlist({ isProduction: false, allowedOriginsEnv: '' }));
  app.all('/ping', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;

  try {
    await t.test('preflight de origem permitida (shell Tauri) devolve 204 com credenciais', async () => {
      const res = await request(port, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://tauri.localhost',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-calmon-session',
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], 'http://tauri.localhost');
      assert.equal(res.headers['access-control-allow-credentials'], 'true');
      assert.match(String(res.headers['access-control-allow-methods']), /POST/);
      assert.ok(
        String(res.headers['access-control-allow-headers']).includes('X-calmon-Session')
      );
      assert.match(String(res.headers.vary), /Origin/);
      assert.ok(CORS_ALLOWED_HEADERS.includes('X-CSRF-Token'));
    });

    await t.test('preflight de origem negada devolve 403 sem cabeçalhos CORS', async () => {
      const res = await request(port, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(res.status, 403);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
      assert.equal(res.headers['access-control-allow-credentials'], undefined);
      assert.match(String(res.headers.vary), /Origin/);
    });

    await t.test('GET permitido recebe origem exata e credenciais', async () => {
      const res = await request(port, {
        headers: { Origin: 'tauri://localhost' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], 'tauri://localhost');
      assert.equal(res.headers['access-control-allow-credentials'], 'true');
      assert.match(String(res.headers.vary), /Origin/);
    });

    await t.test('GET de origem negada não reflete Origin', async () => {
      const res = await request(port, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
      assert.match(String(res.headers.vary), /Origin/);
    });

    await t.test('sem Origin não emite cabeçalhos CORS, mas mantém Vary: Origin', async () => {
      const res = await request(port);
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
      assert.match(String(res.headers.vary), /Origin/);
    });

    await t.test('origem loopback do backend é aceita em dev na porta do socket', async () => {
      const res = await request(port, {
        headers: { Origin: `http://localhost:${port}`, Host: `127.0.0.1:${port}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], `http://localhost:${port}`);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
