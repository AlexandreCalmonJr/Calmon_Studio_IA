import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  clearOAuthToken,
  isOAuthTokenExpired,
  loadOAuthToken,
  OAUTH_TOKENS_NAMESPACE,
  refreshOAuthToken,
  resolveOAuthAccessToken,
  saveOAuthToken,
} from './oauthTokens.ts';
import { createIntegrationsRouter } from '../routes/integrationsRouter.ts';
import { serverState, sessions, users } from '../state/serverState.ts';

const PREVIOUS_MASTER_KEY = process.env.KEYVAULT_MASTER_KEY;

async function withMasterKey<T>(run: () => Promise<T> | T): Promise<T> {
  process.env.KEYVAULT_MASTER_KEY = 'calmon-e2e-master-key-oauth-tokens';
  try {
    return await run();
  } finally {
    if (PREVIOUS_MASTER_KEY === undefined) delete process.env.KEYVAULT_MASTER_KEY;
    else process.env.KEYVAULT_MASTER_KEY = PREVIOUS_MASTER_KEY;
  }
}

async function tempStore() {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-oauth-tokens-'));
  return { store: createLocalSqliteBrainStore({ dataDir: dir }), dir };
}

function fakeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
}

test('persiste access/refresh token cifrados e preserva refresh quando o novo consentimento não envia outro', async () => {
  await withMasterKey(async () => {
    const { store, dir } = await tempStore();
    try {
      saveOAuthToken(store, {
        connectorId: 'gmail',
        provider: 'google',
        accessToken: 'ya29.SECRET_ACCESS_TOKEN',
        refreshToken: '1//SECRET_REFRESH_TOKEN',
        expiresAt: 2_000_000_000_000,
        scopes: 'openid email profile https://www.googleapis.com/auth/gmail.modify',
      });

      const raw = JSON.stringify(store.loadStateNamespace(OAUTH_TOKENS_NAMESPACE));
      assert.ok(!raw.includes('SECRET_ACCESS_TOKEN'), 'access token não pode ficar em texto puro');
      assert.ok(!raw.includes('SECRET_REFRESH_TOKEN'), 'refresh token não pode ficar em texto puro');
      assert.ok(raw.includes('v1:'), 'token deve estar cifrado (AES-GCM v1)');

      const loaded = loadOAuthToken(store, 'gmail');
      assert.equal(loaded?.provider, 'google');
      assert.equal(loaded?.accessToken, 'ya29.SECRET_ACCESS_TOKEN');
      assert.equal(loaded?.refreshToken, '1//SECRET_REFRESH_TOKEN');
      assert.equal(loaded?.expiresAt, 2_000_000_000_000);

      // Reconexão sem novo refresh_token preserva o refresh token anterior.
      saveOAuthToken(store, {
        connectorId: 'gmail',
        provider: 'google',
        accessToken: 'ya29.NOVO_ACCESS_TOKEN',
      });
      const updated = loadOAuthToken(store, 'gmail');
      assert.equal(updated?.accessToken, 'ya29.NOVO_ACCESS_TOKEN');
      assert.equal(updated?.refreshToken, '1//SECRET_REFRESH_TOKEN');

      clearOAuthToken(store, 'gmail');
      assert.equal(loadOAuthToken(store, 'gmail'), null);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('resolveOAuthAccessToken usa o token válido sem chamar a rede e renova o expirado (Google)', async () => {
  await withMasterKey(async () => {
    const { store, dir } = await tempStore();
    try {
      const now = 1_700_000_000_000;
      saveOAuthToken(store, {
        connectorId: 'google_drive',
        provider: 'google',
        accessToken: 'ya29.VALID_ACCESS_TOKEN',
        refreshToken: '1//REFRESH_TOKEN',
        expiresAt: now + 3_600_000,
      });

      let fetchCalled = false;
      const noFetch = fakeFetch(() => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      });
      const valid = await resolveOAuthAccessToken({
        store,
        connectorId: 'google_drive',
        provider: 'google',
        clientId: 'google-client-id',
        clientSecret: 'google-client-secret',
        fetchImpl: noFetch,
        now,
      });
      assert.equal(valid, 'ya29.VALID_ACCESS_TOKEN');
      assert.equal(fetchCalled, false, 'token válido não deve chamar o endpoint de renovação');

      assert.equal(isOAuthTokenExpired({ expiresAt: now - 1_000 }, now), true);
      assert.equal(isOAuthTokenExpired({ expiresAt: now + 3_600_000 }, now), false);

      saveOAuthToken(store, {
        connectorId: 'gmail',
        provider: 'google',
        accessToken: 'ya29.EXPIRED_ACCESS_TOKEN',
        refreshToken: '1//REFRESH_TOKEN_GMAIL',
        expiresAt: now - 10_000,
        scopes: 'openid email profile https://www.googleapis.com/auth/gmail.modify',
      });

      let calledUrl = '';
      let calledBody = '';
      const fetchGoogle = fakeFetch(async (url, init) => {
        calledUrl = url;
        calledBody = String(init?.body || '');
        return new Response(
          JSON.stringify({
            access_token: 'ya29.FRESH_ACCESS_TOKEN',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const fresh = await resolveOAuthAccessToken({
        store,
        connectorId: 'gmail',
        provider: 'google',
        clientId: 'google-client-id',
        clientSecret: 'google-client-secret',
        fetchImpl: fetchGoogle,
        now,
      });
      assert.equal(fresh, 'ya29.FRESH_ACCESS_TOKEN');
      assert.equal(calledUrl, 'https://oauth2.googleapis.com/token');
      assert.match(calledBody, /grant_type=refresh_token/);
      assert.match(calledBody, /refresh_token=1%2F%2FREFRESH_TOKEN_GMAIL/);
      assert.match(calledBody, /client_id=google-client-id/);

      const persisted = loadOAuthToken(store, 'gmail');
      assert.equal(persisted?.accessToken, 'ya29.FRESH_ACCESS_TOKEN');
      assert.equal(persisted?.refreshToken, '1//REFRESH_TOKEN_GMAIL');
      assert.equal(persisted?.expiresAt, now + 3_600_000);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('renovação da Microsoft envia o escopo salvo e rotaciona o refresh token', async () => {
  await withMasterKey(async () => {
    const { store, dir } = await tempStore();
    try {
      const now = 1_700_000_000_000;
      saveOAuthToken(store, {
        connectorId: 'outlook',
        provider: 'microsoft',
        accessToken: 'ms-old-access',
        refreshToken: 'ms-refresh-1',
        expiresAt: now - 1_000,
        scopes: 'offline_access openid email profile User.Read Mail.Read Calendars.Read Files.Read',
      });

      let calledBody = '';
      const fetchMicrosoft = fakeFetch(async (_url, init) => {
        calledBody = String(init?.body || '');
        return new Response(
          JSON.stringify({
            access_token: 'ms-new-access',
            refresh_token: 'ms-refresh-2',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const updated = await refreshOAuthToken({
        store,
        connectorId: 'outlook',
        provider: 'microsoft',
        clientId: 'ms-client-id',
        clientSecret: 'ms-client-secret',
        fetchImpl: fetchMicrosoft,
        now,
      });
      assert.equal(updated?.accessToken, 'ms-new-access');
      assert.match(calledBody, /grant_type=refresh_token/);
      assert.match(calledBody, /scope=offline_access/);
      const persisted = loadOAuthToken(store, 'outlook');
      assert.equal(persisted?.refreshToken, 'ms-refresh-2');
      assert.equal(persisted?.accessToken, 'ms-new-access');
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('callback OAuth do Google persiste refresh token, expiração e recarrega o token após "reinício"', async () => {
  await withMasterKey(async () => {
    const { store, dir } = await tempStore();
    const previousConnectors = serverState.integrationConnectors;
    const previousSecrets = serverState.integrationSecrets;
    serverState.integrationConnectors = previousConnectors.map((connector) => ({
      ...connector,
      allowed_agents: [...connector.allowed_agents],
    }));

    const adminUser = users.get('admin')!;
    const previousMustChange = adminUser.must_change_password;
    adminUser.must_change_password = false;
    const sessionId = `test_oauth_${Date.now()}`;
    sessions.set(sessionId, {
      session_id: sessionId,
      username: 'admin',
      role: 'admin',
      kind: 'human',
      created_at: Date.now(),
    });
    const headers = { 'x-calmon-session': sessionId };
    const previousGoogleId = process.env.GOOGLE_CLIENT_ID;
    const previousGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = 'google-e2e-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'google-e2e-client-secret';
    const restoreGoogleEnv = () => {
      if (previousGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = previousGoogleId;
      if (previousGoogleSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = previousGoogleSecret;
    };

    const app = express();
    app.use(express.json());
    app.use('/api/v1', createIntegrationsRouter({ store }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      serverState.integrationSecrets = new Map();
      const start = await fetch(
        `${base}/api/v1/integrations/oauth/google/start?connector=gmail`,
        { headers, redirect: 'manual' }
      );
      assert.equal(start.status, 302);
      const location = start.headers.get('location') || '';
      assert.match(location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
      assert.match(location, /access_type=offline/);
      assert.match(location, /prompt=consent/);
      assert.match(location, /gmail\.modify/);
      const state = /[?&]state=([^&]+)/.exec(location)?.[1] || '';
      assert.ok(state, 'start deve gerar state');

      const originalFetch = globalThis.fetch;
      globalThis.fetch = fakeFetch(async (url, init) => {
        if (url === 'https://oauth2.googleapis.com/token') {
          const body = String(init?.body || '');
          assert.match(body, /grant_type=authorization_code/);
          return new Response(
            JSON.stringify({
              access_token: 'ya29.CALLBACK_ACCESS',
              refresh_token: '1//CALLBACK_REFRESH',
              expires_in: 3600,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, init);
      });
      try {
        const callback = await fetch(
          `${base}/api/v1/integrations/oauth/google/callback?code=fake-code&state=${state}`,
          { redirect: 'manual' }
        );
        assert.equal(callback.status, 302);
        assert.equal(callback.headers.get('location'), '/?oauth=gmail');
      } finally {
        globalThis.fetch = originalFetch;
      }

      const saved = loadOAuthToken(store, 'gmail');
      assert.equal(saved?.accessToken, 'ya29.CALLBACK_ACCESS');
      assert.equal(saved?.refreshToken, '1//CALLBACK_REFRESH');
      assert.ok((saved?.expiresAt ?? 0) > Date.now(), 'expiração deve ficar no futuro');
      assert.match(saved?.scopes || '', /gmail\.modify/);

      const connector = serverState.integrationConnectors.find((c) => c.id === 'gmail');
      assert.equal(connector?.connected, true);
      assert.ok(connector?.masked_token);

      // Simula reinício do Express: memória vazia, SQLite preservado; a
      // próxima requisição recarrega o token decifrado na memória.
      serverState.integrationSecrets.delete('gmail');
      const list = await fetch(`${base}/api/v1/integrations`, { headers });
      assert.equal(list.status, 200);
      assert.equal(serverState.integrationSecrets.get('gmail'), 'ya29.CALLBACK_ACCESS');
    } finally {
      restoreGoogleEnv();
      adminUser.must_change_password = previousMustChange;
      sessions.delete(sessionId);
      serverState.integrationConnectors = previousConnectors;
      serverState.integrationSecrets = previousSecrets;
      server.close();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
