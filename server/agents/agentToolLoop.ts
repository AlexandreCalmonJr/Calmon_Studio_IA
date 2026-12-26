/**
 * Prioridade 3 — Loop Autônomo de Ferramentas (Sandbox + MCP) no Chat.
 *
 * Permite que agentes no Chat executem ações reais e auditáveis durante o turno:
 *  1. Comandos explícitos `/sandbox <cmd> [args]` ou intenções diagnósticas seguras
 *     executados via `PluggableSandboxRunner` (Local Confinado ou Docker Efêmero).
 *  2. Chamadas explícitas `/mcp <ferramenta> [json]` ou invocação direcionada a
 *     ferramentas de servidores MCP **aprovados** via `McpRuntimeSupervisor` (JSON-RPC 2.0).
 *  3. Cada execução gera um passo durável (`kind: 'sandbox' | 'mcp'`) no `DurableRunEngine`,
 *     emite eventos em tempo real para o Painel Lateral Vivo e injeta a evidência real
 *     no contexto de síntese do modelo.
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import type { AgentRunStepModel, McpServerModel, RunArtifactModel } from '../brain/models.ts';
import type { DurableRunEngine } from './durableRunEngine.ts';
import type { PluggableSandboxRunner, SandboxExecutionResult } from '../infra/sandboxRunner.ts';
import type { McpRuntimeSupervisor } from '../infra/mcpSupervisor.ts';
import { evaluateContainment } from './killSwitchGuard.ts';
import {
  classifyMcpToolRisk,
  classifySandboxCommandRisk,
  evaluateAgentToolAccess,
  type AgentToolPolicy,
} from './agentToolPolicy.ts';
import { invokeCapability, hashToolInput } from '../control-plane/toolGateway.ts';
import {
  registerEphemeralCapability,
  unregisterEphemeralCapability,
} from '../control-plane/capabilityRegistry.ts';
import { normalizeScopes } from '../control-plane/policyEngine.ts';
import type { CapabilityDefinition, RiskLevel, ToolContext } from '../control-plane/types.ts';

export type PlannedToolAction =
  | {
      kind: 'sandbox';
      command: string;
      args: string[];
      reason: string;
    }
  | {
      kind: 'mcp';
      serverId: string;
      serverName: string;
      toolName: string;
      args: Record<string, unknown>;
      reason: string;
    };

export interface ToolLoopExecutionResult {
  executedCount: number;
  steps: AgentRunStepModel[];
  artifact: RunArtifactModel | null;
  evidencePromptBlock: string;
  summaryLines: string[];
}

export interface RunObservabilityStats {
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  recoverable_runs: number;
  sandbox_steps: number;
  mcp_steps: number;
  artifacts_count: number;
  avg_step_ms: number;
}

export interface ToolExecutionHooks {
  /** Hook determinístico antes da execução; retornar `false` veta a ação. */
  preToolUse?: (action: PlannedToolAction) => boolean | void | Promise<boolean | void>;
  /** Hook pós-execução para auditoria/telemetria (nunca deve quebrar o loop). */
  postToolUse?: (
    action: PlannedToolAction,
    outcome: { ok: boolean; summary: string; durationMs: number }
  ) => void | Promise<void>;
}

const MAX_ACTIONS_PER_TURN = 3;

function tokenizeSimpleArgs(raw: string): string[] {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    const val = m[1] ?? m[2] ?? m[3] ?? '';
    if (val) tokens.push(val);
    if (tokens.length >= 16) break;
  }
  return tokens;
}

/**
 * Planeja ações reais de Sandbox e MCP a partir do prompt do usuário.
 * Função pura e determinística, facilmente testável.
 */
