import type { Request } from 'express';
import {
  serverState,
  getActiveHardwareProfile,
  detectInvokedAgent,
  resolveExternalCredentialForRequest,
  nowIso,
  userProfiles,
  persistStateNamespace,
  type UserAccount,
} from '../state/serverState.ts';
import { isGeminiApiConfigured, runHybridInference } from '../providers/hybridAiEngine.ts';
import { shouldFallbackFromImplicitGemini } from '../providers/modelRouting.ts';
import { buildAgentRuntimeContext } from '../agents/agentRuntime.ts';
import { searchBrainMemories } from '../../frontend-antigo/services/brain/secondBrain.ts';
import { canAgentAccessResource } from '../../frontend-antigo/services/store/integrationsCatalog.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { redactSecrets } from '../security/redaction.ts';
import { estimateInferenceTelemetry } from '../studios/chatStudioLogic.ts';
import {
  findAgentRoute,
  findWorkspaceProject,
  persistChatTurnRelational,
} from './chatSessionPersistence.ts';

export interface ChatCompareInput {
  prompt: string;
  leftModel: string;
  rightModel: string;
  systemPrompt: string;
}

export async function runChatCompare(params: {
  req: Request;
  store: LocalSqliteBrainStore;
  ownerUserId: string;
  input: ChatCompareInput;
}) {
  const { req, store, ownerUserId, input } = params;
  const activeHw = getActiveHardwareProfile();

  const runSide = async (model: string) => {
    const started = Date.now();
    const extCred = resolveExternalCredentialForRequest(req, store, ownerUserId, model);
    const out = await runHybridInference({
      prompt: input.prompt,
      systemInstruction: input.systemPrompt,
      requestedModel: model,
      routingPolicy: 'auto_hybrid',
      ollamaBaseUrl: activeHw.ollama_url,
      ollamaConnected: serverState.providerConnectivity.ollama_connected,
      geminiConnected: serverState.providerConnectivity.gemini_connected,
      enableWebSearch: false,
      externalProvider: extCred,
    });
    const telemetry = estimateInferenceTelemetry({
      model: out.modelUsed,
      provider: out.provider,
      promptChars: input.prompt.length + input.systemPrompt.length,
      completionChars: out.text.length,
      latencyMs: out.latencyMs || Date.now() - started,
      ttftMs: out.ttftMs,
    });
    return {
      requested_model: model,
      model_used: out.modelUsed,
      provider: out.provider,
      execution_mode: out.executionMode,
      text: out.text,
      reasoning: out.reasoning,
      telemetry,
      error: null as string | null,
    };
  };

  const [leftSettled, rightSettled] = await Promise.allSettled([
    runSide(input.leftModel),
    runSide(input.rightModel),
  ]);

  const formatSide = (model: string, settled: PromiseSettledResult<Awaited<ReturnType<typeof runSide>>>) => {
    if (settled.status === 'fulfilled') return settled.value;
    const errMsg = redactSecrets(
      settled.reason instanceof Error ? settled.reason.message : String(settled.reason || 'Falha no provedor'),
    );
    return {
      requested_model: model,
      model_used: model,
      provider: 'error',
      execution_mode: 'ONLINE' as const,
      text: '',
      reasoning: '',
      telemetry: null,
      error: errMsg,
    };
  };

  const left = formatSide(input.leftModel, leftSettled);
  const right = formatSide(input.rightModel, rightSettled);

  for (const side of [left, right]) {
    if (!side.error && side.telemetry) {
      store.studioExtRepo.recordUsageLedger({
        owner_user_id: ownerUserId,
        provider: side.provider,
        model: side.model_used,
        prompt_tokens: side.telemetry.prompt_tokens,
        completion_tokens: side.telemetry.completion_tokens,
        total_tokens: side.telemetry.total_tokens,
        cost_usd: side.telemetry.estimated_cost_usd,
      });
    }
  }

  return { prompt: input.prompt, left, right };
}

export interface ChatCompletionInput {
  prompt: string;
  sessionId: string;
  projectId?: string;
  requestedModel?: string;
  enableWebSearch?: boolean;
  assistantName?: string;
}

