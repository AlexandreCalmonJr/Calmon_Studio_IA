import test from 'node:test';
import assert from 'node:assert/strict';
import { describeUserAgent, formatUptime } from './platform';

test('describeUserAgent identifica navegador e sistema sem inventar dados', () => {
  assert.equal(
    describeUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
    ),
    'Microsoft Edge · Windows',
  );
  assert.equal(
    describeUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    ),
    'Safari · macOS',
  );
  assert.equal(
    describeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0'),
    'Firefox · Linux',
  );
  assert.equal(describeUserAgent(''), 'Navegador · Sistema desconhecido');
});

test('formatUptime formata segundos válidos e protege valores ausentes', () => {
  assert.equal(formatUptime(45), '45s');
  assert.equal(formatUptime(90), '1min');
  assert.equal(formatUptime(3700), '1h 1min');
  assert.equal(formatUptime(90000), '1d 1h');
  assert.equal(formatUptime(undefined), '—');
  assert.equal(formatUptime(-3), '—');
});
