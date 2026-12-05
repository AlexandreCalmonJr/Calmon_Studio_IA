import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  attachMetricsStore,
  countPersistedMetrics,
  detachMetricsStore,
  isMetricsPersistenceEnabled,
  loadPersistedMetrics,
} from './metricsStore.ts';
import { recordMetric } from './observability.ts';
import { controlPlaneState, resetControlPlaneState } from './state.ts';

function tempStore(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-cp-metrics-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  t.after(() => {
    detachMetricsStore();
    try {
      store.close();
    } catch {
      // store já encerrado
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows pode manter handles do SQLite por alguns ms.
    }
  });
  return store;
}

test('métricas sobrevivem ao detach/attach do store', (t) => {
  const store = tempStore(t);
  attachMetricsStore(store);
  resetControlPlaneState();
  assert.equal(isMetricsPersistenceEnabled(), true);

  recordMetric({
    capabilityId: 'studio.media.play',
    status: 'executed',
    risk: 'write',
    durationMs: 120,
    actor: 'u1',
    source: 'chat',
    sessionId: 's1',
    budgetMs: 100,
  });
  recordMetric({
    capabilityId: 'studio.navigation.list',
    status: 'executed',
    risk: 'read',
    durationMs: 8,
    actor: 'u1',
    source: 'chat',
    sessionId: 's1',
  });

  assert.equal(countPersistedMetrics(), 2);
  const filtered = loadPersistedMetrics({ capabilityId: 'studio.media.play' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].budgetExceeded, true);
  assert.equal(filtered[0].budgetMs, 100);

  detachMetricsStore();
  resetControlPlaneState();
  assert.equal(controlPlaneState.metrics.length, 0);

  attachMetricsStore(store);
  assert.equal(controlPlaneState.metrics.length, 2);
  assert.ok(controlPlaneState.metrics.some((row) => row.capabilityId === 'studio.media.play'));
  assert.ok(controlPlaneState.metrics.some((row) => row.capabilityId === 'studio.navigation.list'));
});

test('sem store anexado a persistência fica desligada e não lança', (t) => {
  const store = tempStore(t);
  detachMetricsStore();
  resetControlPlaneState();
  assert.equal(isMetricsPersistenceEnabled(), false);
  const metric = recordMetric({
    capabilityId: 'metrics.read',
    status: 'executed',
    risk: 'read',
    durationMs: 1,
    actor: 'u1',
    source: 'api',
  });
  assert.equal(metric.capabilityId, 'metrics.read');
  assert.equal(controlPlaneState.metrics.length, 1);
  assert.equal(countPersistedMetrics(), 0);
  assert.deepEqual(loadPersistedMetrics(), []);
  attachMetricsStore(store);
});