export function planAutonomousToolActions(
  prompt: string,
  approvedMcpServers: McpServerModel[]
): PlannedToolAction[] {
  const text = String(prompt || '').trim();
  if (!text) return [];

  const actions: PlannedToolAction[] = [];

  const lines = text.split(/\r?\n/);

  // 1. Diretivas explícitas `/sandbox <cmd> [args]` (linha a linha)
  for (const rawLine of lines) {
    if (actions.length >= MAX_ACTIONS_PER_TURN) break;
    const line = rawLine.trim();
    if (!/^\/sandbox\s+/i.test(line)) continue;
    const rawCmd = line.replace(/^\/sandbox\s+/i, '').trim();
    const tokens = tokenizeSimpleArgs(rawCmd);
    if (tokens.length > 0) {
      actions.push({
        kind: 'sandbox',
        command: tokens[0],
        args: tokens.slice(1),
        reason: 'Comando solicitado explicitamente via /sandbox',
      });
    }
  }

  // 2. Diretivas explícitas `/mcp <toolName> [jsonArgs]` (linha a linha)
  for (const rawLine of lines) {
    if (actions.length >= MAX_ACTIONS_PER_TURN) break;
    const line = rawLine.trim();
    const match = line.match(/^\/mcp\s+([a-zA-Z0-9._:/-]+)(?:\s+(.+))?$/i);
    if (!match) continue;
    const rawToolRef = match[1].trim();
    const rawJson = (match[2] || '').trim();
    let parsedArgs: Record<string, unknown> = {};
    if (rawJson.startsWith('{')) {
      try {
        const obj = JSON.parse(rawJson);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedArgs = obj as Record<string, unknown>;
        }
      } catch {
        parsedArgs = { query: rawJson };
      }
    } else if (rawJson) {
      parsedArgs = { query: rawJson };
    }

    const [maybeServer, maybeTool] = rawToolRef.includes(':')
      ? rawToolRef.split(':', 2)
      : ['', rawToolRef];

    const matchedServer = approvedMcpServers.find((srv) => {
      if (!srv.is_approved) return false;
      if (maybeServer) {
        return srv.id === maybeServer || srv.name.toLowerCase() === maybeServer.toLowerCase();
      }
      return (srv.tools || []).some((t) => t.name === maybeTool);
    });

    if (matchedServer) {
      actions.push({
        kind: 'mcp',
        serverId: matchedServer.id,
        serverName: matchedServer.name,
        toolName: maybeTool,
        args: parsedArgs,
        reason: `Invocação explícita via /mcp (${matchedServer.name})`,
      });
    }
  }

  // 3. Intenções naturais seguras de inspeção no Sandbox (somente se nenhuma diretiva explícita foi passada)
  if (actions.length === 0) {
    const lower = text.toLowerCase();
    const wantsSandbox =
      /\bsandbox\b/.test(lower) ||
      /\b(rode|executa|execute|rodar|verificar|checar|conferir)\b.*\b(node|python|git status|arquivos do workspace|diret[oó]rio)\b/.test(
        lower
      );

    if (wantsSandbox) {
      if (/\bnode\b/.test(lower) && /\b(vers[aã]o|version|-v)\b/.test(lower)) {
        actions.push({
          kind: 'sandbox',
          command: 'node',
          args: ['-v'],
          reason: 'Verificação automática da versão do Node.js no Sandbox',
        });
      }
      if (/\bpython\b/.test(lower) && /\b(vers[aã]o|version|--version)\b/.test(lower) && actions.length < MAX_ACTIONS_PER_TURN) {
        actions.push({
          kind: 'sandbox',
          command: 'python3',
          args: ['--version'],
          reason: 'Verificação automática da versão do Python no Sandbox',
        });
      }
      if (/\bgit\s+status\b/.test(lower) && actions.length < MAX_ACTIONS_PER_TURN) {
        actions.push({
          kind: 'sandbox',
          command: 'git',
          args: ['status', '--short'],
          reason: 'Inspeção somente-leitura do estado Git no Sandbox',
        });
      }
      if (
        /\b(listar|liste|ver|mostrar)\b.*\b(arquivos|workspace|pasta|diret[oó]rio)\b/.test(lower) &&
        actions.length < MAX_ACTIONS_PER_TURN
      ) {
        actions.push({
          kind: 'sandbox',
          command: 'ls',
          args: ['-la'],
          reason: 'Listagem segura do workspace isolado no Sandbox',
        });
      }
    }
  }

  return actions.slice(0, MAX_ACTIONS_PER_TURN);
}

const sandboxActionSchema = z
  .object({
    kind: z.literal('sandbox'),
    command: z.string().min(1).max(240),
    args: z.array(z.string().max(240)).max(24),
  })
  .strict();

const mcpActionSchema = z
  .object({
    kind: z.literal('mcp'),
    serverId: z.string().min(1).max(160),
    serverName: z.string().max(160),
    toolName: z.string().min(1).max(160),
    args: z.record(z.string(), z.unknown()),
  })
  .strict();

