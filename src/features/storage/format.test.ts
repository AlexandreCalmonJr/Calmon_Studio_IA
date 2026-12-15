import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, formatGb } from './format';

test('formatBytes converte bytes reais e nunca inventa valor ausente', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1,5 KB');
  assert.equal(formatBytes(1024 * 1024), '1 MB');
  assert.equal(formatBytes(1024 ** 3), '1 GB');
  assert.equal(formatBytes(undefined), '—');
  assert.equal(formatBytes(null), '—');
  assert.equal(formatBytes(Number.NaN), '—');
  assert.equal(formatBytes(-1), '—');
});

test('formatGb formata apenas números válidos do backend', () => {
  assert.equal(formatGb(0), '0 GB');
  assert.equal(formatGb(512.34), '512,3 GB');
  assert.equal(formatGb(undefined), '—');
  assert.equal(formatGb(-2), '—');
});
