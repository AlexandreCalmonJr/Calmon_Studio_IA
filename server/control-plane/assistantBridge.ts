/**
 * Ponte entre o Modo Assistente e o Control Plane + catálogo de agentes.
 *
 * O assistente usa o MESMO `planMultiAgentExecution` e o MESMO `agentsList` do
 * Chat, e executa comandos de Studio pelo Tool Gateway (com política e undo).
 */
import type { Request } from 'express';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { serverState } from '../state/serverState.ts';
import { planMultiAgentExecution, type MultiAgentPlan } from '../../frontend-antigo/services/agents/multiOrchestrator.ts';
import { commandHelp, matchCommands } from './commandRegistry.ts';
import { getCapability } from './capabilities.ts';
import { VALID_STUDIO_MODULE_IDS } from './studioModules.ts';
import { invokeCapability } from './toolGateway.ts';
import { controlPlaneState } from './state.ts';
import {
  claimIdempotencyKey,
  releaseIdempotencyKey,
  stableIdempotencyKey,
} from './idempotency.ts';
import {
  clearPendingIntent,
  getPendingIntent,
  pendingIntentExpired,
  resolvePendingValue,
  setPendingIntent,
  touchPendingIntent,
} from './pendingIntentStore.ts';
import type { CommandDefinition, ToolContext, ToolResult } from './types.ts';

export function buildAssistantOrchestration(prompt: string, assistantName = 'Calmon'): MultiAgentPlan {
  return planMultiAgentExecution(prompt, serverState.agentsList, assistantName);
}

export function summarizeOrchestration(plan: MultiAgentPlan): {
  mode: string;
  summary: string;
  agents: Array<{ role: string; name: string; handle?: string }>;
  steps: string[];
  deliverable: string | null;
} {
  return {
    mode: plan.mode,
    summary: plan.summary,
    agents: plan.invoked_agents.map((agent) => ({
      role: agent.role,
      name: agent.proper_name || agent.name,
      handle: agent.handle,
    })),
    steps: plan.steps,
    deliverable: plan.deliverable,
  };
}

/** Instrução curta anexada ao prompt do assistente para ele "saber" o plano. */
export function orchestrationInstruction(plan: MultiAgentPlan): string {
  const agents = plan.invoked_agents
    .map((agent) => `${agent.proper_name || agent.name} (${agent.role}${agent.handle ? `, ${agent.handle}` : ''})`)
    .join('; ');
  return [
    `Plano multi-agente atual: modo ${plan.mode}.`,
    `Especialistas disponíveis para este pedido: ${agents}.`,
    `Passos sugeridos: ${plan.steps.join(' → ')}.`,
    'Delegue mentalmente ao especialista adequado e deixe claro quem respondeu quando fizer sentido. Não invente que executou ações de estúdio: quem executa é o Control Plane.',
  ].join(' ');
}

