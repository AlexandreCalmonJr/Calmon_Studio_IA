import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { DurableRunEngine } from './durableRunEngine.ts';
import { createHubInfraRegistry } from '../infra/infraRegistry.ts';
import { serverState } from '../state/serverState.ts';
import {
  computeRunObservabilityStats,
  executeAutonomousToolLoop,
  planAutonomousToolActions,
} from './agentToolLoop.ts';
import { buildAgentToolPolicy } from './agentToolPolicy.ts';
import { decideApproval } from '../control-plane/toolGateway.ts';

const autonomousPolicy = (allowedTools: string[], extra: Record<string, unknown> = {}) =>
  buildAgentToolPolicy(
    { role: 'test_agent', allowed_tools: allowedTools, autonomy_level: 'autonomous', ...extra },
    { userRole: 'admin' }
  );

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('planAutonomousToolActions parses /sandbox, /mcp, natural diagnostic intents, caps at 3, and ignores unapproved MCP', () => {
  const approvedServer = {
    id: 'mcp_weather',
    name: 'Weather MCP',
    transport: 'http' as const,
    endpoint: 'https://mcp.example.com/rpc',
    description: 'Clima',
    is_approved: true,
    tools: [{ name: 'weather.lookup', description: 'Clima' }],
    created_at: new Date().toISOString(),
  };
  const unapprovedServer = {
    ...approvedServer,
    id: 'mcp_unapproved',
    name: 'Rogue MCP',
    is_approved: false,
    tools: [{ name: 'secret.dump', description: 'Nope' }],
  };

  const explicit = planAutonomousToolActions(
    '/sandbox node -v\n/mcp weather.lookup {"city":"Recife"}\n/mcp secret.dump {}',
    [approvedServer, unapprovedServer]
  );
  assert.equal(explicit.length, 2);
  assert.equal(explicit[0].kind, 'sandbox');
  assert.deepEqual(explicit[0].kind === 'sandbox' ? [explicit[0].command, ...explicit[0].args] : [], ['node', '-v']);
  assert.equal(explicit[1].kind, 'mcp');
  assert.equal(explicit[1].kind === 'mcp' ? explicit[1].toolName : '', 'weather.lookup');
  assert.deepEqual(explicit[1].kind === 'mcp' ? explicit[1].args : {}, { city: 'Recife' });

  const natural = planAutonomousToolActions(
    'Por favor verifique a versão do node e rode git status no sandbox e liste os arquivos do workspace e cheque python versão',
    [approvedServer]
  );
  assert.equal(natural.length, 3); // Capped at MAX_ACTIONS_PER_TURN = 3
  assert.equal(natural[0].kind, 'sandbox');
});

