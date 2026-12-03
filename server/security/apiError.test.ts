import assert from 'node:assert/strict';
import test from 'node:test';
import type { Response } from 'express';
import { fail, type ApiError } from './apiError.ts';

function createMockRes() {
  const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      state.body = payload;
      return this;
    },
  } as unknown as Response;
  return { res, state };
}

test('fail() emits canonical ApiError envelope with optional details', () => {
  const { res, state } = createMockRes();
  fail(res, 500, 'internal_error', 'Falha interna.');
  assert.equal(state.statusCode, 500);
  const body = state.body as ApiError;
  assert.deepEqual(body, {
    error: {
      code: 'internal_error',
      message: 'Falha interna.',
    },
  });

  const withDetails = createMockRes();
  fail(withDetails.res, 403, 'vault_locked', 'Cofre bloqueado.', { resource: '.env' });
  assert.equal(withDetails.state.statusCode, 403);
  assert.deepEqual(withDetails.state.body, {
    error: {
      code: 'vault_locked',
      message: 'Cofre bloqueado.',
      details: { resource: '.env' },
    },
  });
});

