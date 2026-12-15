import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createAuthRouter } from './authRouter.ts';

const ENV_KEY = 'CALMON_DEPLOYMENT_MODE';

function setDeploymentMode(value: string | undefined): void {
  if (value === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = value;
  }
}

test('GET /auth/mode: modo local/servidor, valor inválido e disponibilidade por loopback', async (t) => {
  const app = express();
  app.use(express.json());
  // Simula uma origem não-loopback (o socket real do http.request é loopback).
  // O X-Forwarded-For só é confiado quando o socket é um proxy conhecido.
  app.use((req, _res, next) => {
    const forced = req.headers['x-test-remote-ip'];
    if (typeof forced === 'string' && forced) {
      Object.defineProperty(req, 'socket', {
        configurable: true,
        value: { remoteAddress: forced },
      });
    }
    next();
  });
  app.use('/api/v1', createAuthRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const originalMode = process.env[ENV_KEY];

  try {
    await t.test('sem env: modo local e login local disponível em loopback', async () => {
      setDeploymentMode(undefined);
      const res = await fetch(`${baseUrl}/auth/mode`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { mode: 'local', local_login_available: true });
    });

    await t.test('CALMON_DEPLOYMENT_MODE=server expõe o modo servidor', async () => {
      setDeploymentMode('server');
      const res = await fetch(`${baseUrl}/auth/mode`);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.mode, 'server');
      // Disponibilidade do login local é uma questão de origem, não do modo.
      assert.equal(json.local_login_available, true);
    });

    await t.test('valor inválido cai para local', async () => {
      setDeploymentMode('planeta-x');
      const res = await fetch(`${baseUrl}/auth/mode`);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.mode, 'local');
    });

    await t.test('fora de loopback: local_login_available = false', async () => {
      setDeploymentMode(undefined);
      const res = await fetch(`${baseUrl}/auth/mode`, {
        headers: { 'x-test-remote-ip': '203.0.113.10' },
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.mode, 'local');
      assert.equal(json.local_login_available, false);
    });

    await t.test('X-Forwarded-For forjado não amplia a origem local', async () => {
      const res = await fetch(`${baseUrl}/auth/mode`, {
        headers: {
          'x-test-remote-ip': '203.0.113.10',
          'x-forwarded-for': '127.0.0.1',
        },
      });
      const json = await res.json();
      assert.equal(json.local_login_available, false);
    });

    await t.test('modo local emite token de sessão e /auth/me verifica', async () => {
      const loginRes = await fetch(`${baseUrl}/auth/local`, { method: 'POST' });
      assert.equal(loginRes.status, 200);
      const loginJson = await loginRes.json();
      assert.equal(loginJson.status, 'authenticated');
      assert.equal(loginJson.user_id, 'admin');
      assert.equal(typeof loginJson.session_token, 'string');
      assert.ok(loginJson.session_token.length > 0);

      const meRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { 'x-calmon-session': loginJson.session_token },
      });
      assert.equal(meRes.status, 200);
      assert.equal((await meRes.json()).username, 'admin');

      const fakeMe = await fetch(`${baseUrl}/auth/me`, {
        headers: { 'x-calmon-session': 'token-que-nao-existe' },
      });
      assert.equal(fakeMe.status, 401);
    });

    await t.test('/auth/local continua negado fora de loopback', async () => {
      const res = await fetch(`${baseUrl}/auth/local`, {
        method: 'POST',
        headers: { 'x-test-remote-ip': '203.0.113.10' },
      });
      assert.equal(res.status, 403);
    });
  } finally {
    setDeploymentMode(originalMode);
    server.close();
  }
});
