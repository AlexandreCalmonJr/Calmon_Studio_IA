import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { buildSecurityHeaders, securityHeaders } from './securityHeaders.ts';

function fakeResponse() {
  const store = new Map<string, string>();
  const res = {
    getHeader: (name: string) => store.get(name),
    setHeader: (name: string, value: string) => {
      store.set(name, String(value));
    },
  } as unknown as Response;
  return { res, store };
}

test('buildSecurityHeaders cobre sniffing, referrer, framing e permissões', () => {
  const headers = buildSecurityHeaders({ isProduction: false });
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
  assert.match(headers['Permissions-Policy'], /microphone=\(self\)/);
  assert.equal(headers['Strict-Transport-Security'], undefined);
});

test('HSTS só aparece em produção sobre HTTPS', () => {
  assert.equal(
    buildSecurityHeaders({ isProduction: true }, { secure: false } as Request)[
      'Strict-Transport-Security'
    ],
    undefined
  );
  assert.match(
    buildSecurityHeaders({ isProduction: true }, { secure: true } as Request)[
      'Strict-Transport-Security'
    ],
    /max-age=31536000/
  );
});

test('middleware aplica headers e respeita valores já definidos', () => {
  const { res, store } = fakeResponse();
  store.set('X-Frame-Options', 'DENY');

  let called = false;
  securityHeaders({ isProduction: false })({} as Request, res, () => {
    called = true;
  });

  assert.equal(called, true);
  assert.equal(store.get('X-Content-Type-Options'), 'nosniff');
  // Não sobrescreve decisão anterior da aplicação.
  assert.equal(store.get('X-Frame-Options'), 'DENY');
});
