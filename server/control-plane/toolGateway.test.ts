import test from 'node:test';
import assert from 'node:assert/strict';
import { invokeCapability, decideApproval } from './toolGateway.ts';
import { clearUndoLedger, performUndo } from './undoLedger.ts';
import { controlPlaneState } from './state.ts';
import { nowIso, serverState } from '../state/serverState.ts';
import type { ToolContext } from './types.ts';

const requestId = () => `req_test_${Math.random().toString(36).slice(2, 8)}`;

function adminCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    requestId: requestId(),
    actor: 'tester',
    userId: 'tester',
    role: 'admin',
    source: 'api',
    autonomy: 'autonomous',
    scopes: ['*'],
    ...overrides,
  };
}

test('capacidade de leitura executa e devolve o catálogo de módulos', async () => {
  const result = await invokeCapability({
    capabilityId: 'studio.navigation.list',
    input: {},
    ctx: adminCtx(),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'executed');
  const output = result.output as { modules: unknown[] };
  assert.ok(Array.isArray(output.modules));
  assert.ok(output.modules.length > 0);
});

test('escrita reversível executa e undo restaura o estado anterior', async () => {
  clearUndoLedger();
  controlPlaneState.navigation = { active_module: null, history: [], updated_at: nowIso() };

  const result = await invokeCapability({
    capabilityId: 'studio.navigation.open',
    input: { module_id: 'design' },
    ctx: adminCtx(),
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'executed');
  assert.ok(result.undoId, 'escrita reversível precisa registrar undo');
  assert.equal(controlPlaneState.navigation.active_module, 'design');

  const undo = await performUndo(result.undoId!);
  assert.equal(undo.ok, true);
  assert.equal(controlPlaneState.navigation.active_module, null);
});

test('entrada inválida é rejeitada pelo schema antes do handler', async () => {
  const result = await invokeCapability({
    capabilityId: 'studio.navigation.open',
    input: { module_id: '' },
    ctx: adminCtx(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.match(result.error || '', /Entrada inválida/);
});

test('ator somente leitura não pode escrever', async () => {
  const result = await invokeCapability({
    capabilityId: 'studio.media.pause',
    input: {},
    ctx: adminCtx({ role: 'auditor', autonomy: 'read_only', scopes: ['studio:read'] }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'denied');
});

test('capacidade destrutiva exige aprovação e só executa após aprovar', async () => {
  const saved = await invokeCapability({
    capabilityId: 'studio.knowledge.save_memory',
    input: { title: 'Teste de aprovação', content: 'Conteúdo efêmero de teste', tags: ['test'] },
    ctx: adminCtx(),
  });
  assert.equal(saved.status, 'executed');
  const memoryId = (saved.output as { memory_id: string }).memory_id;

  const pending = await invokeCapability({
    capabilityId: 'studio.knowledge.forget',
    input: { memory_id: memoryId },
    ctx: adminCtx(),
  });
  assert.equal(pending.status, 'pending_approval');
  assert.ok(pending.approval?.id);
  assert.ok(controlPlaneState.knowledge.some((item) => item.id === memoryId));

  const decision = await decideApproval({
    approvalId: pending.approval!.id,
    action: 'approve',
    actor: 'tester',
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.result?.status, 'executed');
  assert.ok(!controlPlaneState.knowledge.some((item) => item.id === memoryId));
});

test('aprovação recusada não executa a ação destrutiva', async () => {
  const saved = await invokeCapability({
    capabilityId: 'studio.knowledge.save_memory',
    input: { title: 'Teste recusa', content: 'Conteúdo', tags: [] },
    ctx: adminCtx(),
  });
  const memoryId = (saved.output as { memory_id: string }).memory_id;

  const pending = await invokeCapability({
    capabilityId: 'studio.knowledge.forget',
    input: { memory_id: memoryId },
    ctx: adminCtx(),
  });
  const decision = await decideApproval({
    approvalId: pending.approval!.id,
    action: 'reject',
    actor: 'tester',
    reason: 'teste',
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.result, undefined);
  assert.ok(controlPlaneState.knowledge.some((item) => item.id === memoryId));

  // limpeza
  const cleanup = await invokeCapability({
    capabilityId: 'studio.knowledge.forget',
    input: { memory_id: memoryId },
    ctx: adminCtx({ approvalId: 'manual-cleanup' }),
  });
  assert.equal(cleanup.status, 'executed');
});

test('kill switch ativo nega leitura, mas ativá-lo é sempre permitido', async () => {
  const previous = serverState.killSwitchActive;
  serverState.killSwitchActive = true;
  try {
    const read = await invokeCapability({
      capabilityId: 'studio.navigation.list',
      input: {},
      ctx: adminCtx(),
    });
    assert.equal(read.status, 'denied');

    // Ativar (já ativo) continua permitido mesmo para ator sem escopo.
    const activation = await invokeCapability({
      capabilityId: 'studio.system.kill_switch',
      input: { active: true, reason: 'teste' },
      ctx: adminCtx({ role: 'auditor', autonomy: 'read_only', scopes: [] }),
    });
    assert.equal(activation.status, 'executed');
  } finally {
    serverState.killSwitchActive = previous;
  }
});