function actionPayload(action: PlannedToolAction): Record<string, unknown> {
  return action.kind === 'sandbox'
    ? { kind: 'sandbox', command: action.command, args: action.args }
    : {
        kind: 'mcp',
        serverId: action.serverId,
        serverName: action.serverName,
        toolName: action.toolName,
        args: action.args,
      };
}

function actionLabel(action: PlannedToolAction): string {
  return action.kind === 'sandbox'
    ? `Sandbox · ${[action.command, ...action.args].join(' ').trim()}`
    : `MCP · ${action.serverName} → ${action.toolName}`;
}

/** Risco da ação concreta (não do servidor inteiro). */
function riskForAction(action: PlannedToolAction, servers: McpServerModel[]): RiskLevel {
  if (action.kind === 'sandbox') return classifySandboxCommandRisk(action.command, action.args);
  const server = servers.find((srv) => srv.id === action.serverId);
  const descriptor = (server?.tools || []).find((tool) => tool.name === action.toolName);
  return classifyMcpToolRisk(
    descriptor
      ? {
          name: descriptor.name,
          description: descriptor.description,
          requires_approval: descriptor.requires_approval === true,
        }
      : { name: action.toolName }
  );
}

function scopesForRisk(risk: RiskLevel): string[] {
  if (risk === 'read') return ['studio:read'];
  if (risk === 'write') return ['studio:write'];
  return ['studio:execute'];
}

/**
 * Registra a ação como capacidade efêmera no Gateway (TTL em memória).
 *
 * O id é determinístico (usuário + ação) para que uma aprovação humana
 * posterior encontre exatamente a mesma definição e o mesmo handler.
 */
function registerActionCapability(config: {
  action: PlannedToolAction;
  risk: RiskLevel;
  userId: string;
  runId: string;
  store: LocalSqliteBrainStore;
  sandboxRunner: PluggableSandboxRunner;
  mcpSupervisor: McpRuntimeSupervisor;
  allowLocalMcpHttp?: boolean;
}): CapabilityDefinition {
  const { action } = config;
  const fingerprint = hashToolInput({ userId: config.userId, payload: actionPayload(action) });
  const capability: CapabilityDefinition = {
    id: `studio.agent.${action.kind}.${fingerprint.slice(0, 16)}`,
    namespace: 'agent',
    title: actionLabel(action),
    description: action.reason,
    risk: config.risk,
    undoable: config.risk === 'read',
    scopes: scopesForRisk(config.risk),
    inputSchema: action.kind === 'sandbox' ? sandboxActionSchema : mcpActionSchema,
    tags: ['agent-tool', action.kind],
    handler: async (rawInput: unknown, ctx: ToolContext) => {
      if (action.kind === 'sandbox') {
        const parsed = sandboxActionSchema.parse(rawInput);
        return await config.sandboxRunner.execute({
          userId: ctx.userId,
          runId: config.runId,
          command: parsed.command,
          args: parsed.args,
        });
      }
      const parsed = mcpActionSchema.parse(rawInput);
      const server = config.store
        .listMcpServers()
        .find((srv) => srv.id === parsed.serverId && srv.is_approved);
      if (!server) throw new Error('Servidor MCP não aprovado ou indisponível.');
      return await config.mcpSupervisor.invokeTool(server, parsed.toolName, parsed.args, {
        allowLocalHttp: config.allowLocalMcpHttp,
      });
    },
  };
  registerEphemeralCapability(capability);
  return capability;
}

/**
 * Executa o loop autônomo de ferramentas (Sandbox + MCP), registrando cada etapa durável,
 * emitindo eventos em tempo real e salvando log como artefato quando houver saída relevante.
 */