export function describeOutput(capabilityId: string, output: any): string {
  switch (capabilityId) {
    case 'studio.navigation.open':
    case 'studio.navigation.focus':
      return `Abrindo ${output?.label || output?.active_module || 'o módulo'}.`;
    case 'studio.navigation.close':
      return output?.closed ? 'Módulo fechado.' : 'Nenhum módulo estava aberto.';
    case 'studio.navigation.back':
      return output?.active_module ? `Voltei para ${output.active_module}.` : 'Voltei ao início do Studio.';
    case 'studio.navigation.list':
      return `Tenho ${output?.modules?.length || 0} módulos disponíveis. Diga "abre" e o nome do módulo.`;
    case 'studio.creative.generate_image':
      return `Job de imagem criado (${output?.job_id}). Vou avisar quando a prévia estiver pronta.`;
    case 'studio.creative.generate_video':
      return `Job de vídeo criado (${output?.job_id}), custo estimado de US$ ${output?.estimated_cost_usd ?? '0'}.`;
    case 'studio.creative.create_spreadsheet':
      return `Planilha "${output?.title}" criada com ${output?.row_count ?? 0} linha(s).`;
    case 'studio.design.apply_tokens':
      return 'Tokens de design aplicados. Se quiser, peço a verificação de contraste.';
    case 'studio.design.check_contrast':
      return `Contraste ${output?.ratio}: ${output?.aa_normal ? 'passa' : 'não passa'} em WCAG AA para texto normal.`;
    case 'studio.agents.create':
      return `Agente ${output?.agent?.proper_name || ''} criado em modo somente leitura. Peça para eu liberar ferramentas quando quiser.`;
    case 'studio.agents.pause':
      return `Agente ${output?.role || ''} pausado.`;
    case 'studio.agents.resume':
      return `Agente ${output?.role || ''} retomado.`;
    case 'studio.agents.update_tools':
      return `Ferramentas de ${output?.role || 'agente'} atualizadas (versão ${output?.version ?? '?'}).`;
    case 'studio.workflows.create':
      return `Fluxo "${output?.workflow?.title || 'novo'}" criado. Diga "roda esse fluxo" para testar.`;
    case 'studio.workflows.run_now':
      return `Fluxo executado: ${output?.run?.summary || 'concluído'}.`;
    case 'studio.knowledge.save_memory':
      return `Salvei "${output?.title || 'a memória'}".`;
    case 'studio.knowledge.search':
      return output?.results?.length
        ? `Encontrei ${output.results.length} resultado(s). O mais relevante: ${output.results[0].title}.`
        : 'Não encontrei nada no conhecimento salvo.';
    case 'studio.media.play':
      return `Tocando ${output?.track || 'mídia'}.`;
    case 'studio.media.pause':
      return 'Reprodução pausada.';
    case 'studio.media.set_voice':
      return `Voz alterada para ${output?.voice}.`;
    case 'studio.media.read_cards':
      return output?.spoken_text || 'Nada para ler.';
    case 'live.open':
      return `Modo Live ativo. Sessão ${output?.session?.id || ''}. Pode falar que eu interrompo quando você começar.`;
    case 'live.close':
      return 'Modo Live encerrado.';
    case 'live.set_mode':
      return `Modo ${output?.session?.mode || 'ajustado'}.`;
    case 'proactivity.snooze':
      return `Sugestões silenciadas até ${output?.snoozed_until || 'o horário definido'}.`;
    case 'studio.governance.pending_approvals':
      return output?.approvals?.length
        ? `Há ${output.approvals.length} aprovação(ões) pendente(s).`
        : 'Nenhuma aprovação pendente.';
    case 'cost.read':
      return `Custo estimado: US$ ${output?.estimatedUsd ?? 0}. Restam US$ ${output?.remainingUsd ?? 0} do orçamento.`;
    case 'metrics.read':
      return `Latência p50 ${output?.p50Ms ?? 0}ms, p95 ${output?.p95Ms ?? 0}ms, ${output?.failures ?? 0} falha(s)${
        output?.budgetExceeded ? `; ${output.budgetExceeded} execução(ões) fora do orçamento.` : '; orçamentos respeitados.'
      }`;
    case 'studio.system.kill_switch':
      return output?.kill_switch_active ? 'Kill switch ativado. Tudo parado.' : 'Kill switch desativado.';
    case 'studio.system.undo':
      return output?.ok ? `Desfeito: ${output?.entry?.label || 'última ação'}.` : `Nada para desfazer (${output?.error || 'ledger vazio'}).`;
    default:
      return `Feito: ${capabilityId}.`;
  }
}

export interface AssistantControlOutcome {
  handled: boolean;
  reply?: string;
  status?: string;
  commandId?: string;
  confidence?: number;
  result?: ToolResult;
  disambiguation?: { questionPt: string; options: string[] };
}

function defaultContext(input: {
  store?: LocalSqliteBrainStore;
  sessionId?: string;
  ctx?: ToolContext;
}): ToolContext {
  if (input.ctx) return input.ctx;
  return {
    requestId: `req_${Date.now().toString(36)}`,
    actor: 'assistant',
    userId: 'anonymous',
    role: 'auditor',
    source: 'chat',
    autonomy: 'read_only',
    scopes: ['studio:read', 'audit:read'],
    sessionId: input.sessionId,
    store: input.store,
  };
}

function completePendingArgs(
  pending: { slot: string; args: Record<string, unknown> },
  value: string
): Record<string, unknown> {
  const args = { ...pending.args };
  if (pending.slot === 'module') {
    args.module_id = value;
  } else {
    args[pending.slot] = value;
  }
  return args;
}

