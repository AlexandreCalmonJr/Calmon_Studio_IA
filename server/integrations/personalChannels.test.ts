import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearPersonalChannel,
  describePersonalChannels,
  getChannelCredentialOverrides,
  getChannelRuntime,
  PERSONAL_CHANNELS_NAMESPACE,
  resolveGoogleAccessToken,
  savePersonalChannel,
  testPersonalChannel,
} from './personalChannels.ts';
import {
  getOutboundChannelsReadiness,
  sendChannelOutboundReply,
} from '../infra/channelsAndScheduler.ts';

async function tempStore() {
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-channels-'));
  return createLocalSqliteBrainStore({ dataDir: dir });
}

async function withFetch<T>(fake: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('salva credenciais criptografadas, mascara na API e remove pelo canal', async () => {
  const store = await tempStore();
  const secret = '123456789:TOKEN_SECRETO_E2E';

  const saved = savePersonalChannel(store, 'telegram', { botToken: secret, chatId: '987654' });
  const telegram = saved.channels.find((item) => item.id === 'telegram');
  assert.equal(telegram?.configured, true);
  assert.equal(telegram?.stored, true);
  assert.equal(telegram?.fields.find((f) => f.key === 'botToken')?.source, 'interface');
  assert.match(telegram?.fields.find((f) => f.key === 'botToken')?.masked ?? '', /^1234/);
  assert.ok(!JSON.stringify(saved).includes(secret), 'segredo não deve vazar no status');

  const raw = store.loadStateNamespace<Record<string, unknown>>(PERSONAL_CHANNELS_NAMESPACE);
  const serialized = JSON.stringify(raw);
  assert.ok(!serialized.includes(secret), 'segredo não deve estar em texto puro no SQLite');
  assert.ok(serialized.includes('v1:'), 'valor deve estar criptografado (AES-GCM v1)');

  const runtime = getChannelRuntime(store);
  assert.equal(runtime.telegram.botToken, secret);
  assert.equal(runtime.telegram.chatId, '987654');

  const cleared = clearPersonalChannel(store, 'telegram');
  assert.equal(cleared.channels.find((item) => item.id === 'telegram')?.configured, false);
  assert.equal(cleared.channels.find((item) => item.id === 'telegram')?.stored, false);
  assert.equal(getChannelRuntime(store).telegram.botToken, '');
});

test('usa variáveis de ambiente como fallback quando nada está salvo', async () => {
  const store = await tempStore();
  const previousTelegram = process.env.TELEGRAM_BOT_TOKEN;
  const previousGoogle = process.env.GOOGLE_ACCESS_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = 'env-telegram-token';
  process.env.GOOGLE_ACCESS_TOKEN = 'env-google-token';
  try {
    const status = describePersonalChannels(store);
    const telegram = status.channels.find((item) => item.id === 'telegram');
    const google = status.channels.find((item) => item.id === 'google');
    assert.equal(telegram?.configured, true);
    assert.equal(telegram?.stored, false);
    assert.equal(telegram?.envConfigured, true);
    assert.equal(telegram?.fields.find((f) => f.key === 'botToken')?.source, 'env');
    assert.equal(google?.configured, true);
    assert.equal(google?.fields.find((f) => f.key === 'accessToken')?.source, 'env');
  } finally {
    if (previousTelegram === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = previousTelegram;
    if (previousGoogle === undefined) delete process.env.GOOGLE_ACCESS_TOKEN;
    else process.env.GOOGLE_ACCESS_TOKEN = previousGoogle;
  }
});

test('despachante usa credenciais da interface mesmo com ambiente vazio', async () => {
  const store = await tempStore();
  savePersonalChannel(store, 'telegram', { botToken: 'brain-token:abc' });
  savePersonalChannel(store, 'whatsapp', { accessToken: 'wa-token', phoneNumberId: '555000' });

  const overrides = getChannelCredentialOverrides(store);
  const readiness = getOutboundChannelsReadiness({}, overrides);
  assert.equal(readiness.telegram.configured, true);
  assert.equal(readiness.whatsapp.configured, true);

  const calls: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const telegram = await sendChannelOutboundReply({
    provider: 'telegram',
    externalChatId: 'chat_1',
    text: 'Oi',
    env: {},
    credentials: overrides,
    fetchImpl: fakeFetch,
  });
  assert.equal(telegram.status, 'sent');
  assert.match(calls[0], /^https:\/\/api\.telegram\.org\/botbrain-token%3Aabc\/sendMessage$/);

  const whatsapp = await sendChannelOutboundReply({
    provider: 'whatsapp',
    externalChatId: '5511999999999',
    text: 'Oi',
    env: {},
    credentials: overrides,
    fetchImpl: fakeFetch,
  });
  assert.equal(whatsapp.status, 'sent');
  assert.match(calls[1], /^https:\/\/graph\.facebook\.com\/v20\.0\/555000\/messages$/);
});

test('testPersonalChannel faz a chamada real e traduz sucesso e erro', async () => {
  const store = await tempStore();
  savePersonalChannel(store, 'telegram', { botToken: '123456789:TOKEN' });
  savePersonalChannel(store, 'google', { accessToken: 'ya29.token' });
  savePersonalChannel(store, 'whatsapp', { accessToken: 'wa-token', phoneNumberId: '555000' });

  const okFetch = (async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes('api.telegram.org')) {
      return new Response(JSON.stringify({ ok: true, result: { username: 'calmon_bot' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.includes('tokeninfo')) {
      return new Response(JSON.stringify({ email: 'dono@example.com', scope: 'gmail.send gmail.readonly' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ display_phone_number: '+55 11 99999-0000', verified_name: 'Calmon' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const results = await withFetch(okFetch, async () => ({
    telegram: await testPersonalChannel(store, 'telegram'),
    google: await testPersonalChannel(store, 'google'),
    whatsapp: await testPersonalChannel(store, 'whatsapp'),
  }));
  assert.equal(results.telegram.ok, true);
  assert.match(results.telegram.message, /@calmon_bot/);
  assert.equal(results.google.ok, true);
  assert.match(results.google.message, /dono@example\.com/);
  assert.equal(results.whatsapp.ok, true);
  assert.match(results.whatsapp.message, /\+55 11 99999-0000/);

  const failFetch = (async () =>
    new Response(
      JSON.stringify({ ok: false, description: 'Unauthorized', error: { message: 'Malformed access token' } }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const failures = await withFetch(failFetch, async () => ({
    telegram: await testPersonalChannel(store, 'telegram'),
    google: await testPersonalChannel(store, 'google'),
    whatsapp: await testPersonalChannel(store, 'whatsapp'),
  }));
  for (const [name, result] of Object.entries(failures)) {
    assert.equal(result.ok, false, name);
    assert.match(result.message, /HTTP 401/, name);
    assert.ok(!result.message.includes('123456789:TOKEN'), 'token não pode aparecer na mensagem');
    assert.ok(!result.message.includes('ya29.token'), 'token não pode aparecer na mensagem');
  }
});

test('resolveGoogleAccessToken renova o access token pelo refresh token e persiste', async () => {
  const store = await tempStore();
  savePersonalChannel(store, 'google', {
    refreshToken: 'refresh-token-e2e',
    clientId: 'client-id-e2e',
    clientSecret: 'client-secret-e2e',
  });

  let calledUrl = '';
  let calledBody = '';
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(url);
    calledBody = String(init?.body || '');
    return new Response(JSON.stringify({ access_token: 'fresh-access-token' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const token = await withFetch(fakeFetch, () => resolveGoogleAccessToken(store));
  assert.equal(token, 'fresh-access-token');
  assert.equal(calledUrl, 'https://oauth2.googleapis.com/token');
  assert.match(calledBody, /grant_type=refresh_token/);
  assert.match(calledBody, /refresh_token=refresh-token-e2e/);
  assert.equal(getChannelRuntime(store).google.accessToken, 'fresh-access-token');
});