export async function executeAutonomousToolLoop(params: {
  prompt: string;
  runId: string;
  sessionId: string;
  userId: string;
  startStepIndex: number;
  store: LocalSqliteBrainStore;
  durableRuns: DurableRunEngine;
  sandboxRunner: PluggableSandboxRunner;
  mcpSupervisor: McpRuntimeSupervisor;
  onStep?: (step: AgentRunStepModel) => void;
  onArtifact?: (artifact: RunArtifactModel) => void;
  allowLocalMcpHttp?: boolean;
  hooks?: ToolExecutionHooks;
  /**
   * Política efetiva do agente (`allowed_tools` fechado + `is_read_only` +
   * autonomia). Ausente = nenhuma ação executa (negação por padrão).
   */
  agentPolicy?: AgentToolPolicy;
  /** Aprovação humana já validada para a ação correspondente (uso único). */
  approvalId?: string;
}): Promise<ToolLoopExecutionResult> {
  const approvedServers = params.store.listMcpServers().filter((s) => s.is_approved);
  const planned = planAutonomousToolActions(params.prompt, approvedServers);

  if (planned.length === 0) {
    return {
      executedCount: 0,
      steps: [],
      artifact: null,
      evidencePromptBlock: '',
      summaryLines: [],
    };
  }

  let cursor = params.startStepIndex;
  let executedCount = 0;
  const recordedSteps: AgentRunStepModel[] = [];
  const summaryLines: string[] = [];
  const logBlocks: string[] = [];
  const notifyPostToolUse = async (
    action: PlannedToolAction,
    outcome: { ok: boolean; summary: string; durationMs: number }
  ) => {
    try {
      await params.hooks?.postToolUse?.(action, outcome);
    } catch {
      // Auditoria/telemetria pós-execução é best-effort.
    }
  };

  // Contexto do Gateway: autonomia vem do AGENTE; o papel do usuário limita
  // apenas escopos. Sem política de agente, nada executa.
  const gatewayCtx: ToolContext | null = params.agentPolicy
    ? {
        requestId: `req_loop_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        actor: params.userId,
        userId: params.userId,
        role: params.agentPolicy.userRole,
        source: 'agent',
        autonomy: params.agentPolicy.autonomy,
        scopes: normalizeScopes(params.agentPolicy.userRole),
        sessionId: params.sessionId,
        store: params.store,
      }
    : null;

  const recordDenied = (action: PlannedToolAction, code: string, reason: string) => {
    const step = params.durableRuns.recordStep({
      runId: params.runId,
      stepIndex: cursor++,
      kind: action.kind,
      title: actionLabel(action).slice(0, 80),
      status: 'skipped',
      durationMs: 0,
      inputSummary: action.reason,
      outputSummary: `Negado (${code}): ${reason}`.slice(0, 360),
      checkpointPayload: {
        tool_kind: action.kind,
        tool_denied: true,
        code,
        reason: reason.slice(0, 500),
      },
    });
    recordedSteps.push(step);
    params.onStep?.(step);
    summaryLines.push(`Ação negada (${code}): ${actionLabel(action)}`);
  };

  for (const action of planned) {
    // Kill Switch Global / contenção: reavaliado a cada ação para conter também
    // quando o switch é ativado no meio do loop autônomo.
    const containment = evaluateContainment({ kind: action.kind });
    if (!containment.allowed) {
      summaryLines.push(containment.detail ?? 'Execução contida pelo Kill Switch Global.');
      break;
    }

    // Barreira 1: allowed_tools (lista fechada) + is_read_only do agente.
    // Vale igualmente para ferramentas nativas, Sandbox e MCP.
    const risk = riskForAction(action, approvedServers);
    const access = evaluateAgentToolAccess(params.agentPolicy, {
      kind: action.kind,
      toolName: action.kind === 'sandbox' ? action.command : action.toolName,
      serverName: action.kind === 'mcp' ? action.serverName : undefined,
      risk,
    });
    if (access.allowed === false) {
      recordDenied(
        action,
        access.code,
        access.reason
      );
      continue;
    }
    if (!gatewayCtx) {
      recordDenied(action, 'policy_missing', 'Contexto do Tool Gateway indisponível.');
      continue;
    }

    try {
      const veto = await params.hooks?.preToolUse?.(action);
      if (veto === false) {
        summaryLines.push(`Ação vetada por hook PreToolUse: ${action.reason}`);
        continue;
      }
    } catch {
      // Hooks nunca devem impedir a execução por falha própria.
    }

    // Barreira 2: Tool Gateway (política por risco + aprovação por ferramenta).
    // A ação vira uma capacidade efêmera; a execução real só acontece se o
    // Gateway autorizar. Escrita/destrutiva sem aprovação retorna
    // `pending_approval` e NÃO executa.
    const capability = registerActionCapability({
      action,
      risk,
      userId: params.userId,
      runId: params.runId,
      store: params.store,
      sandboxRunner: params.sandboxRunner,
      mcpSupervisor: params.mcpSupervisor,
      allowLocalMcpHttp: params.allowLocalMcpHttp,
    });

    const gatewayResult = await invokeCapability({
      capabilityId: capability.id,
      input: actionPayload(action),
      ctx: gatewayCtx,
      approvalId: params.approvalId,
    });

    if (gatewayResult.status === 'pending_approval') {
      const approvalId = gatewayResult.approval?.id || '';
      const step = params.durableRuns.recordStep({
        runId: params.runId,
        stepIndex: cursor++,
        kind: action.kind,
        title: actionLabel(action).slice(0, 80),
        status: 'pending',
        durationMs: gatewayResult.durationMs,
        inputSummary: action.reason,
        outputSummary: `Aprovação humana pendente (${approvalId})`.slice(0, 360),
        checkpointPayload: {
          tool_kind: action.kind,
          risk,
          approval_id: approvalId,
          approval_status: 'pending',
          payload: actionPayload(action),
        },
      });
      recordedSteps.push(step);
      params.onStep?.(step);
      summaryLines.push(`Aprovação pendente para ${actionLabel(action)} (${approvalId}).`);
      // Mantém a capacidade efêmera viva para a execução após a aprovação.
      continue;
    }

    if (gatewayResult.status !== 'executed') {
      unregisterEphemeralCapability(capability.id);
      const denied = gatewayResult.status === 'denied';
      const detail = gatewayResult.error || 'Falha no Tool Gateway.';
      const step = params.durableRuns.recordStep({
        runId: params.runId,
        stepIndex: cursor++,
        kind: action.kind,
        title: actionLabel(action).slice(0, 80),
        status: denied ? 'skipped' : 'failed',
        durationMs: gatewayResult.durationMs,
        inputSummary: action.reason,
        outputSummary: `${denied ? 'Negado' : 'Falhou'}${
          gatewayResult.code ? ` (${gatewayResult.code})` : ''
        }: ${detail}`.slice(0, 360),
        checkpointPayload: {
          tool_kind: action.kind,
          risk,
          code: gatewayResult.code,
          error: detail.slice(0, 500),
        },
      });
      recordedSteps.push(step);
      params.onStep?.(step);
      summaryLines.push(
        `${actionLabel(action)} → ${denied ? 'negado' : 'falhou'}: ${detail.slice(0, 120)}`
      );
      await notifyPostToolUse(action, {
        ok: false,
        summary: detail.slice(0, 220),
        durationMs: gatewayResult.durationMs,
      });
      continue;
    }

    unregisterEphemeralCapability(capability.id);
    executedCount += 1;

    if (action.kind === 'sandbox') {
      const displayCmd = [action.command, ...action.args].join(' ').trim();
      const execRes = gatewayResult.output as SandboxExecutionResult;
      const sess = execRes.session;
      const outputText = (sess.stdout_excerpt || sess.stderr_excerpt || execRes.reason || '(sem saída)').trim();
      const step = params.durableRuns.recordStep({
        runId: params.runId,
        stepIndex: cursor++,
        kind: 'sandbox',
        title: `Sandbox · ${displayCmd.slice(0, 48)}`,
        status: execRes.allowed && sess.status === 'completed' ? 'completed' : 'failed',
        durationMs: sess.duration_ms,
        inputSummary: `${action.reason} (${sess.driver})`,
        outputSummary: outputText.slice(0, 360),
        checkpointPayload: {
          tool_kind: 'sandbox',
          driver: sess.driver,
          command: displayCmd,
          allowed: execRes.allowed,
          exit_code: sess.exit_code,
          stdout_excerpt: sess.stdout_excerpt.slice(0, 1800),
          stderr_excerpt: sess.stderr_excerpt.slice(0, 900),
          sandbox_session_id: sess.id,
        },
      });
      recordedSteps.push(step);
      params.onStep?.(step);

      summaryLines.push(
        `Sandbox (${sess.driver}) \`${displayCmd}\` → ${sess.status} (exit ${sess.exit_code ?? 'bloqueado'})`
      );
      logBlocks.push(
        `=== SANDBOX [${sess.driver}] $ ${displayCmd} (status=${sess.status}, exit=${sess.exit_code ?? 'n/a'}, ${sess.duration_ms}ms) ===\n${outputText}`
      );
      await notifyPostToolUse(action, {
        ok: execRes.allowed && sess.status === 'completed',
        summary: outputText.slice(0, 220),
        durationMs: Math.max(0, Number(sess.duration_ms || 0)),
      });
    } else {
      const server = approvedServers.find((s) => s.id === action.serverId);
      const elapsed = Math.max(1, gatewayResult.durationMs);
      const mcpRes = gatewayResult.output as { output: Record<string, unknown>; summary: string };
      const step = params.durableRuns.recordStep({
        runId: params.runId,
        stepIndex: cursor++,
        kind: 'mcp',
        title: `MCP · ${action.serverName} → ${action.toolName}`,
        status: 'completed',
        durationMs: elapsed,
        inputSummary: `${action.reason} · args=${JSON.stringify(action.args).slice(0, 160)}`,
        outputSummary: mcpRes.summary.slice(0, 360),
        checkpointPayload: {
          tool_kind: 'mcp',
          server_id: action.serverId,
          server_name: action.serverName,
          transport: server?.transport,
          tool_name: action.toolName,
          args: action.args,
          output_excerpt: mcpRes.summary.slice(0, 1800),
        },
      });
      recordedSteps.push(step);
      params.onStep?.(step);

      summaryLines.push(`MCP (${action.serverName}) \`${action.toolName}\` → concluído (${elapsed} ms)`);
      logBlocks.push(
        `=== MCP [${action.serverName} · ${server?.transport || 'mcp'}] ${action.toolName} (${elapsed}ms) ===\n${mcpRes.summary}`
      );
      await notifyPostToolUse(action, {
        ok: true,
        summary: mcpRes.summary.slice(0, 220),
        durationMs: elapsed,
      });
    }
  }

  let savedArtifact: RunArtifactModel | null = null;
  if (logBlocks.length > 0) {
    try {
      const fullLog = logBlocks.join('\n\n');
      savedArtifact = await params.durableRuns.saveArtifact({
        runId: params.runId,
        sessionId: params.sessionId,
        userId: params.userId,
        title: `Log de Ferramentas (${recordedSteps.length} ação${recordedSteps.length === 1 ? '' : 'ões'})`,
        kind: 'log',
        filename: 'tool_execution.log',
        content: fullLog,
        mimeType: 'text/plain; charset=utf-8',
      });
      params.onArtifact?.(savedArtifact);
    } catch {
      savedArtifact = null;
    }
  }

  const evidencePromptBlock =
    logBlocks.length > 0
      ? [
          'Evidências reais obtidas durante esta execução (Sandbox / MCP aprovados):',
          logBlocks.join('\n\n').slice(0, 2600),
          'Incorpore estes resultados reais na sua resposta ao usuário de forma clara e precisa.',
        ].join('\n\n')
      : '';

  return {
    executedCount,
    steps: recordedSteps,
    artifact: savedArtifact,
    evidencePromptBlock,
    summaryLines,
  };
}

