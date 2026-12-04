import test from 'node:test';
import assert from 'node:assert/strict';
import { recordMetric, summarizeMetrics } from './observability.ts';
import { resetControlPlaneState } from './state.ts';

test('summarizeMetrics conta estouros de orçamento de latência', () => {
  resetControlPlaneState();
  recordMetric({
    capabilityId: 'live.interrupt',
    status: 'executed',
    risk: 'write',
    durationMs: 200,
    actor: 'tester',
    source: 'api',
    budgetMs: 150,
  });
  recordMetric({
    capabilityId: 'studio.navigation.list',
    status: 'executed',
    risk: 'read',
    durationMs: 20,
    actor: 'tester',
    source: 'api',
    budgetMs: 150,
  });
  recordMetric({
    capabilityId: 'studio.agents.list',
    status: 'executed',
    risk: 'read',
    durationMs: 5,
    actor: 'tester',
    source: 'api',
  });

  const summary = summarizeMetrics();
  assert.equal(summary.total, 3);
  assert.equal(summary.budgetExceeded, 1);
  assert.equal(summary.budgetCompliance, 0.5);
  assert.equal(summary.budgetBreaches.length, 1);
  assert.equal(summary.budgetBreaches[0].capabilityId, 'live.interrupt');
  assert.equal(summary.budgetBreaches[0].overByMs, 50);
});