function describeDenial(command: CommandDefinition, error?: string): string {
  const base = String(error || 'bloqueado pela política');
  if (/somente leitura|read_only/i.test(base)) {
    return `Seu perfil está em modo somente leitura, então não posso ${command.title.toLowerCase()}. Peça a um administrador para liberar a escrita.`;
  }
  if (/escopo insuficiente/i.test(base)) {
    return `Falta permissão para ${command.title.toLowerCase()}. Seu perfil não tem o escopo necessário.`;
  }
  if (/kill switch/i.test(base)) {
    return 'O kill switch está ativo, então nenhuma ação pode ser executada. Desative-o com aprovação para continuar.';
  }
  return `Não posso executar ${command.title.toLowerCase()}: ${base}.`;
}

async function executeControlCommand(input: {
  command: CommandDefinition;
  args: Record<string, unknown>;
  confidence: number;
  ctx: ToolContext;
}): Promise<AssistantControlOutcome> {
  const { command, confidence, ctx } = input;
  const args = resolveLatestReferences(input.args);
  const capability = getCapability(command.capabilityId);

  // Idempotência só para escrita: leituras repetidas são inofensivas.
  const dedupeKey =
    capability && capability.risk !== 'read'
      ? stableIdempotencyKey({
          userId: ctx.userId,
          sessionId: ctx.sessionId,
          commandId: command.id,
          args,
        })
      : '';

  if (dedupeKey && !claimIdempotencyKey(dedupeKey)) {
    return {
      handled: true,
      status: 'executed',
      commandId: command.id,
      confidence,
      reply: 'Esse comando já foi executado agora há pouco. Aguarde alguns segundos antes de repetir.',
    };
  }

  const result = await invokeCapability({
    capabilityId: command.capabilityId,
    input: args,
    ctx: { ...ctx, source: ctx.source || 'chat' },
  });

  if (dedupeKey && result.status !== 'executed') {
    releaseIdempotencyKey(dedupeKey);
  }

  if (result.status === 'pending_approval') {
    return {
      handled: true,
      status: result.status,
      commandId: command.id,
      confidence,
      result,
      reply: `Isso exige sua aprovação: ${command.title}. Abra a Central de Aprovações ou diga "o que está pendente".`,
    };
  }

  if (result.status === 'denied') {
    return {
      handled: true,
      status: result.status,
      commandId: command.id,
      confidence,
      result,
      reply: describeDenial(command, result.error),
    };
  }

  if (!result.ok) {
    return {
      handled: true,
      status: result.status,
      commandId: command.id,
      confidence,
      result,
      reply: `Não consegui concluir ${command.title.toLowerCase()}: ${result.error || 'erro inesperado'}.`,
    };
  }

  return {
    handled: true,
    status: result.status,
    commandId: command.id,
    confidence,
    result,
    reply: describeOutput(command.capabilityId, result.output),
  };
}

