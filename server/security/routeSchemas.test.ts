import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AssistantCommandSchema,
  AssistantPinSchema,
  AssistantPinVerifySchema,
} from './routeSchemas.ts';
import {
  ASSISTANT_MAX_COMMAND_ROWS,
  ASSISTANT_PIN_LEGACY_MAX,
} from '../../frontend-antigo/shared/assistant/limits.ts';

function rowsOf(count: number): Array<Record<string, string | number>> {
  return Array.from({ length: count }, (_, i) => ({ label: `linha ${i}`, valor: i }));
}

test('PIN de cadastro: aceita 4 e 12 dígitos', () => {
  assert.equal(AssistantPinSchema.safeParse({ pin: '1234' }).success, true);
  assert.equal(AssistantPinSchema.safeParse({ pin: '123456789012' }).success, true);
});

test('PIN de cadastro: rejeita curto, longo e não numérico', () => {
  assert.equal(AssistantPinSchema.safeParse({ pin: '123' }).success, false);
  assert.equal(AssistantPinSchema.safeParse({ pin: '1234567890123' }).success, false);
  assert.equal(AssistantPinSchema.safeParse({ pin: 'abcd' }).success, false);
  assert.equal(AssistantPinSchema.safeParse({ pin: '12ab' }).success, false);
  assert.equal(AssistantPinSchema.safeParse({ pin: '12 34' }).success, false);
});

test('PIN de verificação: aceita PIN legado mais longo', () => {
  const legacy = 'x'.repeat(ASSISTANT_PIN_LEGACY_MAX);
  assert.equal(AssistantPinVerifySchema.safeParse({ pin: legacy }).success, true);
  assert.equal(AssistantPinVerifySchema.safeParse({ pin: '1234' }).success, true);
  assert.equal(AssistantPinVerifySchema.safeParse({ pin: '123' }).success, false);
});

test('comando: aceita até o limite de linhas e rejeita acima', () => {
  assert.equal(
    AssistantCommandSchema.safeParse({ prompt: 'oi', rows: rowsOf(ASSISTANT_MAX_COMMAND_ROWS) })
      .success,
    true
  );
  assert.equal(
    AssistantCommandSchema.safeParse({ prompt: 'oi', rows: rowsOf(ASSISTANT_MAX_COMMAND_ROWS + 1) })
      .success,
    false
  );
});

test('comando: prompt vazio não passa', () => {
  assert.equal(AssistantCommandSchema.safeParse({ prompt: '   ' }).success, false);
});
