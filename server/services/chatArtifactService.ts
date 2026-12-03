import type { Request } from 'express';
import { serverState, resolveExternalCredentialForRequest } from '../state/serverState.ts';
import { runHybridInference } from '../providers/hybridAiEngine.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import type { DurableRunEngine } from '../agents/durableRunEngine.ts';
import type { HubInfraRegistry } from '../infra/infraRegistry.ts';
import { computeRunObservabilityStats } from '../agents/agentToolLoop.ts';

export function listDurableRuns(
  durableRuns: DurableRunEngine,
  store: LocalSqliteBrainStore,
  ownerUserId: string,
  sessionId: string | undefined,
  limit: number,
) {
  return {
    runs: durableRuns.listRuns(ownerUserId, sessionId, limit),
    recoverable_count: store.countRecoverableAgentRuns(ownerUserId),
  };
}

export function getDurableRunStats(
  store: LocalSqliteBrainStore,
  infra: HubInfraRegistry,
  ownerUserId: string,
) {
  const stats = computeRunObservabilityStats(store, ownerUserId);
  return {
    ...stats,
    sandbox_driver: infra.sandboxRunner.driver,
    storage_driver: infra.storageAdapter.driver,
    queue_driver: infra.durableQueue.driver,
  };
}

export async function executeRunSandboxCommand(params: {
  durableRuns: DurableRunEngine;
  infra: HubInfraRegistry;
  ownerUserId: string;
  runId: string;
  command: string;
  args: string[];
}) {
  const { durableRuns, infra, ownerUserId, runId, command, args } = params;
  const existing = durableRuns.getRunDetail(runId, ownerUserId);
  if (!existing) return null;

  const execRes = await infra.sandboxRunner.execute({
    userId: ownerUserId,
    runId: existing.run.id,
    command,
    args,
  });
  const displayCmd = [command, ...args].join(' ').trim();
  const outputText = (
    execRes.session.stdout_excerpt ||
    execRes.session.stderr_excerpt ||
    execRes.reason ||
    '(sem saída)'
  ).trim();
  const step = durableRuns.recordStep({
    runId: existing.run.id,
    stepIndex: existing.steps.length,
    kind: 'sandbox',
    title: `Sandbox · ${displayCmd.slice(0, 48)}`,
    status: execRes.allowed && execRes.session.status === 'completed' ? 'completed' : 'failed',
    durationMs: execRes.session.duration_ms,
    inputSummary: `Terminal do Workspace (${execRes.session.driver})`,
    outputSummary: outputText.slice(0, 360),
    checkpointPayload: {
      tool_kind: 'sandbox',
      driver: execRes.session.driver,
      command: displayCmd,
      allowed: execRes.allowed,
      exit_code: execRes.session.exit_code,
      stdout_excerpt: execRes.session.stdout_excerpt.slice(0, 1800),
      stderr_excerpt: execRes.session.stderr_excerpt.slice(0, 900),
      sandbox_session_id: execRes.session.id,
    },
  });
  const detail = durableRuns.getRunDetail(existing.run.id, ownerUserId);
  return {
    allowed: execRes.allowed,
    reason: execRes.reason,
    session: execRes.session,
    step,
    detail,
  };
}

export async function resumeDurableRun(params: {
  req: Request;
  store: LocalSqliteBrainStore;
  durableRuns: DurableRunEngine;
  ownerUserId: string;
  runId: string;
  fromStepIndex?: number;
}) {
  const { req, store, durableRuns, ownerUserId, runId, fromStepIndex } = params;
  return durableRuns.resumeRunFromCheckpoint(runId, ownerUserId, fromStepIndex, {
    executeContinuation: async ({ run, resumeFromStep, priorSteps }) => {
      const priorContext = priorSteps
        .map(
          (s) => `#${s.step_index + 1} [${s.kind}] ${s.title}: ${s.output_summary || s.input_summary || s.status}`,
        )
        .join('\n');
      const continuationPrompt = [
        `Retomada de execução durável a partir do checkpoint #${resumeFromStep + 1}.`,
        `Solicitação original: ${run.prompt}`,
        priorContext ? `Passos já concluídos:\n${priorContext}` : '',
        'Continue e conclua a entrega de forma clara e objetiva em português.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const requestedModel = run.model_used || serverState.hybridConfig?.default_model || 'gemini-4-hydrogen';
      const externalProvider = resolveExternalCredentialForRequest(req, store, ownerUserId, requestedModel);
      const geminiReady = Boolean((process.env.GEMINI_API_KEY || '').trim());
      const ollamaConnected = Boolean(serverState.providerConnectivity?.ollama_connected);
      const ollamaBaseUrl = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';

      if (!geminiReady && !externalProvider && !ollamaConnected) {
        return {
          output: `Checkpoint #${resumeFromStep + 1} restaurado para "${run.prompt.slice(0, 100)}". Contexto íntegro (${priorSteps.length} passo(s) preservados); configure GEMINI_API_KEY, Ollama ou um provedor externo para re-executar a inferência IA.`,
          modelUsed: 'checkpoint_local_replay',
          executionMode: 'LOCAL',
        };
      }

      try {
        const inference = await runHybridInference({
          prompt: continuationPrompt,
          systemInstruction: `Você é ${run.agent_name} (@${run.agent_role}) retomando uma execução interrompida a partir de um checkpoint persistido no banco do Calmon Studio.`,
          requestedModel,
          routingPolicy: 'auto_hybrid',
          ollamaBaseUrl,
          ollamaConnected,
          geminiConnected: geminiReady,
          externalProvider,
          agentName: run.agent_name,
        });
        return {
          output: inference.text || 'Retomada concluída.',
          modelUsed: inference.modelUsed,
          executionMode: inference.executionMode,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'provedor indisponível';
        return {
          output: `Checkpoint #${resumeFromStep + 1} restaurado (${priorSteps.length} passo(s) preservados). A chamada ao provedor de IA não pôde ser concluída agora (${msg}).`,
          modelUsed: 'checkpoint_local_fallback',
          executionMode: 'LOCAL',
        };
      }
    },
  });
}

export async function getRunArtifactDownload(params: {
  durableRuns: DurableRunEngine;
  infra: HubInfraRegistry;
  ownerUserId: string;
  runId: string;
  artifactId: string;
}): Promise<
  | { ok: true; filename: string; mimeType: string; content: Buffer | string }
  | { ok: false; status: 404 | 500; detail: string }
> {
  const { durableRuns, infra, ownerUserId, runId, artifactId } = params;
  const detail = durableRuns.getRunDetail(runId, ownerUserId);
  if (!detail) {
    return { ok: false, status: 404, detail: 'Execução não encontrada.' };
  }
  const artifact = detail.artifacts.find((a) => a.id === artifactId);
  if (!artifact) {
    return { ok: false, status: 404, detail: 'Artefato não encontrado nesta execução.' };
  }
  try {
    const content = await infra.storageAdapter.getObject(artifact.storage_key);
    if (!content) {
      return { ok: false, status: 404, detail: 'Objeto não encontrado no storage.' };
    }
    const safeFilename = artifact.title.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'artifact.txt';
    return {
      ok: true,
      filename: safeFilename,
      mimeType: artifact.mime_type || 'application/octet-stream',
      content,
    };
  } catch {
    return { ok: false, status: 500, detail: 'Falha ao ler artefato do storage.' };
  }
}