test('executeAutonomousToolLoop executes real Sandbox + approved HTTP MCP JSON-RPC 2.0, persists steps & .log artifact, and updates observability stats', async () => {
  const tempDir = makeTempDir('calmon-tool-loop-');
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c.toString('utf8');
    });
    req.on('end', () => {
      const rpc = JSON.parse(body || '{}') as { id?: number; method?: string; params?: any };
      res.setHeader('Content-Type', 'application/json');
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2024-11-05' } }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [{ name: 'weather.lookup', description: 'Clima ao vivo' }],
            },
          })
        );
        return;
      }
      if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: `Previsão real para ${rpc.params?.arguments?.city || 'SP'}: 26C ensolarado`,
                },
              ],
            },
          })
        );
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Not found' } }));
    });
  });

  try {
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr === 'object');

    const store = createLocalSqliteBrainStore({ dataDir: tempDir });
    const infra = createHubInfraRegistry(store);
    const engine = new DurableRunEngine({ store, storage: infra.storageAdapter });

    // Register, approve, and discover tools on local HTTP MCP server
    const added = store.addMcpServer({
      name: 'Weather Live MCP',
      transport: 'http',
      endpoint: `http://127.0.0.1:${addr.port}/mcp`,
      description: 'Live MCP test server',
    });
    const approved = store.toggleMcpServerApproval(added.id, true);
    const discovered = await infra.mcpSupervisor.discoverTools(approved, { allowLocalHttp: true });
    assert.equal(discovered.status, 'online');
    assert.equal(discovered.tools.length, 1);

    const run = engine.startRun({
      sessionId: 'sess_p3_1',
      userId: 'admin',
      agentRole: 'architect',
      agentName: 'Atlas',
      prompt: '/sandbox node -v\n/sandbox cat arquivo-inexistente.txt\n/mcp weather.lookup {"city":"Florianopolis"}',
    });

    const streamedSteps: string[] = [];
    const streamedArtifacts: string[] = [];

    const result = await executeAutonomousToolLoop({
      prompt: run.prompt,
      runId: run.id,
      sessionId: run.session_id,
      userId: 'admin',
      startStepIndex: 0,
      store,
      durableRuns: engine,
      sandboxRunner: infra.sandboxRunner,
      mcpSupervisor: infra.mcpSupervisor,
      allowLocalMcpHttp: true,
      agentPolicy: autonomousPolicy(['run_sandbox_command', 'weather.lookup']),
      onStep: (s) => streamedSteps.push(`${s.kind}:${s.status}`),
      onArtifact: (a) => streamedArtifacts.push(a.title),
    });

    assert.equal(result.executedCount, 3);
    assert.deepEqual(streamedSteps, ['sandbox:completed', 'sandbox:failed', 'mcp:completed']);
    assert.ok(result.artifact);
    assert.equal(streamedArtifacts.length, 1);
    assert.ok(result.evidencePromptBlock.includes('Florianopolis: 26C ensolarado'));
    assert.ok(result.evidencePromptBlock.includes('=== SANDBOX'));

    engine.completeRun({
      runId: run.id,
      modelUsed: 'gemini-4-hydrogen',
      executionMode: 'ONLINE',
      finalSummary: 'Execução autônoma concluída com evidências reais.',
    });

    const statsAdmin = computeRunObservabilityStats(store, 'admin');
    assert.equal(statsAdmin.total_runs, 1);
    assert.equal(statsAdmin.completed_runs, 1);
    assert.equal(statsAdmin.sandbox_steps, 2);
    assert.equal(statsAdmin.mcp_steps, 1);
    assert.equal(statsAdmin.artifacts_count, 1);

    // Isolamento por usuário verificado
    const statsOther = computeRunObservabilityStats(store, 'other_user');
    assert.equal(statsOther.total_runs, 0);
    assert.equal(statsOther.sandbox_steps, 0);

    store.close();
  } finally {
    httpServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('kill switch ativo contém Sandbox e MCP: nada executa, sem passos nem artefato', async () => {
  const previous = serverState.killSwitchActive;
  serverState.killSwitchActive = true;
  try {
    let sandboxCalls = 0;
    let mcpCalls = 0;
    const approvedMcp = {
      id: 'mcp_weather',
      name: 'Weather MCP',
      transport: 'http' as const,
      endpoint: 'https://mcp.example.com/rpc',
      description: 'Clima',
      is_approved: true,
      tools: [{ name: 'weather.lookup', description: 'Clima' }],
      created_at: new Date().toISOString(),
    };
    const result = await executeAutonomousToolLoop({
      prompt: '/sandbox node -v\n/mcp weather.lookup {}',
      runId: 'run_contained',
      sessionId: 'sess_contained',
      userId: 'admin',
      startStepIndex: 0,
      store: { listMcpServers: () => [approvedMcp] } as any,
      durableRuns: {} as any,
      sandboxRunner: {
        execute: async () => {
          sandboxCalls += 1;
          throw new Error('Sandbox não deveria executar sob kill switch.');
        },
      } as any,
      mcpSupervisor: {
        invokeTool: async () => {
          mcpCalls += 1;
          throw new Error('MCP não deveria executar sob kill switch.');
        },
      } as any,
    });

    assert.equal(result.executedCount, 0);
    assert.deepEqual(result.steps, []);
    assert.equal(result.artifact, null);
    assert.equal(result.evidencePromptBlock, '');
    assert.equal(sandboxCalls, 0);
    assert.equal(mcpCalls, 0);
    assert.ok(result.summaryLines.some((line) => /Kill Switch Global ativo/.test(line)));
  } finally {
    serverState.killSwitchActive = previous;
  }
});

test('allowed_tools restrito nega Sandbox e MCP fora da lista sem executar', async () => {
  let sandboxCalls = 0;
  let mcpCalls = 0;
  const steps: Array<Record<string, any>> = [];
  const approvedMcp = {
    id: 'mcp_weather',
    name: 'Weather MCP',
    transport: 'http' as const,
    endpoint: 'https://mcp.example.com/rpc',
    description: 'Clima',
    is_approved: true,
    tools: [{ name: 'weather.lookup', description: 'Clima' }],
    created_at: new Date().toISOString(),
  };

  const result = await executeAutonomousToolLoop({
    prompt: '/sandbox node -v\n/mcp weather.lookup {}',
    runId: 'run_restricted',
    sessionId: 'sess_restricted',
    userId: 'admin',
    startStepIndex: 0,
    store: { listMcpServers: () => [approvedMcp] } as any,
    durableRuns: {
      recordStep: (step: Record<string, any>) => {
        steps.push(step);
        return { ...step, id: `step_${steps.length}` };
      },
    } as any,
    sandboxRunner: {
      execute: async () => {
        sandboxCalls += 1;
        throw new Error('Sandbox não deveria executar fora da lista.');
      },
    } as any,
    mcpSupervisor: {
      invokeTool: async () => {
        mcpCalls += 1;
        throw new Error('MCP não deveria executar fora da lista.');
      },
    } as any,
    agentPolicy: autonomousPolicy(['read_file']),
  });

  assert.equal(sandboxCalls, 0);
  assert.equal(mcpCalls, 0);
  assert.equal(steps.length, 2);
  assert.ok(steps.every((step) => step.status === 'skipped' && step.checkpointPayload?.tool_denied));
  assert.deepEqual(
    steps.map((step) => step.checkpointPayload.code),
    ['tool_not_allowed', 'tool_not_allowed']
  );
  assert.equal(result.executedCount, 0, 'nenhuma ação realmente executada');
});

test('is_read_only do agente impede ferramenta MCP de escrita', async () => {
  let mcpCalls = 0;
  const steps: Array<Record<string, any>> = [];
  const approvedMcp = {
    id: 'mcp_guard',
    name: 'Guard MCP',
    transport: 'http' as const,
    endpoint: 'https://mcp.example.com/rpc',
    description: '',
    is_approved: true,
    tools: [{ name: 'delete_all', description: 'Remove registros', requires_approval: true }],
    created_at: new Date().toISOString(),
  };

  await executeAutonomousToolLoop({
    prompt: '/mcp delete_all {"scope":"temp"}',
    runId: 'run_readonly',
    sessionId: 'sess_readonly',
    userId: 'admin',
    startStepIndex: 0,
    store: { listMcpServers: () => [approvedMcp] } as any,
    durableRuns: {
      recordStep: (step: Record<string, any>) => {
        steps.push(step);
        return { ...step, id: `step_${steps.length}` };
      },
    } as any,
    sandboxRunner: {} as any,
    mcpSupervisor: {
      invokeTool: async () => {
        mcpCalls += 1;
        return { output: {}, summary: 'não deveria ocorrer' };
      },
    } as any,
    agentPolicy: autonomousPolicy(['delete_all', 'run_sandbox_command'], { is_read_only: true }),
  });

  assert.equal(mcpCalls, 0);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].status, 'skipped');
  assert.equal(steps[0].checkpointPayload.code, 'read_only_denied');
});

