import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCoreReadScenarios,
  percentile,
  runReadBenchmark,
  type SqliteReadTarget,
} from './sqliteReadBenchmark.ts';

test('percentile usa posto mais próximo', () => {
  const sorted = [1, 2, 3, 4, 5];
  assert.equal(percentile(sorted, 0), 1);
  assert.equal(percentile(sorted, 0.5), 3);
  assert.equal(percentile(sorted, 0.95), 5);
  assert.equal(percentile([], 0.95), 0);
});

test('runReadBenchmark mede cenários e respeita iterações', () => {
  let calls = 0;
  const result = runReadBenchmark(
    [
      {
        name: 'noop',
        run: () => {
          calls += 1;
        },
      },
    ],
    10,
  );

  assert.equal(result.iterations, 10);
  assert.equal(result.scenarios.length, 1);
  assert.equal(result.scenarios[0].samples, 10);
  assert.ok(result.scenarios[0].p95Ms >= result.scenarios[0].p50Ms);
  assert.ok(result.overallP95Ms >= 0);
  // 1 execução de aquecimento + 10 medições.
  assert.equal(calls, 11);
});

test('createCoreReadScenarios cobre as leituras principais', () => {
  const calls: string[] = [];
  const store: SqliteReadTarget = {
    listWorkspaces: () => calls.push('workspaces'),
    listChatSessionsRelational: () => calls.push('chat_sessions'),
    listAuditLogs: () => calls.push('audit_logs'),
    listTaskRecords: () => calls.push('tasks'),
  };

  const scenarios = createCoreReadScenarios(store);
  assert.deepEqual(
    scenarios.map((scenario) => scenario.name),
    ['workspaces', 'chat_sessions', 'audit_logs', 'tasks'],
  );

  scenarios.forEach((scenario) => scenario.run());
  assert.deepEqual(calls, ['workspaces', 'chat_sessions', 'audit_logs', 'tasks']);
});