export async function tryHandleAssistantControlCommand(input: {
  req: Request;
  store?: LocalSqliteBrainStore;
  prompt: string;
  ctx?: ToolContext;
  sessionId?: string;
  /**
   * Só deixa passar comandos de navegação do Studio. Usado quando o Maestro já
   * reservou o turno para abrir um app do desktop (`alexa_app`): nesse caso
   * ainda queremos que "abre o Design Studio" chegue ao Control Plane, mas sem
   * sequestrar "abre o Chrome" para o módulo errado.
   */
  onlyStudioNavigation?: boolean;
}): Promise<AssistantControlOutcome> {
  const ctx = defaultContext(input);
  const sessionId = input.sessionId || ctx.sessionId;
  const pending = getPendingIntent(ctx.userId, sessionId);
  const match = matchCommands(input.prompt)[0];

  if (input.onlyStudioNavigation && match) {
    const commandId = match.command.id;
    const moduleId = String((match.args as { module_id?: unknown })?.module_id || '');
    const isStudioNavigation =
      commandId === 'nav.close' ||
      commandId === 'nav.back' ||
      commandId === 'nav.list' ||
      (commandId === 'nav.open' && VALID_STUDIO_MODULE_IDS.has(moduleId));
    if (!isStudioNavigation && commandId !== 'universal.cancel') {
      return { handled: false };
    }
  }

  if (pending) {
    // "Cancela" sempre encerra a intenção pendente.
    if (match?.command.id === 'universal.cancel') {
      clearPendingIntent(ctx.userId, sessionId);
      return {
        handled: true,
        status: 'executed',
        commandId: match.command.id,
        confidence: match.confidence,
        reply: 'Cancelei o comando pendente. Pode dizer o que precisa.',
      };
    }

    // Um novo comando confiável abandona a intenção antiga e segue normalmente.
    if (match && !match.needsDisambiguation && match.confidence >= 0.75) {
      clearPendingIntent(ctx.userId, sessionId);
    } else {
      const value = resolvePendingValue(pending, input.prompt);
      if (value) {
        clearPendingIntent(ctx.userId, sessionId);
        return executeControlCommand({
          command: {
            id: pending.commandId,
            title: pending.title,
            description: pending.title,
            capabilityId: pending.capabilityId,
            examples: [],
            patterns: [],
          },
          args: completePendingArgs(pending, value),
          confidence: 0.98,
          ctx,
        });
      }

      touchPendingIntent(pending);
      if (pendingIntentExpired(pending)) {
        clearPendingIntent(ctx.userId, sessionId);
        return {
          handled: true,
          status: 'disambiguation',
          commandId: pending.commandId,
          confidence: 0.5,
          reply: 'Não consegui identificar a opção. Diga "cancela" e repita o comando completo.',
        };
      }

      return {
        handled: true,
        status: 'disambiguation',
        commandId: pending.commandId,
        confidence: 0.5,
        disambiguation: { questionPt: pending.questionPt, options: pending.options },
        reply: `${pending.questionPt} ${pending.options.join(', ')}?`,
      };
    }
  }

  if (!match) return { handled: false };

  // Comandos universais que o assistente resolve sem ferramenta.
  if (match.command.id === 'universal.help') {
    const groups = commandHelp();
    const total = groups.reduce((sum, group) => sum + group.commands.length, 0);
    const sample = groups
      .slice(0, 4)
      .flatMap((group) => group.commands.slice(0, 2).map((command) => command.examples[0]))
      .filter(Boolean)
      .slice(0, 6);
    return {
      handled: true,
      status: 'executed',
      commandId: match.command.id,
      confidence: match.confidence,
      reply: `Tenho ${total} comandos. Exemplos: ${sample.join(' · ')}. Diga "ajuda" a qualquer momento.`,
    };
  }

  if (match.command.id === 'universal.cancel') {
    return {
      handled: true,
      status: 'executed',
      commandId: match.command.id,
      confidence: match.confidence,
      reply: 'Nenhuma execução em andamento para cancelar.',
    };
  }

  if (match.command.id === 'universal.repeat') {
    return { handled: false };
  }

  if (match.needsDisambiguation) {
    // Só a navegação tem slot estruturado (módulo); guardamos para a próxima fala.
    if (match.command.id === 'nav.open') {
      setPendingIntent({
        userId: ctx.userId,
        sessionId: sessionId || 'default',
        commandId: match.command.id,
        capabilityId: match.command.capabilityId,
        title: match.command.title,
        slot: 'module',
        args: match.args,
        questionPt: match.disambiguation?.questionPt || 'Qual módulo você quer abrir?',
        options: match.disambiguation?.options || [],
      });
    }
    return {
      handled: true,
      status: 'disambiguation',
      commandId: match.command.id,
      confidence: match.confidence,
      disambiguation: match.disambiguation,
      reply: match.disambiguation?.questionPt || 'Pode especificar melhor?',
    };
  }

  if (!match.command.capabilityId || match.confidence < 0.75) {
    return { handled: false };
  }

  return executeControlCommand({
    command: match.command,
    args: match.args,
    confidence: match.confidence,
    ctx,
  });
}

function resolveLatestReferences(args: Record<string, unknown>): Record<string, unknown> {
  const resolved = { ...args };
  if (resolved.session_id === 'latest') {
    const sessions = Array.from(controlPlaneState.liveSessions.values());
    resolved.session_id = sessions[sessions.length - 1]?.id || '';
  }
  if (resolved.id === 'latest') {
    const first: any = serverState.savedWorkflows[0];
    resolved.id = first?.id || '';
  }
  if (resolved.memory_id === 'latest') {
    const first: any = controlPlaneState.knowledge[0];
    resolved.memory_id = first?.id || '';
  }
  if (resolved.app_id === 'latest') {
    const first = Array.from(serverState.appProjectStore.values())[0];
    resolved.app_id = first?.blueprint.id || '';
  }
  return resolved;
}
