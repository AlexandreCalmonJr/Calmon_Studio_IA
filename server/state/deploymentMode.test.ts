import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DEPLOYMENT_MODE,
  getDeploymentMode,
  isServerDeploymentMode,
  resolveDeploymentMode,
} from './deploymentMode.ts';

test('modo local é o padrão quando CALMON_DEPLOYMENT_MODE não está definido', () => {
  assert.equal(DEFAULT_DEPLOYMENT_MODE, 'local');
  assert.equal(resolveDeploymentMode(undefined), 'local');
  assert.equal(resolveDeploymentMode(null), 'local');
  assert.equal(resolveDeploymentMode(''), 'local');
  assert.equal(resolveDeploymentMode('   '), 'local');
  assert.equal(getDeploymentMode({}), 'local');
  assert.equal(getDeploymentMode({ CALMON_DEPLOYMENT_MODE: '' }), 'local');
});

test('aceita local e server, normalizando caixa e espaços', () => {
  assert.equal(resolveDeploymentMode('local'), 'local');
  assert.equal(resolveDeploymentMode('LOCAL'), 'local');
  assert.equal(resolveDeploymentMode('server'), 'server');
  assert.equal(resolveDeploymentMode(' Server '), 'server');
  assert.equal(getDeploymentMode({ CALMON_DEPLOYMENT_MODE: 'server' }), 'server');
  assert.equal(isServerDeploymentMode({ CALMON_DEPLOYMENT_MODE: 'server' }), true);
  assert.equal(isServerDeploymentMode({ CALMON_DEPLOYMENT_MODE: 'local' }), false);
});

test('valor inválido cai para local com um único aviso', () => {
  const originalWarn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    assert.equal(resolveDeploymentMode('cluster-marciano'), 'local');
    assert.equal(resolveDeploymentMode('cluster-marciano'), 'local');
    assert.equal(resolveDeploymentMode('CLUSTER-MARCIANO'), 'local');
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /CALMON_DEPLOYMENT_MODE/);
  assert.match(String(warnings[0][0]), /cluster-marciano/);
});