/**
 * Calcula métricas tabulares de observabilidade das execuções duráveis do usuário.
 */
export function computeRunObservabilityStats(
  store: LocalSqliteBrainStore,
  userId: string
): RunObservabilityStats {
  const runs = store.listAgentRuns({ user_id: userId, limit: 100 });
  let completed = 0;
  let failed = 0;
  let sandboxSteps = 0;
  let mcpSteps = 0;
  let artifactsCount = 0;
  let totalStepMs = 0;
  let totalSteps = 0;

  for (const run of runs) {
    if (run.status === 'completed') completed += 1;
    else if (run.status === 'failed') failed += 1;

    const steps = store.listAgentRunSteps(run.id);
    for (const s of steps) {
      totalSteps += 1;
      totalStepMs += Math.max(0, Number(s.duration_ms || 0));
      if (s.kind === 'sandbox') sandboxSteps += 1;
      if (s.kind === 'mcp') mcpSteps += 1;
    }
    artifactsCount += store.listRunArtifacts(run.id, userId).length;
  }

  return {
    total_runs: runs.length,
    completed_runs: completed,
    failed_runs: failed,
    recoverable_runs: store.countRecoverableAgentRuns(userId),
    sandbox_steps: sandboxSteps,
    mcp_steps: mcpSteps,
    artifacts_count: artifactsCount,
    avg_step_ms: totalSteps > 0 ? Math.round(totalStepMs / totalSteps) : 0,
  };
}