export async function runChatCompletion(params: {
  req: Request;
  store: LocalSqliteBrainStore;
  ownerUserId: string;
  user?: UserAccount;
  input: ChatCompletionInput;
}) {
  const { req, store, ownerUserId, user, input } = params;
  const { prompt, sessionId, projectId, requestedModel, enableWebSearch } = input;
  const profile = user ? userProfiles.get(user.username) : undefined;
  const assistantName = input.assistantName || profile?.assistantName || 'Calmon IA';
  const activeAgent = detectInvokedAgent(prompt, sessionId);
  const activeHw = getActiveHardwareProfile();
  const taskId = `tsk_${Date.now()}`;

  const existingSession = serverState.chatSessions.get(sessionId);
  const agentCore = store.getAgentCore(ownerUserId, activeAgent.role, {
    name: activeAgent.name,
    proper_name: activeAgent.proper_name,
    handle: activeAgent.handle,
    mission: activeAgent.mission,
    preferred_model: activeAgent.preferred_model,
  });
  const relevantBrain = searchBrainMemories(serverState.brainMemories, prompt, {
    username: ownerUserId,
    limit: 3,
  });
  const allowedContextPacks = serverState.contextSets.filter((cs) =>
    canAgentAccessResource(cs.allowed_agents, activeAgent.role),
  );
  const workspaceProject = findWorkspaceProject(projectId);
  const projectMemories = projectId ? serverState.projectMemories.get(projectId) || [] : [];

  const geminiReady =
    isGeminiApiConfigured() && serverState.providerConnectivity.gemini_connected !== false;
  const defaultExternalCred = resolveExternalCredentialForRequest(req, store, ownerUserId);

  const runtimeCtx = buildAgentRuntimeContext({
    agent: activeAgent,
    agentCore,
    skillsList: serverState.skillsList,
    agentMemories: serverState.agentMemories.get(activeAgent.role) || [],
    brainMemories: relevantBrain,
    contextSets: allowedContextPacks,
    workspaceProject,
    projectMemories,
    historyMessages: existingSession?.messages || [],
    agentRoute: findAgentRoute(activeAgent.role),
    explicitChatOverride: requestedModel,
    geminiReady,
    systemDefaultModel: geminiReady
      ? serverState.hybridConfig.default_model
      : defaultExternalCred
        ? defaultExternalCred.model
        : undefined,
  });

  const targetModelName = runtimeCtx.resolvedModel.requestedModel;
  let effectiveModelName = targetModelName;
  let resolvedExternalCred =
    resolveExternalCredentialForRequest(req, store, ownerUserId, effectiveModelName) || defaultExternalCred;

  // "Automático" pode resolver para o modelo Gemini preferido do agente mesmo
  // sem GEMINI_API_KEY. Nesse caso, usa o provedor padrão do cofre/ambiente em
  // vez de falhar. Um Gemini escolhido explicitamente pelo usuário continua
  // respeitado (e recebe o erro de configuração).
  const explicitModel = String(requestedModel || '').trim();
  if (
    shouldFallbackFromImplicitGemini({
      targetModel: effectiveModelName,
      explicitModel,
      geminiReady,
    })
  ) {
    const fallbackCredential =
      resolvedExternalCred ||
      resolveExternalCredentialForRequest(req, store, ownerUserId);
    if (fallbackCredential) {
      effectiveModelName = fallbackCredential.model;
      resolvedExternalCred = fallbackCredential;
    }
  }

  const result = await runHybridInference({
    prompt,
    systemInstruction: runtimeCtx.systemInstruction,
    history: runtimeCtx.history,
    requestedModel: effectiveModelName,
    fallbackModel: runtimeCtx.resolvedModel.fallbackModel,
    routingPolicy: activeAgent.routing_policy,
    ollamaBaseUrl: activeHw.ollama_url,
    ollamaConnected: serverState.providerConnectivity.ollama_connected,
    geminiConnected: serverState.providerConnectivity.gemini_connected,
    enableWebSearch: enableWebSearch ?? activeAgent.role === 'research_analyst',
    assistantName,
    agentName: activeAgent.name,
    agentProperName: activeAgent.proper_name,
    strictFocus: activeAgent.strict_focus,
    strictTopic: activeAgent.strict_topic,
    externalProvider: resolvedExternalCred,
    correlationId: (req as Request & { correlationId?: string }).correlationId,
  });

  serverState.telemetryRecords.unshift({
    id: `inf_${Date.now().toString(36)}`,
    task_id: taskId,
    agent_role: activeAgent.role,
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

  let session = serverState.chatSessions.get(sessionId);
  if (!session) {
    session = {
      session_id: sessionId,
      title: prompt.slice(0, 48) || 'Nova conversa',
      first_prompt: prompt,
      first_intent: activeAgent.category || 'general_assistance',
      last_activity: nowIso(),
      messages: [],
      tasks: [],
    };
    serverState.chatSessions.set(sessionId, session);
  }
  session.last_activity = nowIso();
  session.messages.push(
    { id: session.messages.length + 1, session_id: sessionId, project_id: projectId, role: 'user', content: prompt, created_at: nowIso() },
    { id: session.messages.length + 2, session_id: sessionId, project_id: projectId, role: 'assistant', content: result.text, created_at: nowIso() },
  );

  const taskResponse = {
    task_id: taskId,
    session_id: sessionId,
    user_prompt: prompt,
    project_id: projectId,
    classified_intent: activeAgent.category || 'general_assistance',
    plan_steps: [
      `Especialista selecionado: ${activeAgent.proper_name} (${activeAgent.name})`,
      runtimeCtx.skillsUsed.length > 0
        ? `Habilidades aplicadas: ${runtimeCtx.skillsUsed.map((s) => s.name).join(', ')}`
        : 'Execução com persona e núcleo do agente',
      `Motor utilizado: ${result.executionMode} · ${result.modelUsed}${result.fallbackOccurred ? ' (fallback)' : ''}`,
      result.sources.length ? `${result.sources.length} fonte(s) web consultadas` : 'Síntese final concluída',
    ],
    selected_agents: [activeAgent.role],
    policy_verified: true,
    policy_violations: [],
    approval_required: false,
    final_summary: result.text,
    execution_mode: result.executionMode,
    provider: result.provider,
    requested_model: result.requestedModel,
    model_used: result.modelUsed,
    model_source: runtimeCtx.resolvedModel.source,
    fallback_occurred: result.fallbackOccurred,
    skills_used: runtimeCtx.skillsUsed,
    latency_ms: result.latencyMs,
    reasoning: result.reasoning,
    routing_note: result.routingNote,
    sources: result.sources,
    agent_meta: {
      role: activeAgent.role,
      name: activeAgent.name,
      proper_name: activeAgent.proper_name,
      handle: activeAgent.handle,
      mascot: activeAgent.mascot,
    },
    is_completed: true,
    error: null,
  };
  session.tasks.push(taskResponse);
  const storedTask = { ...taskResponse, status: 'completed', created_at: nowIso() };
  serverState.tasksList.unshift(storedTask);
  store.upsertTaskRecord(storedTask);

  const chatTelemetry = estimateInferenceTelemetry({
    model: result.modelUsed,
    provider: result.provider,
    promptChars: prompt.length + runtimeCtx.systemInstruction.length,
    completionChars: result.text.length,
    latencyMs: result.latencyMs,
    ttftMs: result.ttftMs,
  });
  persistChatTurnRelational(store, ownerUserId, session, prompt, result.text, {
    agentRole: activeAgent.role,
    telemetry: chatTelemetry as unknown as Record<string, unknown>,
  });
  store.studioExtRepo.recordUsageLedger({
    owner_user_id: ownerUserId,
    provider: result.provider,
    model: result.modelUsed,
    prompt_tokens: chatTelemetry.prompt_tokens,
    completion_tokens: chatTelemetry.completion_tokens,
    total_tokens: chatTelemetry.total_tokens,
    cost_usd: chatTelemetry.estimated_cost_usd,
  });
  persistStateNamespace(store, 'telemetry_records', serverState.telemetryRecords.slice(0, 500));

  return { ...taskResponse, telemetry: chatTelemetry };
}

