import assert from 'node:assert/strict';
import test from 'node:test';

test('CSRF: origem igual ao Host passa com token válido', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const token = 'csrf-token-valido';
  const req = {
    method: 'POST',
    headers: {
      host: 'calmon.example.com',
      origin: 'https://calmon.example.com',
      cookie: `calmon_session=sessao-teste; calmon_csrf=${token}`,
      'x-csrf-token': token,
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), true);
});

test('CSRF: origem pública com x-forwarded-host passa com token válido', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const token = 'csrf-token-valido';
  const req = {
    method: 'POST',
    headers: {
      host: '10.90.24.81:3000',
      'x-forwarded-host': 'preview.example.com',
      origin: 'https://preview.example.com',
      cookie: `calmon_session=sessao-teste; calmon_csrf=${token}`,
      'x-csrf-token': token,
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), true);
});

test('CSRF: token errado devolve falha', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const req = {
    method: 'POST',
    headers: {
      host: 'calmon.example.com',
      origin: 'https://calmon.example.com',
      cookie: 'calmon_session=sessao-teste; calmon_csrf=token-correto',
      'x-csrf-token': 'token-errado',
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), false);
});

test('CSRF: sessão por header cross-origin (shell Tauri) dispensa double-submit', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const req = {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://tauri.localhost',
      'x-calmon-session': 'sessao-explicita-cross-origin',
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), true);
});

test('CSRF: cookie-only cross-origin sem X-CSRF-Token continua bloqueado', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const req = {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://tauri.localhost',
      cookie: 'calmon_session=sessao-teste; calmon_csrf=token-correto',
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), false);
});

test('CSRF: cookie-only com double-submit válido e origem Tauri permitida passa', async () => {
  const auth = await import('../state/authSessionManager.ts');
  const token = 'token-correto';
  const req = {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://tauri.localhost',
      cookie: `calmon_session=sessao-teste; calmon_csrf=${token}`,
      'x-csrf-token': token,
    },
  } as any;

  assert.equal(auth.passesCsrfOriginGuard(req), true);
});