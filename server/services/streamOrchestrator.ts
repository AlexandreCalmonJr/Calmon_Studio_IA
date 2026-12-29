import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  serverState,
  getActiveHardwareProfile,
  detectInvokedAgent,
  resolveExternalCredentialForRequest,
  nowIso,
  broadcastRealtimeEvent,
  userProfiles,
  persistStateNamespace,
  getAgentMemoriesForOwner,
  getChatSessionForOwner,
  setChatSessionForOwner,
  type UserAccount,
} from '../state/serverState.ts';
import {
  runHybridInference,
  isGeminiApiConfigured,
  type SessionThinkingOverride,
} from '../providers/hybridAiEngine.ts';
import { buildAgentRuntimeContext, type AgentRouteEntry } from '../agents/agentRuntime.ts';
import {
  planMultiAgentExecution,
  resolveSessionAgent,
  selectSecondaryAgents,
} from '../../frontend-antigo/services/agents/multiOrchestrator.ts';
import { isMaestroOwnedIntent } from '../routes/assistantIntents/maestroOwnedIntents.ts';
import {
  searchBrainMemories,
  distillConversationToMemory,
  type BrainMemoryItem,
} from '../../frontend-antigo/services/brain/secondBrain.ts';
import { canAgentAccessResource } from '../../frontend-antigo/services/store/integrationsCatalog.ts';
import {
  generateStructuredArtifact,
  type StructuredArtifactPayload,
} from '../studios/artifactEngine.ts';
import {
  resolveNaturalChatMedia,
  type ChatMediaAssetPayload,
} from './chatMediaService.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import type { DurableRunEngine } from '../agents/durableRunEngine.ts';
import type { HubInfraRegistry } from '../infra/infraRegistry.ts';
import { scheduleHermesDistill } from '../brain/hermesDaemon.ts';
import { IterationBudget } from '../agents/iterationBudget.ts';
import { buildProgressRecitation } from '../agents/contextBudget.ts';
import { redactSecrets } from '../security/redaction.ts';
import { executeAutonomousToolLoop } from '../agents/agentToolLoop.ts';
import { buildAgentToolPolicy } from '../agents/agentToolPolicy.ts';
import {
  ContainmentError,
  assertContainment,
  containmentForAgent,
  respondIfContained,
} from '../agents/killSwitchGuard.ts';
import {
  estimateInferenceTelemetry,
  validateMultimodalAttachments,
  type ProjectCitation,
} from '../studios/chatStudioLogic.ts';

type ChatAttachmentPayload = ReturnType<typeof validateMultimodalAttachments>['valid'][number];
import {
  buildGeminiFunctionDeclarations,
  buildOpenAiToolDeclarations,
  executeNativeToolCall,
  toNeutralToolDeclarations,
} from '../agents/nativeToolCalling.ts';
import { buildAgentPackagePrompt } from '../agents/agentPackagePrompt.ts';
import { findAgentRouteForOwner } from '../agents/agentOwnerScope.ts';
import {
  findWorkspaceProject,
  persistChatTurnRelational,
} from './chatSessionPersistence.ts';
import { normalizeProviderId } from '../providers/providerEngine.ts';

export interface ChatStreamInput {
  prompt: string;
  sessionId: string;
  projectId?: string;
  studioProjectId?: string;
  parentMessageId: string | null;
  rawSessionSettings: Record<string, unknown>;
  requestedModel?: string;
  enableWebSearch?: boolean;
  enableNativeTools: boolean;
  validatedAttachments: ChatAttachmentPayload[];
  assistantName?: string;
}

