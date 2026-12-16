import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAgentToolPolicy,
  classifyMcpToolRisk,
  classifyNativeToolRisk,
  classifySandboxCommandRisk,
  evaluateAgentToolAccess,
} from './agentToolPolicy.ts';

test('allowed_tools é lista fechada: fora da lista nega; vazia nega tudo', () => {
  const policy = buildAgentToolPolicy(
    { role: 'dev', allowed_tools: ['read_file'], autonomy_level: 'autonomous' },
    { userRole: 'developer' }
  );

  assert.equal(
    evaluateAgentToolAccess(policy, { kind: 'native', toolName: 'read_workspace_file', risk: 'read' }).allowed,
    true
  );
  assert.equal(
    evaluateAgentToolAccess(policy, { kind: 'native', toolName: 'search_brain_memory', risk: 'read' }).allowed,
    false
  );
  assert.equal(
    evaluateAgentToolAccess(policy, { kind: 'sandbox', toolName: 'node', risk: 'read' }).allowed,
    false
  );
  assert.equal(
    evaluateAgentToolAccess(policy, { kind: 'mcp', toolName: 'weather.lookup', risk: 'read' }).allowed,
    false
  );

  const empty = buildAgentToolPolicy({ role: 'ux', allowed_tools: [] });
  const denied = evaluateAgentToolAccess(empty, { kind: 'native', toolName: 'read_workspace_file', risk: 'read' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.allowed === false ? denied.code : '', 'tool_not_allowed');
});

test('sem política a decisão é negar por padrão', () => {
  const decision = evaluateAgentToolAccess(undefined, {
    kind: 'native',
    toolName: 'read_workspace_file',
    risk: 'read',
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false ? decision.code : '', 'policy_missing');
});

test('is_read_only do agente bloqueia risco acima de leitura mesmo com ferramenta permitida', () => {
  const policy = buildAgentToolPolicy(
    { role: 'study', allowed_tools: ['delete_all', 'read_file'], is_read_only: true },
    { userRole: 'admin' }
  );
  assert.equal(policy.autonomy, 'read_only');
  assert.equal(evaluateAgentToolAccess(policy, { kind: 'mcp', toolName: 'delete_all', risk: 'destructive' }).allowed, false);
  const denied = evaluateAgentToolAccess(policy, { kind: 'mcp', toolName: 'delete_all', risk: 'destructive' });
  assert.equal(denied.allowed === false ? denied.code : '', 'read_only_denied');
  assert.equal(evaluateAgentToolAccess(policy, { kind: 'native', toolName: 'read_workspace_file', risk: 'read' }).allowed, true);
});

test('autonomia vem do agente, não do papel do usuário', () => {
  const readOnlyAgentAdminUser = buildAgentToolPolicy(
    { role: 'study', allowed_tools: ['read_file'], is_read_only: true },
    { userRole: 'admin' }
  );
  assert.equal(readOnlyAgentAdminUser.autonomy, 'read_only');

  const autonomousAgentAuditorUser = buildAgentToolPolicy(
    { role: 'master', allowed_tools: ['read_file'], autonomy_level: 'autonomous' },
    { userRole: 'auditor' }
  );
  assert.equal(autonomousAgentAuditorUser.autonomy, 'autonomous');
  assert.equal(autonomousAgentAuditorUser.userRole, 'auditor');
});

test('classificação de risco: Sandbox segue a allowlist e MCP é conservador', () => {
  assert.equal(classifySandboxCommandRisk('node -v'), 'read');
  assert.equal(classifySandboxCommandRisk('git status --short'), 'read');
  assert.equal(classifySandboxCommandRisk('node script.js'), 'write');
  assert.equal(classifySandboxCommandRisk('rm -rf /'), 'write');

  assert.equal(classifyMcpToolRisk({ name: 'weather.lookup', description: 'Clima' }), 'read');
  assert.equal(classifyMcpToolRisk({ name: 'files.list' }), 'read');
  assert.equal(classifyMcpToolRisk({ name: 'notes.create' }), 'write');
  assert.equal(classifyMcpToolRisk({ name: 'records.delete_all' }), 'destructive');
  assert.equal(classifyMcpToolRisk({ name: 'mail.send', description: 'Envia e-mail' }), 'external');
  assert.equal(classifyMcpToolRisk({ name: 'opaque_tool' }), 'write');
  assert.equal(classifyMcpToolRisk({ name: 'bridge.status', requires_approval: true }), 'destructive');

  assert.equal(classifyNativeToolRisk('read_workspace_file'), 'read');
  assert.equal(classifyNativeToolRisk('run_sandbox_command', { command: 'node -v' }), 'read');
});
