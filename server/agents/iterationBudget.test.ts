import test from 'node:test';
import assert from 'node:assert/strict';
import { IterationBudget } from './iterationBudget.ts';

test('teto de tokens estimados bloqueia novas delegações quando esgota', () => {
  const budget = new IterationBudget({ maxSteps: 10, maxDelegationDepth: 3, maxTokens: 100 });
  assert.equal(budget.consumeTokens(60), true);
  assert.equal(budget.tokensExhausted, false);
  assert.equal(budget.consumeTokens(60), false);
  assert.equal(budget.tokensExhausted, true);
  assert.equal(budget.enterDelegation(), false);
  assert.equal(budget.snapshot().tokenExhausted, true);
  assert.ok(budget.snapshot().tokenUsagePercent <= 100);
});

test('sem maxTokens o teto de tokens fica desativado', () => {
  const budget = new IterationBudget({ maxSteps: 4, maxDelegationDepth: 1 });
  assert.equal(budget.consumeTokens(1_000_000), true);
  assert.equal(budget.tokensExhausted, false);
  assert.equal(budget.enterDelegation(), true);
});
