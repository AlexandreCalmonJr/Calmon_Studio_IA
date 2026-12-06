import assert from 'node:assert/strict';
import test from 'node:test';
import { isMasterAgentRole, pickFallbackAgent } from './agentFallback.ts';

test('pickFallbackAgent escolhe o Maestro mesmo quando ele não é o primeiro', () => {
  const agents = [
    { role: 'local_infra', name: 'Orion' },
    { role: 'calmon_master', name: 'Maestro' },
    { role: 'coding', name: 'Dev' },
  ];
  assert.equal(pickFallbackAgent(agents)?.role, 'calmon_master');
});

test('pickFallbackAgent reconhece o role persistido jarvis_master', () => {
  const agents = [
    { role: 'local_infra', name: 'Orion' },
    { role: 'jarvis_master', name: 'Maestro' },
    { role: 'dev_fullstack', name: 'Dante' },
  ];
  assert.equal(pickFallbackAgent(agents)?.role, 'jarvis_master');
});

test('pickFallbackAgent usa o primeiro agente se o Maestro não existir', () => {
  const agents = [
    { role: 'local_infra', name: 'Orion' },
    { role: 'coding', name: 'Dev' },
  ];
  assert.equal(pickFallbackAgent(agents)?.role, 'local_infra');
});

test('pickFallbackAgent lida com lista vazia', () => {
  assert.equal(pickFallbackAgent([]), undefined);
});

test('isMasterAgentRole cobre os aliases conhecidos', () => {
  assert.equal(isMasterAgentRole('calmon_master'), true);
  assert.equal(isMasterAgentRole('jarvis_master'), true);
  assert.equal(isMasterAgentRole('local_infra'), false);
  assert.equal(isMasterAgentRole(undefined), false);
});