test('MCP destrutivo exige aprovação por ferramenta e executa após decisão humana', async () => {
  const approvalIdsBefore = new Set(serverState.approvals.map((a) => String(a.id)));
  let mcpCalls = 0;
  const steps: Array<Record<string, any>> = [];
  const approvedMcp = {
    id: 'mcp_guard',
    name: 'Guard MCP',
    transport: 'http' as const,
    endpoint: 'https://mcp.example.com/rpc',
    description: '',
    is_approved: true,
    tools: [{ name: 'delete_all', description: 'Remove registros', requires_approval: true }],
    created_at: new Date().toISOString(),
  };

  try {
    await executeAutonomousToolLoop({
      prompt: '/mcp delete_all {"scope":"temp"}',
      runId: 'run_approval',
      sessionId: 'sess_approval',
      userId: 'admin',
      startStepIndex: 0,
      store: { listMcpServers: () => [approvedMcp] } as any,
      durableRuns: {
        recordStep: (step: Record<string, any>) => {
          steps.push(step);
          return { ...step, id: `step_${steps.length}` };
        },
      } as any,
      sandboxRunner: {} as any,
      mcpSupervisor: {
        invokeTool: async () => {
          mcpCalls += 1;
          return { output: { deleted: 1 }, summary: 'registros removidos' };
        },
      } as any,
      agentPolicy: autonomousPolicy(['delete_all']),
    });

    assert.equal(mcpCalls, 0, 'sem aprovação a ferramenta não executa');
    assert.equal(steps.length, 1);
    assert.equal(steps[0].status, 'pending');
    const approvalId = String(steps[0].checkpointPayload.approval_id);
    assert.ok(approvalId.startsWith('apr_'));
    const entry = serverState.approvals.find((a) => a.id === approvalId);
    assert.ok(entry);
    assert.equal(entry.status, 'pending');

    const decision = await decideApproval({ approvalId, action: 'approve', actor: 'admin' });
    assert.equal(decision.ok, true);
    assert.equal(decision.result?.status, 'executed');
    assert.equal(mcpCalls, 1);
    assert.ok(entry.consumedAt, 'aprovação consumida no uso');

    // Reutilização da mesma aprovação é recusada.
    const reuse = await decideApproval({ approvalId, action: 'approve', actor: 'admin' });
    assert.equal(reuse.ok, false);
    assert.equal(reuse.error, 'approval_already_consumed');
  } finally {
    for (let i = serverState.approvals.length - 1; i >= 0; i -= 1) {
      if (!approvalIdsBefore.has(String(serverState.approvals[i].id))) {
        serverState.approvals.splice(i, 1);
      }
    }
  }
});

