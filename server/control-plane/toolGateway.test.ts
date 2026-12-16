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

  // limpeza: aprovação humana real (id forjado não autoriza mais nada)
  const cleanupPending = await invokeCapability({
    capabilityId: 'studio.knowledge.forget',
    input: { memory_id: memoryId },
    ctx: adminCtx(),
  });
  assert.equal(cleanupPending.status, 'pending_approval');
  const cleanupDecision = await decideApproval({
    approvalId: cleanupPending.approval!.id,
    action: 'approve',
    actor: 'tester',
  });
  assert.equal(cleanupDecision.result?.status, 'executed');
});

test('approvalId falso, pendente, expirado ou reutilizado é recusado sem executar', async () => {
  const createdApprovals: string[] = [];
  const createdMemories: string[] = [];
  try {
    const saved = await invokeCapability({
      capabilityId: 'studio.knowledge.save_memory',
      input: { title: 'Aprovação real', content: 'conteúdo', tags: ['test'] },
      ctx: adminCtx(),
    });
    const memoryId = (saved.output as { memory_id: string }).memory_id;
    createdMemories.push(memoryId);

    // 1. Id forjado.
    const forged = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: memoryId },
      ctx: adminCtx({ approvalId: 'apr_forged_inexistente' }),
    });
    assert.equal(forged.status, 'denied');
    assert.equal(forged.code, 'approval_not_found');
    assert.ok(controlPlaneState.knowledge.some((item) => item.id === memoryId));

    // 2. Aprovação apenas pendente NÃO autoriza (seria autoaprovação).
    const pending = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: memoryId },
      ctx: adminCtx(),
    });
    assert.equal(pending.status, 'pending_approval');
    const pendingId = pending.approval!.id;
    createdApprovals.push(pendingId);
    const selfApproved = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: memoryId },
      ctx: adminCtx({ approvalId: pendingId }),
    });
    assert.equal(selfApproved.status, 'denied');
    assert.equal(selfApproved.code, 'approval_pending_human_decision');
    assert.ok(controlPlaneState.knowledge.some((item) => item.id === memoryId));

    // 3. Aprovação expirada.
    const pendingEntry = serverState.approvals.find((item) => item.id === pendingId)!;
    pendingEntry.expiresAt = new Date(Date.now() - 1_000).toISOString();
    const expired = await decideApproval({ approvalId: pendingId, action: 'approve', actor: 'tester' });
    assert.equal(expired.ok, false);
    assert.equal(expired.error, 'approval_expired');

    // 4. Fluxo aprovado funciona uma única vez.
    const pending2 = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: memoryId },
      ctx: adminCtx(),
    });
    const approvedId = pending2.approval!.id;
    createdApprovals.push(approvedId);
    const approved = await decideApproval({ approvalId: approvedId, action: 'approve', actor: 'tester' });
    assert.equal(approved.result?.status, 'executed');
    assert.ok(!controlPlaneState.knowledge.some((item) => item.id === memoryId));

    const reused = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: memoryId },
      ctx: adminCtx({ approvalId: approvedId }),
    });
    assert.equal(reused.status, 'denied');
    assert.equal(reused.code, 'approval_already_consumed');
  } finally {
    for (const id of createdApprovals) {
      const index = serverState.approvals.findIndex((item) => item.id === id);
      if (index >= 0) serverState.approvals.splice(index, 1);
    }
    controlPlaneState.knowledge = controlPlaneState.knowledge.filter(
      (item) => !createdMemories.includes(item.id)
    );
  }
});

test('aprovação vinculada a outra entrada ou a outro usuário é recusada', async () => {
  const createdApprovals: string[] = [];
  const createdMemories: string[] = [];
  try {
    const ids: string[] = [];
    for (const title of ['Memória A', 'Memória B']) {
      const saved = await invokeCapability({
        capabilityId: 'studio.knowledge.save_memory',
        input: { title, content: 'conteúdo', tags: [] },
        ctx: adminCtx(),
      });
      const id = (saved.output as { memory_id: string }).memory_id;
      ids.push(id);
      createdMemories.push(id);
    }

    // Entrada diferente da aprovada.
    const pending = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: ids[0] },
      ctx: adminCtx(),
    });
    const approvalId = pending.approval!.id;
    createdApprovals.push(approvalId);
    const entry = serverState.approvals.find((item) => item.id === approvalId)!;
    entry.status = 'approved';
    const mismatch = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: ids[1] },
      ctx: adminCtx({ approvalId }),
    });
    assert.equal(mismatch.status, 'denied');
    assert.equal(mismatch.code, 'approval_input_mismatch');

    // Dono diferente do solicitante original.
    entry.userId = 'outro_usuario';
    const ownerMismatch = await invokeCapability({
      capabilityId: 'studio.knowledge.forget',
      input: { memory_id: ids[0] },
      ctx: adminCtx({ approvalId }),
    });
    assert.equal(ownerMismatch.status, 'denied');
    assert.equal(ownerMismatch.code, 'approval_owner_mismatch');
  } finally {
    for (const id of createdApprovals) {
      const index = serverState.approvals.findIndex((item) => item.id === id);
      if (index >= 0) serverState.approvals.splice(index, 1);
    }
    controlPlaneState.knowledge = controlPlaneState.knowledge.filter(
      (item) => !createdMemories.includes(item.id)
    );
  }
});

test('decideApproval preserva o contexto original e não vira execução autônoma de admin', async () => {
  const approvalId = `apr_ctx_${Date.now().toString(36)}`;
  controlPlaneState.navigation = { active_module: null, history: [], updated_at: nowIso() };
  serverState.approvals.push({
    id: approvalId,
    status: 'pending',
    capabilityId: 'studio.navigation.open',
    input: { module_id: 'design' },
    userId: 'tester',
    actor: 'tester',
    source: 'api',
    risk: 'write',
    createdAt: nowIso(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    requestContext: {
      role: 'auditor',
      autonomy: 'read_only',
      scopes: ['studio:read'],
      actor: 'tester',
      userId: 'tester',
      source: 'api',
    },
  });
  try {
    const outcome = await decideApproval({ approvalId, action: 'approve', actor: 'admin' });
    assert.equal(outcome.ok, true);
    assert.notEqual(outcome.result?.status, 'executed');
    assert.equal(controlPlaneState.navigation.active_module, null);

    // Aprovação legada sem contexto original não executa com privilégios inventados.
    const legacyId = `apr_legacy_${Date.now().toString(36)}`;
    serverState.approvals.push({
      id: legacyId,
      status: 'pending',
      capabilityId: 'studio.navigation.open',
      input: { module_id: 'design' },
      userId: 'tester',
      createdAt: nowIso(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const legacy = await decideApproval({ approvalId: legacyId, action: 'approve', actor: 'admin' });
    assert.equal(legacy.ok, false);
    assert.equal(legacy.error, 'approval_context_missing');
    const index = serverState.approvals.findIndex((item) => item.id === legacyId);
    if (index >= 0) serverState.approvals.splice(index, 1);
  } finally {
    const index = serverState.approvals.findIndex((item) => item.id === approvalId);
    if (index >= 0) serverState.approvals.splice(index, 1);
  }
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
