import test from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';
import {
  ContainmentError,
  assertContainment,
  containmentForAgent,
  evaluateContainment,
  respondIfContained,
  type ContainmentKind,
} from './killSwitchGuard.ts';

const EXECUTION_KINDS: ContainmentKind[] = [
  'chat_inference',
  'agent_inference',
  'roundtable',
  'handoff',
  'sandbox',
  'mcp',
];

function fakeResponse(): { res: Response; statuses: number[]; bodies: unknown[] } {
  const statuses: number[] = [];
  const bodies: unknown[] = [];
  const res = {
    status(code: number) {
      statuses.push(code);
      return this;
    },
    json(body: unknown) {
      bodies.push(body);
      return this;
    },
  } as unknown as Response;
  return { res, statuses, bodies };
}

test('kill switch ativo contém inferência, roundtable, handoff, sandbox e MCP', () => {
  for (const kind of EXECUTION_KINDS) {
    const decision = evaluateContainment({ kind, killSwitchActive: true });
    assert.equal(decision.allowed, false, kind);
    if (decision.allowed) continue;
    assert.equal(decision.status, 423);
    assert.equal(decision.code, 'kill_switch_active');
    assert.match(String(decision.detail), /Kill Switch Global ativo/);
  }
});

test('nada é contido quando o kill switch está inativo e o agente está ativo', () => {
  for (const kind of EXECUTION_KINDS) {
    assert.deepEqual(
      evaluateContainment({
        kind,
        killSwitchActive: false,
        agentRole: 'architect',
        agentStatus: 'active',
        quarantinedAgents: [],
      }),
      { allowed: true },
      kind
    );
  }
});

test('agente pausado é contido (423) e agente em quarentena também (403)', () => {
  const paused = evaluateContainment({
    kind: 'agent_inference',
    killSwitchActive: false,
    agentRole: 'architect',
    agentStatus: 'paused',
  });
  assert.equal(paused.allowed, false);
  if (!paused.allowed) {
    assert.equal(paused.status, 423);
    assert.equal(paused.code, 'agent_paused');
    assert.match(String(paused.detail), /architect/);
  }

  const quarantined = evaluateContainment({
    kind: 'agent_inference',
    killSwitchActive: false,
    agentRole: 'architect',
    agentStatus: 'active',
    quarantinedAgents: ['architect'],
  });
  assert.equal(quarantined.allowed, false);
  if (!quarantined.allowed) {
    assert.equal(quarantined.status, 403);
    assert.equal(quarantined.code, 'agent_quarantined');
  }

  // O kill switch tem precedência sobre o estado do agente.
  const both = evaluateContainment({
    kind: 'chat_inference',
    killSwitchActive: true,
    agentRole: 'architect',
    agentStatus: 'paused',
    quarantinedAgents: ['architect'],
  });
  assert.equal(both.allowed, false);
  if (!both.allowed) assert.equal(both.code, 'kill_switch_active');
});

test('assertContainment lança ContainmentError tipado quando contido e não lança quando permitido', () => {
  assert.throws(
    () => assertContainment({ kind: 'sandbox', killSwitchActive: true }),
    (err: unknown) =>
      err instanceof ContainmentError &&
      err.status === 423 &&
      err.code === 'kill_switch_active' &&
      /Sandbox/.test(err.message)
  );
  assert.doesNotThrow(() =>
    assertContainment({ kind: 'sandbox', killSwitchActive: false, quarantinedAgents: [] })
  );
});

test('respondIfContained escreve { detail, code } só quando contido', () => {
  const blocked = fakeResponse();
  const blockedResult = respondIfContained(blocked.res, {
    kind: 'mcp',
    killSwitchActive: true,
  });
  assert.equal(blockedResult, true);
  assert.deepEqual(blocked.statuses, [423]);
  assert.equal(blocked.bodies.length, 1);
  const blockedBody = blocked.bodies[0] as { detail: string; code: string };
  assert.equal(blockedBody.code, 'kill_switch_active');
  assert.match(blockedBody.detail, /chamada MCP/);

  const allowed = fakeResponse();
  const allowedResult = respondIfContained(allowed.res, {
    kind: 'mcp',
    killSwitchActive: false,
    quarantinedAgents: [],
  });
  assert.equal(allowedResult, false);
  assert.deepEqual(allowed.statuses, []);
  assert.deepEqual(allowed.bodies, []);
});

test('containmentForAgent lê o status do núcleo persistido sem semear registros', () => {
  const reads: string[] = [];
  const store = {
    listAgentCores(ownerUserId: string) {
      reads.push(ownerUserId);
      return [{ agent_role: 'architect', status: 'paused' }];
    },
  };
  const input = containmentForAgent(store, 'admin', 'architect', 'handoff');
  assert.deepEqual(input, { kind: 'handoff', agentRole: 'architect', agentStatus: 'paused' });
  assert.deepEqual(reads, ['admin']);
  assert.equal(evaluateContainment(input).allowed, false);
});
