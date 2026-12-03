import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { parseBody } from './validateRequest.ts';
import {
  ApprovalDecideSchema,
  AssistantCommandSchema,
  ChatStreamSchema,
} from './routeSchemas.ts';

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

test('parseBody accepts valid ChatStreamSchema payloads', () => {
  const req = {
    body: {
      prompt: '  Olá Calmon  ',
      session_id: 'sess_123',
      enable_web_search: true,
    },
  } as Request;
  const { res, state } = createMockRes();
  const parsed = parseBody(ChatStreamSchema, req, res);
  assert.ok(parsed);
  assert.equal(parsed.prompt, 'Olá Calmon');
  assert.equal(parsed.enable_web_search, true);
  assert.equal(state.statusCode, 200);
});

test('parseBody returns 422 validation_error on unknown fields (.strict) and invalid types', () => {
  const req = {
    body: {
      prompt: '',
      unknown_field: 'surprise',
    },
  } as Request;
  const { res, state } = createMockRes();
  const parsed = parseBody(ChatStreamSchema, req, res);
  assert.equal(parsed, null);
  assert.equal(state.statusCode, 422);
  const body = state.body as { error: { code: string; fields: Record<string, string> } };
  assert.equal(body.error.code, 'validation_error');
  assert.ok(body.error.fields.prompt);
  assert.ok(body.error.fields._root);
});

test('parseBody enforces ApprovalDecideSchema and AssistantCommandSchema boundaries', () => {
  const badApproval = createMockRes();
  assert.equal(
    parseBody(ApprovalDecideSchema, { body: { action: 'maybe' } } as Request, badApproval.res),
    null,
  );
  assert.equal(badApproval.state.statusCode, 422);

  const badAssistant = createMockRes();
  assert.equal(
    parseBody(AssistantCommandSchema, { body: { prompt: '   ' } } as Request, badAssistant.res),
    null,
  );
  assert.equal(badAssistant.state.statusCode, 422);
});