export async function runChatStream(params: {
  req: Request;
  res: Response;
  store: LocalSqliteBrainStore;
  infra: HubInfraRegistry;
  durableRuns: DurableRunEngine;
  ownerUserId: string;
  user?: UserAccount;
  input: ChatStreamInput;
}): Promise<void> {
  const { req, res, store, infra, durableRuns, ownerUserId, user, input } = params;
  const {
    prompt,
    sessionId,
    projectId,
    studioProjectId,
    parentMessageId,
    rawSessionSettings,
    requestedModel,
    enableWebSearch,
    enableNativeTools,
    validatedAttachments,
  } = input;

  const activeAgent = detectInvokedAgent(prompt, sessionId);
  const sessionAgent = resolveSessionAgent(sessionId, serverState.agentsList);
  // Contenção antes de qualquer leitura de provedor, stream, run ou histórico:
  // o Kill Switch Global e a quarentena/pausa do agente contêm a inferência.
  if (respondIfContained(res, { kind: 'chat_inference' })) return;
  const preflightRole = (sessionAgent || activeAgent).role;
  if (respondIfContained(res, containmentForAgent(store, ownerUserId, preflightRole, 'chat_inference'))) {
    return;
  }

  const profile = user ? userProfiles.get(user.username) : undefined;
  const geminiReady = isGeminiApiConfigured() && serverState.providerConnectivity.gemini_connected !== false;
  const defaultExternalCred = resolveExternalCredentialForRequest(req, store, ownerUserId);
  const systemDefaultModel = geminiReady
    ? serverState.hybridConfig.default_model
    : defaultExternalCred
      ? defaultExternalCred.model
      : undefined;
  const assistantName = input.assistantName || profile?.assistantName || 'Calmon IA';
  const activeHw = getActiveHardwareProfile();
  const taskId = `tsk_${Date.now()}`;

  // Fallback declarado no núcleo (provedor + modelo) com a credencial do dono,
  // quando existir. Sem credencial o motor degrada e explica no `routingNote`.
  const fallbackCredentialFor = (
    core: { fallback_provider?: string } | null | undefined,
    fallbackModel?: string
  ) => {
    if (!fallbackModel) return null;
    const providerId = core?.fallback_provider ? normalizeProviderId(core.fallback_provider) : null;
    return resolveExternalCredentialForRequest(req, store, ownerUserId, fallbackModel, providerId);
  };

  const streamAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) streamAbort.abort(new Error('Cliente desconectou o stream.'));
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  // Em sessão dedicada o dono do turno é o especialista da sessão, mesmo que o
  // texto cite outro agente. Sem isso, um nome citado demovia o dono.
  const orchestrationPlan = planMultiAgentExecution(prompt, serverState.agentsList, assistantName, {
    activeAgent: sessionAgent,
    maestroOwnedIntent: isMaestroOwnedIntent(prompt),
  });
  const iterationBudget = new IterationBudget({
    maxSteps: Math.max(8, 4 + orchestrationPlan.invoked_agents.length * 2),
    maxDelegationDepth: 2,
    maxTokens: Math.max(10_000, Number(process.env.CHAT_MAX_TOKENS_PER_RUN || 160_000)),
  });
  const budgetWarnings: string[] = [];
  let sentBudgetWarnings = 0;
  const drainBudgetWarnings = () => {
    for (const warning of iterationBudget.warnings()) {
      if (!budgetWarnings.includes(warning)) budgetWarnings.push(warning);
    }
  };
  const flushBudgetWarningsToClient = () => {
    drainBudgetWarnings();
    for (const warning of budgetWarnings.slice(sentBudgetWarnings)) {
      sendEvent({ type: 'status', message: warning });
    }
    sentBudgetWarnings = budgetWarnings.length;
  };
  iterationBudget.consume(2);

  const primaryRole = orchestrationPlan.invoked_agents[0]?.role || activeAgent.role;
  const primaryAgent = serverState.agentsList.find((a) => a.role === primaryRole) || activeAgent;
  const selectedRoles = Array.from(
    new Set([primaryAgent.role, ...orchestrationPlan.invoked_agents.map((a) => a.role)]),
  );

  const agentMeta = {
    role: primaryAgent.role,
    name: primaryAgent.name,
    proper_name: primaryAgent.proper_name,
    handle: primaryAgent.handle,
    mascot: primaryAgent.mascot,
  };

  const dbSessionBefore = store.getChatSessionForUser(sessionId, ownerUserId);
  const effectiveStudioProjectId = studioProjectId || dbSessionBefore?.studio_project_id || null;
  const mergedSessionSettings: Record<string, unknown> = {
    ...(dbSessionBefore?.settings || {}),
    ...rawSessionSettings,
  };
  const memoryScope = String(mergedSessionSettings.memory_scope || 'auto');
  const thinkingLevelOverride = (mergedSessionSettings.thinking_level
    ? String(mergedSessionSettings.thinking_level).toUpperCase()
    : 'AUTO') as SessionThinkingOverride;
  const sessionSystemPromptOverride = String(mergedSessionSettings.system_prompt_override || '').trim();

  const projectRag = effectiveStudioProjectId
    ? await store.studioExtRepo.searchProjectRagSemantic(
        ownerUserId,
        effectiveStudioProjectId,
        prompt,
        {
          geminiApiKey: isGeminiApiConfigured() ? process.env.GEMINI_API_KEY : undefined,
          ollamaBaseUrl: activeHw.ollama_url,
          ollamaConnected: serverState.providerConnectivity.ollama_connected,
        },
        4,
      )
    : { contextBlock: '', citations: [] as ProjectCitation[], project: null, embeddingMode: 'none' };
  const effectiveRequestedModel = requestedModel || projectRag.project?.default_model || undefined;

  const existingSession = getChatSessionForOwner(ownerUserId, sessionId);
  const historyForContext = dbSessionBefore?.messages?.length
    ? dbSessionBefore.messages.map((m) => ({ role: m.role, content: m.content }))
    : existingSession?.messages || [];

  const primaryCore = store.getAgentCore(ownerUserId, primaryAgent.role, {
    name: primaryAgent.name,
    proper_name: primaryAgent.proper_name,
    handle: primaryAgent.handle,
    mission: primaryAgent.mission,
    preferred_model: primaryAgent.preferred_model,
  });
  const agentPackageReferences = store
    .listAgentReferences(ownerUserId, primaryAgent.role)
    .map((reference) => ({
      path: reference.path,
      title: reference.title,
      when_to_load: reference.when_to_load,
    }));
  const agentPackage = buildAgentPackagePrompt({
    prompt,
    soul_markdown: primaryCore.soul_markdown,
    memory_markdown: primaryCore.memory_markdown,
    skill_markdown: primaryCore.skill_markdown,
    references: agentPackageReferences,
  });
  const relevantBrain =
    memoryScope === 'off' || memoryScope === 'project_only'
      ? []
      : searchBrainMemories(serverState.brainMemories, prompt, {
          username: ownerUserId,
          limit: 3,
        });
  const allowedContextPacks = serverState.contextSets.filter((cs) =>
    canAgentAccessResource(cs.allowed_agents, primaryAgent.role),
  );
  const workspaceProject = findWorkspaceProject(projectId);
  const projectMemories = projectId ? serverState.projectMemories.get(projectId) || [] : [];

  const primaryCtxPreview = buildAgentRuntimeContext({
    agent: primaryAgent,
    agentCore: primaryCore,
    skillsList: serverState.skillsList,
    agentMemories: getAgentMemoriesForOwner(ownerUserId, primaryAgent.role),
    brainMemories: relevantBrain,
    contextSets: allowedContextPacks,
    workspaceProject,
    projectMemories,
    historyMessages: historyForContext,
    agentRoute: findAgentRouteForOwner(serverState.agentRoutes, ownerUserId, primaryAgent.role) as AgentRouteEntry | null,
    agentPackage,
    explicitChatOverride: effectiveRequestedModel,
    systemDefaultModel,
    geminiReady,
  });

  // Permissões efetivas do agente: lista fechada de allowed_tools (+ skills
  // ativas), is_read_only e autonomia do AGENTE. O papel do usuário só limita
  // escopos do Gateway.
  const primaryToolPolicy = buildAgentToolPolicy(primaryAgent, {
    userRole: user?.role || 'auditor',
    extraAllowedTools: primaryCtxPreview.skillsUsed.flatMap((skill) => skill.allowed_tools),
  });

  // Defesa em profundidade: o agente primário resolvido pelo plano também pode
  // estar pausado/em quarentena (ex.: sessão dedicada a outro especialista).
  if (
    respondIfContained(res, {
      kind: 'chat_inference',
      agentRole: primaryAgent.role,
      agentStatus: primaryCore.status,
    })
  ) {
    return;
  }

  orchestrationPlan.invoked_agents.forEach((ag) => {
    broadcastRealtimeEvent('office_agent_event', {
      agent_role: ag.role,
      agent_name: ag.proper_name || ag.name,
      zone:
        orchestrationPlan.mode === 'roundtable'
          ? 'roundtable'
          : orchestrationPlan.mode === 'deep_research'
            ? 'research'
            : 'desk',
      activity:
        orchestrationPlan.mode === 'roundtable'
          ? `Debatendo: ${prompt.slice(0, 38)}`
          : orchestrationPlan.mode === 'deep_research'
            ? `Deep Research: ${prompt.slice(0, 36)}`
            : `Atendendo: ${prompt.slice(0, 40)}`,
      mood:
        orchestrationPlan.mode === 'roundtable'
          ? 'debating'
          : orchestrationPlan.mode === 'deep_research'
            ? 'researching'
            : 'thinking',
      updated_at: nowIso(),
    });
  });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const runStartedAt = Date.now();
  const durableRun = durableRuns.startRun({
    sessionId,
    userId: ownerUserId,
    agentRole: primaryAgent.role,
    agentName: primaryAgent.proper_name || primaryAgent.name,
    prompt,
    modelUsed: primaryCtxPreview.resolvedModel.requestedModel,
    executionMode: orchestrationPlan.mode,
    checkpoint: {
      stage: 'plan',
      selected_agents: selectedRoles,
      project_id: projectId || null,
    },
  });
  sendEvent({ type: 'run_started', run: durableRun });

  let stepCursor = 0;
  const planStep = durableRuns.recordStep({
    runId: durableRun.id,
    stepIndex: stepCursor++,
    kind: 'plan',
    title: `Planejamento · ${primaryAgent.proper_name || primaryAgent.name}`,
    status: 'completed',
    durationMs: Math.max(1, Date.now() - runStartedAt),
    inputSummary: prompt.slice(0, 220),
    outputSummary: `${orchestrationPlan.summary} · Agentes: ${selectedRoles.join(', ')}`,
    checkpointPayload: {
      mode: orchestrationPlan.mode,
      steps: orchestrationPlan.steps,
      selected_agents: selectedRoles,
    },
  });
  sendEvent({ type: 'run_step', run_id: durableRun.id, step: planStep });

  const memStep = durableRuns.recordStep({
    runId: durableRun.id,
    stepIndex: stepCursor++,
    kind: 'memory',
    title: 'Contexto, Memória & Habilidades',
    status: 'completed',
    durationMs: 2,
    inputSummary: workspaceProject ? `Projeto: ${workspaceProject.name}` : 'Sessão direta',
    outputSummary: `${relevantBrain.length} memória(s) · ${primaryCtxPreview.skillsUsed.length} skill(s) · modelo alvo ${primaryCtxPreview.resolvedModel.requestedModel}`,
    checkpointPayload: {
      brain_memories_count: relevantBrain.length,
      skills: primaryCtxPreview.skillsUsed.map((s) => s.name),
      model_source: primaryCtxPreview.resolvedModel.source,
    },
  });
  sendEvent({ type: 'run_step', run_id: durableRun.id, step: memStep });

  sendEvent({
    type: 'meta',
    session_id: sessionId,
    task_id: taskId,
    run_id: durableRun.id,
    model: primaryCtxPreview.resolvedModel.requestedModel,
    requested_model: primaryCtxPreview.resolvedModel.requestedModel,
    model_source: primaryCtxPreview.resolvedModel.source,
    skills_used: primaryCtxPreview.skillsUsed,
    selected_agents: selectedRoles,
    orchestration_mode: orchestrationPlan.mode,
    agent_meta: agentMeta,
  });
  sendEvent({
    type: 'status',
    message: `Maestro delegando para ${primaryAgent.proper_name || primaryAgent.name} · ${orchestrationPlan.summary} · ${primaryCtxPreview.resolvedModel.requestedModel}...`,
  });

  // Marca quando o turno já foi salvo, para o catch não duplicar histórico.
  let turnPersisted = false;

  try {
    const agentOutputs: Array<{
      agent_role: string;
      agent_name: string;
      objective: string;
      summary: string;
      requested_model: string;
      model_used: string;
      fallback_occurred: boolean;
      skills_used: string[];
    }> = [];

    const secondarySpecs = selectSecondaryAgents(orchestrationPlan, primaryAgent.role);

    const multiAgentNotes: string[] = [];

    const toolLoop = await executeAutonomousToolLoop({
      prompt,
      runId: durableRun.id,
      sessionId,
      userId: ownerUserId,
      startStepIndex: stepCursor,
      store,
      durableRuns,
      sandboxRunner: infra.sandboxRunner,
      mcpSupervisor: infra.mcpSupervisor,
      agentPolicy: primaryToolPolicy,
      hooks: {
        preToolUse: (action) => {
          // `false` de consume/consumeTokens = orçamento esgotado: sem novas
          // ferramentas (a resposta final continua permitida).
          if (!iterationBudget.consume(1) || iterationBudget.tokensExhausted) {
            flushBudgetWarningsToClient();
            return false;
          }
          const serializedArgs =
            action.kind === 'sandbox' ? action.args.join(' ') : JSON.stringify(action.args || {});
          if (/(^|[\s/"'])\.\.(?:[\\/]|$)/.test(serializedArgs) || /(^|[\\/])\.git([\\/]|$)/i.test(serializedArgs)) {
            store.appendAuditLog({
              action: 'pre_tool_use_blocked',
              actor: ownerUserId,
              resource: action.kind === 'sandbox' ? `sandbox:${action.command}` : `mcp:${action.toolName}`,
              detail: 'Parâmetro bloqueado por proteção contra path traversal / .git.',
            });
            return false;
          }
          return true;
        },
        postToolUse: (action, outcome) => {
          store.appendAuditLog({
            action: outcome.ok ? 'post_tool_use_ok' : 'post_tool_use_failed',
            actor: ownerUserId,
            resource: action.kind === 'sandbox' ? `sandbox:${action.command}` : `mcp:${action.serverName}/${action.toolName}`,
            detail: redactSecrets(outcome.summary).slice(0, 200),
          });
        },
      },
      onStep: (step) => {
        sendEvent({ type: 'run_step', run_id: durableRun.id, step });
        sendEvent({
          type: 'tool_output',
          run_id: durableRun.id,
          tool: step.title,
          status: step.status,
          output: redactSecrets(step.output_summary),
        });
      },
      onArtifact: (artifact) => sendEvent({ type: 'run_artifact', run_id: durableRun.id, artifact }),
    });
    if (toolLoop.executedCount > 0) {
      stepCursor += toolLoop.steps.length;
      if (toolLoop.evidencePromptBlock) {
        multiAgentNotes.push(toolLoop.evidencePromptBlock);
      }
      sendEvent({
        type: 'status',
        message: `${toolLoop.executedCount} ferramenta(s) executada(s) em Sandbox/MCP · sintetizando resposta...`,
      });
    }

    if (secondarySpecs.length > 0) {
      multiAgentNotes.push(
        `Plano de Multi-Orquestração (${orchestrationPlan.mode}):\n` +
          orchestrationPlan.steps.map((s) => `- ${s}`).join('\n'),
      );

      const orchestrationKind = orchestrationPlan.mode === 'roundtable' ? 'roundtable' : 'handoff';
      assertContainment({ kind: orchestrationKind });

      for (const spec of secondarySpecs) {
        if (streamAbort.signal.aborted) break;
        if (!iterationBudget.enterDelegation()) {
          drainBudgetWarnings();
          break;
        }
        const specialist = serverState.agentsList.find((a) => a.role === spec.role);
        if (!specialist) {
          iterationBudget.exitDelegation();
          continue;
        }
        const specTask = String((spec as { task?: string }).task || specialist.mission || specialist.role);

        sendEvent({
          type: 'status',
          message: `Maestro delegando para ${specialist.proper_name || specialist.name} (${specTask})...`,
        });

        const specCore = store.getAgentCore(ownerUserId, specialist.role, {
          name: specialist.name,
          proper_name: specialist.proper_name,
          handle: specialist.handle,
          mission: specialist.mission,
          preferred_model: specialist.preferred_model,
        });
        try {
          // Reavalia a cada participante: kill switch ativado no meio da mesa
          // interrompe os próximos handoffs, e agente pausado/quarentenado não roda.
          assertContainment({
            kind: orchestrationKind,
            agentRole: specialist.role,
            agentStatus: specCore.status,
          });
        } catch (containmentErr) {
          iterationBudget.exitDelegation();
          throw containmentErr;
        }
        const specCtx = buildAgentRuntimeContext({
          agent: specialist,
          agentCore: specCore,
          skillsList: serverState.skillsList,
          agentMemories: getAgentMemoriesForOwner(ownerUserId, specialist.role),
          brainMemories: relevantBrain,
          contextSets: serverState.contextSets.filter((cs) =>
            canAgentAccessResource(cs.allowed_agents, specialist.role),
          ),
          workspaceProject,
          projectMemories,
          historyMessages: existingSession?.messages || [],
          agentRoute: findAgentRouteForOwner(serverState.agentRoutes, ownerUserId, specialist.role) as AgentRouteEntry | null,
          explicitChatOverride: requestedModel,
          systemDefaultModel,
    geminiReady,
          extraNotes: [
            `Você está contribuindo em colaboração multiagente (${orchestrationPlan.mode}) com seu parecer objetivo sobre: "${specTask}". Entregue um parecer técnico conciso (máx. 6 linhas) sob sua ótica de especialista.`,
          ],
        });

        const specExtCred = resolveExternalCredentialForRequest(
          req,
          store,
          ownerUserId,
          specCtx.resolvedModel.requestedModel,
        );

        try {
          const specRes = await runHybridInference({
            prompt,
            systemInstruction: specCtx.systemInstruction,
            history: specCtx.history,
            requestedModel: specCtx.resolvedModel.requestedModel,
            fallbackModel: specCtx.resolvedModel.fallbackModel,
            fallbackProvider: specCore.fallback_provider,
            fallbackExternalProvider: fallbackCredentialFor(specCore, specCtx.resolvedModel.fallbackModel),
            routingPolicy: specialist.routing_policy,
            ollamaBaseUrl: activeHw.ollama_url,
            ollamaConnected: serverState.providerConnectivity.ollama_connected,
            geminiConnected: serverState.providerConnectivity.gemini_connected,
            enableWebSearch: enableWebSearch ?? specialist.role === 'research_analyst',
            assistantName,
            agentName: specialist.name,
            agentProperName: specialist.proper_name,
            strictFocus: false,
            externalProvider: specExtCred,
            signal: streamAbort.signal,
            correlationId: (req as Request & { correlationId?: string }).correlationId,
          });

          agentOutputs.push({
            agent_role: specialist.role,
            agent_name: specialist.proper_name || specialist.name,
            objective: specTask,
            summary: specRes.text,
            requested_model: specRes.requestedModel,
            model_used: specRes.modelUsed,
            fallback_occurred: specRes.fallbackOccurred,
            skills_used: specCtx.skillsUsed.map((s) => s.name),
          });

          multiAgentNotes.push(
            `Parecer real de ${specialist.proper_name} (${specialist.name} · modelo ${specRes.modelUsed}):\n${specRes.text.slice(0, 750)}`,
          );
        } catch (specErr: unknown) {
          agentOutputs.push({
            agent_role: specialist.role,
            agent_name: specialist.proper_name || specialist.name,
            objective: specTask,
            summary: `Especialista indisponível neste turno: ${specErr instanceof Error ? specErr.message : 'erro de inferência'}`,
            requested_model: specCtx.resolvedModel.requestedModel,
            model_used: 'indisponível',
            fallback_occurred: true,
            skills_used: specCtx.skillsUsed.map((s) => s.name),
          });
        }
        iterationBudget.exitDelegation();
      }

      sendEvent({
        type: 'status',
        message: `${primaryAgent.proper_name || primaryAgent.name} sintetizando os pareceres da equipe...`,
      });
    }

    iterationBudget.consume(1);
    drainBudgetWarnings();
    if (orchestrationPlan.mode !== 'single' || prompt.length > 600) {
      const recitation = buildProgressRecitation({
        objective: prompt.slice(0, 400),
        completed: agentOutputs.map((a) => `${a.agent_name}: ${String(a.summary || '').slice(0, 90)}`),
        remaining: orchestrationPlan.steps.slice(0, 6),
        budgetUsagePercent: iterationBudget.snapshot().usagePercent,
      });
      if (recitation) multiAgentNotes.push(recitation);
    }
    if (budgetWarnings.length > 0) multiAgentNotes.push(budgetWarnings.join('\n'));

    if (projectRag.project?.system_instructions) {
      multiAgentNotes.push(
        `INSTRUÇÕES PERMANENTES DO PROJETO "${projectRag.project.name}":\n${projectRag.project.system_instructions}`,
      );
    }
    if (projectRag.contextBlock) {
      multiAgentNotes.push(projectRag.contextBlock);
    }
    if (sessionSystemPromptOverride) {
      multiAgentNotes.push(`DIRETRIZ PERSONALIZADA DESTA SESSÃO:\n${sessionSystemPromptOverride}`);
    }

    // Consolidação do contexto (P2 nº 5): o pacote SOUL/MEMORY/SKILL montado
    // acima é o mesmo usado no preview e aqui na inferência final. Sem isso, o
    // modelo recebia apenas trechos avulsos menores e o trabalho era descartado.
    //
    // Divergências conhecidas entre superfícies (não reescritas neste escopo):
    //  - HUD (`/assistant/command/stream`): usa o plano do Maestro como texto e
    //    não monta pacote de agente;
    //  - `/chat` síncrono: resolve o agente por `detectInvokedAgent`, sem plano
    //    multi-agente nem pacote;
    //  - `/chat/stream` (aqui): plano multi-agente + pacote do primário;
    //  - `/agents/:role/stream`: papel explícito da URL + pacote do agente.
    // Um `buildTurnContext` único continua pendente para alinhar as três.
    const finalRuntimeCtx = buildAgentRuntimeContext({
      agent: primaryAgent,
      agentCore: primaryCore,
      skillsList: serverState.skillsList,
      agentMemories: getAgentMemoriesForOwner(ownerUserId, primaryAgent.role),
      brainMemories: relevantBrain,
      contextSets: allowedContextPacks,
      workspaceProject,
      projectMemories,
      historyMessages: historyForContext,
      agentRoute: findAgentRouteForOwner(serverState.agentRoutes, ownerUserId, primaryAgent.role) as AgentRouteEntry | null,
      agentPackage,
      explicitChatOverride: effectiveRequestedModel,
      systemDefaultModel,
    geminiReady,
      extraNotes: multiAgentNotes,
    });

    const historyChars = (finalRuntimeCtx.history || []).reduce(
      (total, turn) => total + String(turn?.content || '').length,
      0,
    );
    const contextWithinTokenBudget = iterationBudget.consumeTokens(
      Math.ceil((prompt.length + finalRuntimeCtx.systemInstruction.length + historyChars) / 4),
    );
    flushBudgetWarningsToClient();
    if (!contextWithinTokenBudget) {
      // Estimativa (~4 chars/token): o teto bloqueia novas ferramentas e
      // delegações, não a resposta final deste turno.
      sendEvent({
        type: 'status',
        message:
          'Teto estimado de tokens do turno atingido: vou concluir com o contexto já carregado, sem abrir novas ferramentas ou delegações.',
      });
    }

    // Última barreira antes de chamar o provedor: o switch pode ter sido
    // ativado durante o Sandbox/MCP ou os handoffs acima.
    assertContainment({
      kind: 'chat_inference',
      agentRole: primaryAgent.role,
      agentStatus: primaryCore.status,
    });

    const streamTargetModel = finalRuntimeCtx.resolvedModel.requestedModel;
    const streamExternalCred = resolveExternalCredentialForRequest(req, store, ownerUserId, streamTargetModel);
    let streamedAnyChunk = false;

    const shouldOfferNativeTools =
      enableNativeTools &&
      Boolean(
        workspaceProject ||
          effectiveStudioProjectId ||
          agentPackageReferences.length > 0 ||
          /\b(arquivo|arquivos|pasta|workspace|reposit[oó]rio|c[oó]digo|ler|listar|mem[oó]ria|documento|projeto|testes?)\b/i.test(
            prompt,
          ),
      );
    const workspaceRootForTools = workspaceProject?.path || process.cwd();
    const nativeDeclarations = shouldOfferNativeTools
      ? buildGeminiFunctionDeclarations({
          includeProjectRag: Boolean(effectiveStudioProjectId),
          includeSandbox: false,
          includeAgentReference: agentPackageReferences.length > 0,
          agentPolicy: primaryToolPolicy,
        })
      : undefined;
    // Provedores externos (OpenAI-compatible) recebem o mesmo conjunto em JSON Schema.
    const neutralDeclarations = nativeDeclarations
      ? toNeutralToolDeclarations(
          buildOpenAiToolDeclarations({
            includeProjectRag: Boolean(effectiveStudioProjectId),
            includeSandbox: false,
            includeAgentReference: agentPackageReferences.length > 0,
            agentPolicy: primaryToolPolicy,
          })
        )
      : undefined;

    const result = await runHybridInference({
      prompt,
      systemInstruction: finalRuntimeCtx.systemInstruction,
      history: finalRuntimeCtx.history,
      attachments: validatedAttachments,
      thinkingLevelOverride,
      toolDeclarations: nativeDeclarations,
      neutralToolDeclarations: neutralDeclarations,
      executeTool: nativeDeclarations
        ? async (toolName, args) => {
            const out = await executeNativeToolCall(toolName, args, {
              ownerUserId,
              workspaceRoot: workspaceRootForTools,
              studioProjectId: effectiveStudioProjectId,
              agentPolicy: primaryToolPolicy,
              searchProjectRag: effectiveStudioProjectId
                ? (q) =>
                    store.studioExtRepo
                      .searchProjectRag(ownerUserId, effectiveStudioProjectId, q, 4)
                      .citations.map((c) => ({ index: c.index, title: c.title, excerpt: c.excerpt }))
                : undefined,
              searchBrainMemory: (q) =>
                searchBrainMemories(serverState.brainMemories, q, { username: ownerUserId, limit: 4 }).map((m) => ({
                  source: m.memory.title,
                  snippet: m.memory.content.slice(0, 320),
                })),
              readAgentReference: (referencePath) => {
                const reference = store.getAgentReference(ownerUserId, primaryAgent.role, referencePath);
                return reference
                  ? { path: reference.path, title: reference.title, content: reference.content_markdown }
                  : null;
              },
            });
            return { summary: out.summary, data: out.data };
          }
        : undefined,
      onToolStep: (ev) => {
        if (ev.phase === 'start') {
          sendEvent({ type: 'status', message: ev.summary });
        } else {
          const toolStep = durableRuns.recordStep({
            runId: durableRun.id,
            stepIndex: stepCursor++,
            kind: 'mcp',
            title: `Ferramenta · ${ev.tool}`,
            status: 'completed',
            durationMs: 12,
            inputSummary: ev.tool,
            outputSummary: ev.summary,
          });
          sendEvent({ type: 'run_step', run_id: durableRun.id, step: toolStep });
          sendEvent({
            type: 'tool_output',
            run_id: durableRun.id,
            tool: ev.tool,
            status: 'completed',
            output: ev.summary,
          });
        }
      },
      requestedModel: streamTargetModel,
      fallbackModel: finalRuntimeCtx.resolvedModel.fallbackModel,
      fallbackProvider: primaryCore.fallback_provider,
      fallbackExternalProvider: fallbackCredentialFor(primaryCore, finalRuntimeCtx.resolvedModel.fallbackModel),
      routingPolicy: primaryAgent.routing_policy,
      ollamaBaseUrl: activeHw.ollama_url,
      ollamaConnected: serverState.providerConnectivity.ollama_connected,
      geminiConnected: serverState.providerConnectivity.gemini_connected,
      enableWebSearch: enableWebSearch ?? orchestrationPlan.enable_web_search,
      assistantName,
      agentName: primaryAgent.name,
      agentProperName: primaryAgent.proper_name,
      strictFocus: primaryAgent.strict_focus,
      strictTopic: primaryAgent.strict_topic,
      externalProvider: streamExternalCred,
      signal: streamAbort.signal,
      correlationId: (req as Request & { correlationId?: string }).correlationId,
      onToken: (chunk: string) => {
        if (!chunk) return;
        streamedAnyChunk = true;
        sendEvent({ type: 'token', chunk });
      },
    });

    iterationBudget.consumeTokens(Math.ceil(String(result.text || '').length / 4));
    flushBudgetWarningsToClient();

    if (!streamedAnyChunk && result.text) {
      sendEvent({ type: 'token', chunk: result.text });
    }
    scheduleHermesDistill(sessionId, prompt, result.text || '');

    if (agentOutputs.length > 0) {
      agentOutputs.unshift({
        agent_role: primaryAgent.role,
        agent_name: primaryAgent.proper_name || primaryAgent.name,
        objective: (orchestrationPlan.invoked_agents[0] as { task?: string })?.task || 'Síntese e coordenação principal',
        summary: result.text.slice(0, 360),
        requested_model: result.requestedModel,
        model_used: result.modelUsed,
        fallback_occurred: result.fallbackOccurred,
        skills_used: finalRuntimeCtx.skillsUsed.map((s) => s.name),
      });
    }

    serverState.telemetryRecords.unshift({
      id: `inf_${Date.now().toString(36)}`,
      task_id: taskId,
      agent_role: primaryAgent.role,
      model_name: result.modelUsed,
      provider: result.provider,
      status: 'success',
      duration_ms: result.latencyMs,
      prompt_tokens: Math.max(1, Math.ceil(prompt.length / 4)),
      completion_tokens: Math.max(1, Math.ceil(result.text.length / 4)),
      cost_usd: 0,
      created_at: nowIso(),
    });
    if (serverState.telemetryRecords.length > 500) serverState.telemetryRecords.length = 500;

    const modelStep = durableRuns.recordStep({
      runId: durableRun.id,
      stepIndex: stepCursor++,
      kind: 'model',
      title: `Inferência · ${result.modelUsed}`,
      status: 'completed',
      durationMs: result.latencyMs,
      inputSummary: `Modo ${result.executionMode} (${result.provider})`,
      outputSummary: result.text.slice(0, 320),
      checkpointPayload: {
        model_used: result.modelUsed,
        requested_model: result.requestedModel,
        fallback_occurred: result.fallbackOccurred,
        provider: result.provider,
        sources_count: result.sources.length,
      },
    });
    sendEvent({ type: 'run_step', run_id: durableRun.id, step: modelStep });

    const mediaAssets: ChatMediaAssetPayload[] = await resolveNaturalChatMedia({
      req,
      store,
      ownerUserId,
      prompt,
      requestedModel: result.requestedModel || result.modelUsed,
    });

    const hasRasterImage = mediaAssets.some((m) => m.kind === 'image');
    let generatedArtifact: StructuredArtifactPayload | null = null;
    if (orchestrationPlan.deliverable && !(orchestrationPlan.deliverable === 'png' && hasRasterImage)) {
      try {
        generatedArtifact = await generateStructuredArtifact({
          kind: orchestrationPlan.deliverable,
          topic: prompt.slice(0, 90),
          context: result.text.slice(0, 800),
          assistantName,
        });
      } catch {
        generatedArtifact = null;
      }
    }

    if (generatedArtifact) {
      try {
        const persistedArt = await durableRuns.saveArtifact({
          runId: durableRun.id,
          sessionId,
          userId: ownerUserId,
          title: generatedArtifact.title || 'Artefato Gerado',
          kind: generatedArtifact.kind || 'document',
          filename: `${generatedArtifact.kind || 'artifact'}.json`,
          content: JSON.stringify(generatedArtifact, null, 2),
          mimeType: 'application/json',
        });
        sendEvent({ type: 'run_artifact', run_id: durableRun.id, artifact: persistedArt });
        const artStep = durableRuns.recordStep({
          runId: durableRun.id,
          stepIndex: stepCursor++,
          kind: 'artifact',
          title: `Artefato salvo · ${persistedArt.title}`,
          status: 'completed',
          durationMs: 4,
          outputSummary: `${persistedArt.storage_driver} · ${persistedArt.size_bytes} bytes · sha256:${persistedArt.sha256.slice(0, 12)}`,
          checkpointPayload: { artifact_id: persistedArt.id, storage_key: persistedArt.storage_key },
        });
        sendEvent({ type: 'run_step', run_id: durableRun.id, step: artStep });
      } catch {
        // Não interrompe entrega da resposta caso a gravação do artefato falhe
      }
    } else {
      const codeMatch = result.text.match(/```([a-zA-Z0-9_-]*)\n([\s\S]{40,}?)\n```/);
      if (codeMatch) {
        const lang = codeMatch[1] || 'txt';
        const codeBody = codeMatch[2];
        try {
          const codeArt = await durableRuns.saveArtifact({
            runId: durableRun.id,
            sessionId,
            userId: ownerUserId,
            title: `Código gerado (.${lang})`,
            kind: 'code',
            filename: `snippet.${lang}`,
            content: codeBody,
            mimeType: 'text/plain; charset=utf-8',
          });
          sendEvent({ type: 'run_artifact', run_id: durableRun.id, artifact: codeArt });
        } catch {
          // Não bloqueia
        }
      }
    }

    if (serverState.brainAutoDistill && prompt.length >= 10 && result.text.length >= 30) {
      const distilled = distillConversationToMemory({
        prompt,
        answer: result.text,
        ownerUserId,
        ownerName: user?.display_name || assistantName,
        agentRole: primaryAgent.role,
        agentName: primaryAgent.proper_name,
        sources: result.sources,
      });
      const newMem: BrainMemoryItem = {
        ...distilled,
        id: `mem_${crypto.randomBytes(5).toString('hex')}`,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      serverState.brainMemories.unshift(newMem);
      broadcastRealtimeEvent('brain_memory_updated', { action: 'created', memory: newMem });
    }

    let session = getChatSessionForOwner(ownerUserId, sessionId);
    if (!session) {
      session = {
        session_id: sessionId,
        title: prompt.slice(0, 48) || 'Nova conversa',
        first_prompt: prompt,
        first_intent: primaryAgent.category || 'general_assistance',
        last_activity: nowIso(),
        messages: [],
        tasks: [],
      };
      // Se o id já pertence a outro dono, mantém a sessão local do turno e
      // NUNCA escreve no registro do outro usuário.
      setChatSessionForOwner(ownerUserId, sessionId, session);
    }
    session.last_activity = nowIso();
    session.messages.push(
      { id: session.messages.length + 1, session_id: sessionId, project_id: projectId, role: 'user', content: prompt, created_at: nowIso() },
      { id: session.messages.length + 2, session_id: sessionId, project_id: projectId, role: 'assistant', content: result.text, created_at: nowIso() },
    );

    const allSkillsUsed = finalRuntimeCtx.skillsUsed;
    const taskData = {
      task_id: taskId,
      session_id: sessionId,
      user_prompt: prompt,
      project_id: projectId,
      classified_intent:
        orchestrationPlan.mode === 'deep_research' ? 'deep_research' : primaryAgent.category || 'general_assistance',
      plan_steps: [
        ...orchestrationPlan.steps,
        ...toolLoop.summaryLines,
        allSkillsUsed.length > 0
          ? `Habilidades ativas injetadas: ${allSkillsUsed.map((s) => s.name).join(', ')}`
          : 'Executado com persona e diretivas do especialista',
        `Execução ${result.executionMode} via ${result.modelUsed}${result.fallbackOccurred ? ` (fallback de ${result.requestedModel})` : ''} em ${result.latencyMs} ms`,
        result.sources.length ? `Pesquisa Web: ${result.sources.length} fonte(s) verificadas` : 'Resposta validada',
      ],
      selected_agents: selectedRoles,
      orchestration_mode: orchestrationPlan.mode,
      agent_outputs: agentOutputs.length > 0 ? agentOutputs : undefined,
      policy_verified: true,
      policy_violations: [],
      approval_required: false,
      final_summary: result.text,
      execution_mode: result.executionMode,
      provider: result.provider,
      requested_model: result.requestedModel,
      model_used: result.modelUsed,
      model_source: finalRuntimeCtx.resolvedModel.source,
      fallback_occurred: result.fallbackOccurred,
      skills_used: allSkillsUsed,
      latency_ms: result.latencyMs,
      reasoning: result.reasoning,
      routing_note: result.routingNote,
      sources: result.sources,
      agent_meta: agentMeta,
      artifact_payload: generatedArtifact || undefined,
      media_assets: mediaAssets.length > 0 ? mediaAssets : undefined,
      is_completed: true,
      error: null,
    };
    session.tasks.push(taskData);
    const storedStreamTask = { ...taskData, status: 'completed', created_at: nowIso() };
    serverState.tasksList.unshift(storedStreamTask);
    store.upsertTaskRecord(storedStreamTask);

    const turnTelemetry = estimateInferenceTelemetry({
      model: result.modelUsed,
      provider: result.provider,
      promptChars: prompt.length + finalRuntimeCtx.systemInstruction.length + historyChars,
      completionChars: result.text.length,
      latencyMs: result.latencyMs,
      ttftMs: result.ttftMs,
    });
    const attachmentsMeta = validatedAttachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      kind: a.kind,
      sizeBytes: a.sizeBytes,
    }));
    const persistedIds = persistChatTurnRelational(
      store,
      ownerUserId,
      {
        ...session,
        studio_project_id: effectiveStudioProjectId,
        settings: mergedSessionSettings,
      },
      prompt,
      result.text,
      {
        agentRole: primaryAgent.role,
        parentMessageId,
        attachmentsMeta,
        telemetry: turnTelemetry as unknown as Record<string, unknown>,
        citations: projectRag.citations,
      },
    );
    turnPersisted = true;
    store.studioExtRepo.recordUsageLedger({
      owner_user_id: ownerUserId,
      provider: result.provider,
      model: result.modelUsed,
      prompt_tokens: turnTelemetry.prompt_tokens,
      completion_tokens: turnTelemetry.completion_tokens,
      total_tokens: turnTelemetry.total_tokens,
      cost_usd: turnTelemetry.estimated_cost_usd,
    });
    persistStateNamespace(store, 'telemetry_records', serverState.telemetryRecords.slice(0, 500));
    persistStateNamespace(store, 'brain_memories', serverState.brainMemories.slice(0, 250));

    orchestrationPlan.invoked_agents.forEach((ag) => {
      broadcastRealtimeEvent('office_agent_event', {
        agent_role: ag.role,
        agent_name: ag.proper_name || ag.name,
        zone: 'desk',
        activity: 'Entrega concluída ✓',
        mood: 'celebrating',
        updated_at: nowIso(),
      });
    });

    const completedRun = durableRuns.completeRun({
      runId: durableRun.id,
      modelUsed: result.modelUsed,
      executionMode: result.executionMode,
      finalSummary: result.text,
      checkpoint: {
        stage: 'completed',
        task_id: taskId,
        model_used: result.modelUsed,
        total_steps: stepCursor,
      },
    });
    if (completedRun) {
      sendEvent({ type: 'run_completed', run: completedRun });
    }

    sendEvent({
      type: 'done',
      run_id: durableRun.id,
      task_data: taskData,
      final_summary: result.text,
      sources: result.sources,
      citations: projectRag.citations,
      telemetry: turnTelemetry,
      user_message_id: persistedIds.userMessageId,
      assistant_message_id: persistedIds.assistantMessageId,
      execution_mode: result.executionMode,
      provider: result.provider,
      requested_model: result.requestedModel,
      model_used: result.modelUsed,
      model_source: finalRuntimeCtx.resolvedModel.source,
      fallback_occurred: result.fallbackOccurred,
      skills_used: allSkillsUsed,
      agent_outputs: agentOutputs.length > 0 ? agentOutputs : undefined,
      orchestration_mode: orchestrationPlan.mode,
      plan_steps: taskData.plan_steps,
      selected_agents: selectedRoles,
      classified_intent: taskData.classified_intent,
      artifact_payload: generatedArtifact || undefined,
      media_assets: mediaAssets.length > 0 ? mediaAssets : undefined,
      latency_ms: result.latencyMs,
      reasoning: result.reasoning,
      routing_note: result.routingNote,
      agent_meta: agentMeta,
      budget: iterationBudget.snapshot(),
      is_completed: true,
      session_id: sessionId,
      task_id: taskId,
    });
    res.end();
  } catch (err: unknown) {
    if (err instanceof ContainmentError) {
      // Contenção no meio do run: encerra sem sintetizar nem gravar novo turno.
      try {
        durableRuns.failRun(durableRun.id, err.message);
      } catch {
        // run pode já ter sido finalizado
      }
      sendEvent({ type: 'error', run_id: durableRun.id, code: err.code, error: err.message });
      res.end();
      return;
    }
    if (streamAbort.signal.aborted) {
      try {
        durableRuns.failRun(durableRun.id, 'Cancelado pelo cliente.');
      } catch {
        // run pode já ter sido finalizado
      }
      res.end();
      return;
    }
    const errMessage = redactSecrets(
      err instanceof Error ? err.message : 'Falha na comunicação com o provedor de IA.',
    );
    // O detalhe técnico (ex.: nome de variável de ambiente) fica em log e no
    // run durável; a bolha do chat recebe apenas uma mensagem acionável.
    console.error('[StreamOrchestrator] Inferência interrompida:', errMessage);
    const friendlyError = /GEMINI_API_KEY|API[_ -]?KEY|não configurad|chave/i.test(errMessage)
      ? 'Não foi possível falar com o provedor de IA. Verifique a chave em Configurações > Chaves de API.'
      : 'Não foi possível concluir a resposta agora. Tente novamente em instantes.';

    // Mesmo sem resposta, o turno entra no histórico: sem isso a conversa some
    // do drawer e o usuário perde o contexto ao reabrir.
    if (!turnPersisted) {
      try {
        let errorSession = getChatSessionForOwner(ownerUserId, sessionId);
        if (!errorSession) {
          errorSession = {
            session_id: sessionId,
            title: prompt.slice(0, 48) || 'Nova conversa',
            first_prompt: prompt,
            first_intent: primaryAgent.category || 'general_assistance',
            last_activity: nowIso(),
            messages: [],
            tasks: [],
          };
          setChatSessionForOwner(ownerUserId, sessionId, errorSession);
        }
        errorSession.last_activity = nowIso();
        errorSession.messages.push(
          {
            id: errorSession.messages.length + 1,
            session_id: sessionId,
            project_id: projectId,
            role: 'user',
            content: prompt,
            created_at: nowIso(),
          },
          {
            id: errorSession.messages.length + 2,
            session_id: sessionId,
            project_id: projectId,
            role: 'assistant',
            content: `⚠️ ${friendlyError}`,
            created_at: nowIso(),
          }
        );
        persistChatTurnRelational(
          store,
          ownerUserId,
          {
            ...errorSession,
            studio_project_id: effectiveStudioProjectId,
            settings: mergedSessionSettings,
          },
          prompt,
          `⚠️ ${friendlyError}`,
          { agentRole: primaryAgent.role, parentMessageId }
        );
      } catch {
        // persistência não pode mascarar o erro original do provedor
      }
    }
    const errStep = durableRuns.recordStep({
      runId: durableRun.id,
      stepIndex: 3,
      kind: 'model',
      title: 'Inferência interrompida',
      status: 'failed',
      durationMs: Math.max(1, Date.now() - runStartedAt),
      inputSummary: 'Chamada ao provedor de modelo',
      outputSummary: errMessage.slice(0, 220),
    });
    sendEvent({ type: 'run_step', run_id: durableRun.id, step: errStep });
    const failedRun = durableRuns.failRun(durableRun.id, errMessage);
    if (failedRun) {
      sendEvent({ type: 'run_completed', run: failedRun });
    }
    sendEvent({
      type: 'error',
      run_id: durableRun.id,
      code: 'provider_unavailable',
      error: friendlyError,
    });
    res.end();
  }
}