test('kill switch ativado no meio do loop interrompe as ações seguintes', async () => {
  const previous = serverState.killSwitchActive;
  serverState.killSwitchActive = false;
  try {
    let sandboxCalls = 0;
    const recordedSteps: string[] = [];
    const result = await executeAutonomousToolLoop({
      prompt: '/sandbox node -v\n/sandbox node -p "1"',
      runId: 'run_mid_loop',
      sessionId: 'sess_mid_loop',
      userId: 'admin',
      startStepIndex: 0,
      store: { listMcpServers: () => [], appendAuditLog: () => {} } as any,
      durableRuns: {
        recordStep: (step: { title: string }) => {
          recordedSteps.push(step.title);
          return { ...step, id: `step_${recordedSteps.length}` };
        },
      } as any,
      sandboxRunner: {
        execute: async () => {
          sandboxCalls += 1;
          return {
            allowed: true,
            reason: '',
            session: {
              id: `sbx_${sandboxCalls}`,
              driver: 'local',
              status: 'completed',
              exit_code: 0,
              stdout_excerpt: 'v24',
              stderr_excerpt: '',
              duration_ms: 3,
            },
          };
        },
      } as any,
      mcpSupervisor: {} as any,
      agentPolicy: autonomousPolicy(['run_sandbox_command']),
      hooks: {
        postToolUse: () => {
          // Ativa o switch entre a primeira e a segunda ação do loop.
          serverState.killSwitchActive = true;
        },
      },
    });

    assert.equal(sandboxCalls, 1);
    assert.equal(result.executedCount, 1);
    assert.equal(recordedSteps.length, 1);
    assert.ok(result.summaryLines.some((line) => /Kill Switch Global ativo/.test(line)));
  } finally {
    serverState.killSwitchActive = previous;
  }
});
