import express, { Request, Response, Router } from 'express';
import {
  serverState,
  requireAuth,
  broadcastRealtimeEvent,
} from '../state/serverState.ts';
import { isGeminiApiConfigured } from '../providers/hybridAiEngine.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { DurableRunEngine } from '../agents/durableRunEngine.ts';
import { createHubInfraRegistry, type HubInfraRegistry } from '../infra/infraRegistry.ts';
import { redactSecrets } from '../security/redaction.ts';
import { validateMultimodalAttachments } from '../studios/chatStudioLogic.ts';
import {
  checkChatRateAndQuota,
  getRequestOwner,
  getRequestUser,
} from '../services/chatSessionPersistence.ts';
import {
  runChatCompare,
  runChatCompletion,
} from '../services/chatCompletionService.ts';
import { runChatStream } from '../services/streamOrchestrator.ts';
import {
  executeRunSandboxCommand,
  getDurableRunStats,
  getRunArtifactDownload,
  listDurableRuns,
  resumeDurableRun,
} from '../services/chatArtifactService.ts';

export interface ChatRouterDeps {
  store: LocalSqliteBrainStore;
  infra?: HubInfraRegistry;
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = express.Router();
  const { store } = deps;
  const infra = deps.infra || createHubInfraRegistry(store);
  const durableRuns = new DurableRunEngine({
    store,
    storage: infra.storageAdapter,
    emitter: {
      emit: (eventType, payload) => broadcastRealtimeEvent(eventType, payload),
    },
  });

  // --- PRE-FLIGHT DE PROVEDORES ---
  router.get('/chat/preflight', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const geminiConfigured = isGeminiApiConfigured();
    const ollamaConnected = Boolean(serverState.providerConnectivity.ollama_connected);
    const vaultKeys = store.listProviderVaultKeys(ownerUserId);
    const activeExternalCount = vaultKeys.filter((k) => k.is_active).length;
    const ready = geminiConfigured || ollamaConnected || activeExternalCount > 0;
    const guidance = ready
      ? 'Pronto para conversar.'
      : 'Nenhum provedor de IA está ativo agora. Configure sua chave de API em Configurações > Provedores ou conecte um modelo local via Ollama.';

    res.json({
      ready,
      gemini_configured: geminiConfigured,
      ollama_connected: ollamaConnected,
      external_providers_count: activeExternalCount,
      default_model: serverState.hybridConfig.default_model || 'gemini-4-hydrogen',
      guidance,
    });
  });

  // --- COMPARAÇÃO LADO A LADO DE 2 MODELOS ---
  router.post('/chat/compare', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const gate = checkChatRateAndQuota(store, ownerUserId, 'Limite de requisições atingido. Aguarde alguns segundos.');
    if (!gate.allowed) {
      res.status(gate.status!).json(gate.body);
      return;
    }

    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ detail: 'Informe um prompt para comparar os modelos.' });
      return;
    }

    const result = await runChatCompare({
      req,
      store,
      ownerUserId,
      input: {
        prompt,
        leftModel: String(req.body?.left_model || 'gemini-4-hydrogen').trim(),
        rightModel: String(req.body?.right_model || 'gemini-3.1-flash-lite').trim(),
        systemPrompt: String(
          req.body?.system_prompt ||
            'Responda em português do Brasil com clareza, objetividade e boa estrutura Markdown.',
        ).slice(0, 6000),
      },
    });
    res.json(result);
  });

  // --- SESSÕES DE CHAT ---
  router.get('/chat/sessions', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const folderId = typeof req.query.folder_id === 'string' && req.query.folder_id ? req.query.folder_id : undefined;
    const projectId =
      typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
    const pinnedOnly = req.query.pinned === '1' || req.query.pinned === 'true';

    const dbSessions = store.listChatSessionsForUser(ownerUserId, {
      folder_id: folderId,
      project_id: projectId,
      pinned_only: pinnedOnly,
    });

    res.json(
      dbSessions.map((s) => ({
        session_id: s.session_id,
        title: s.title,
        first_prompt: s.last_message_preview || s.title,
        task_count: s.message_count,
        message_count: s.message_count,
        last_activity: s.last_activity,
        first_intent: s.mode,
        pinned: s.pinned,
        folder_id: s.folder_id,
        studio_project_id: s.studio_project_id,
        settings: s.settings,
      })),
    );
  });

  router.get('/chat/sessions/:id', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId = String(req.params.id || '');
    const dbSession = store.getChatSessionForUser(sessionId, ownerUserId);
    if (!dbSession) {
      const existsForOther = store.getChatSessionMessagesRelational(sessionId, 1);
      if (existsForOther.length > 0) {
        res.status(404).json({ detail: 'Sessão não encontrada.' });
        return;
      }
      res.json({
        session_id: sessionId,
        title: 'Nova conversa',
        pinned: false,
        folder_id: null,
        studio_project_id: null,
        settings: {},
        tasks: [],
        messages: [],
      });
      return;
    }

    const memSession = serverState.chatSessions.get(sessionId);
    res.json({
      session_id: dbSession.session_id,
      title: dbSession.title,
      pinned: dbSession.pinned,
      folder_id: dbSession.folder_id,
      studio_project_id: dbSession.studio_project_id,
      settings: dbSession.settings,
      tasks: memSession?.tasks || [],
      messages: dbSession.messages,
    });
  });

  router.patch('/chat/sessions/:id', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId = String(req.params.id || '');
    const patchPayload = {
      title: req.body?.title !== undefined ? String(req.body.title) : undefined,
      pinned: req.body?.pinned !== undefined ? Boolean(req.body.pinned) : undefined,
      folder_id: req.body?.folder_id !== undefined ? (req.body.folder_id ? String(req.body.folder_id) : null) : undefined,
      studio_project_id:
        req.body?.studio_project_id !== undefined
          ? req.body.studio_project_id
            ? String(req.body.studio_project_id)
            : null
          : undefined,
      settings: req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : undefined,
    };
    let updated = store.patchChatSessionForUser(sessionId, ownerUserId, patchPayload);
    if (!updated) {
      store.upsertChatSessionRecord({
        id: sessionId,
        user_id: ownerUserId,
        title: patchPayload.title || 'Nova conversa',
        pinned: patchPayload.pinned ?? false,
        folder_id: patchPayload.folder_id ?? null,
        project_id: patchPayload.studio_project_id ?? null,
        settings: patchPayload.settings || {},
      });
      updated = store.patchChatSessionForUser(sessionId, ownerUserId, patchPayload);
    }
    if (!updated) {
      res.status(404).json({ detail: 'Sessão não encontrada.' });
      return;
    }
    const mem = serverState.chatSessions.get(sessionId);
    if (mem && updated.title) mem.title = updated.title;
    res.json({ session: updated });
  });

  router.delete('/chat/sessions/:id', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId = String(req.params.id || '');
    const deleted = store.deleteChatSessionForUser(sessionId, ownerUserId);
    if (!deleted) {
      res.status(404).json({ detail: 'Sessão não encontrada.' });
      return;
    }
    serverState.chatSessions.delete(sessionId);
    res.json({ deleted: true });
  });

  router.post('/chat/sessions/:id/fork', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId = String(req.params.id || '');
    const upToMessageId = req.body?.up_to_message_id ? String(req.body.up_to_message_id) : null;
    const title = req.body?.title ? String(req.body.title) : undefined;
    const forked = store.forkChatSessionForUser(sessionId, ownerUserId, upToMessageId, title);
    if (!forked) {
      res.status(404).json({ detail: 'Sessão original não encontrada.' });
      return;
    }
    res.status(201).json({ session: forked });
  });

  router.post('/chat/sessions/:id/branch', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId = String(req.params.id || '');
    const targetMessageId = String(req.body?.message_id || '').trim();
    if (!targetMessageId) {
      res.status(400).json({ detail: 'Informe message_id para alternar o ramo.' });
      return;
    }
    const switched = store.switchMessageBranchForUser(sessionId, ownerUserId, targetMessageId);
    if (!switched) {
      res.status(404).json({ detail: 'Ramo ou sessão não encontrado.' });
      return;
    }
    const updatedSession = store.getChatSessionForUser(sessionId, ownerUserId);
    res.json({ switched: true, session: updatedSession });
  });

  router.get('/chat/search', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const q = String(req.query.query || '').trim();
    if (!q) {
      res.json([]);
      return;
    }
    res.json(store.searchChatForUser(ownerUserId, q, 30));
  });

  router.get('/chat/sessions/:id/export', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const dbSession = store.getChatSessionForUser(String(req.params.id || ''), ownerUserId);
    if (!dbSession) {
      res.status(404).type('text/plain').send('Sessão não encontrada.');
      return;
    }
    const md = dbSession.messages.length
      ? `# ${dbSession.title}\n\n` +
        dbSession.messages
          .map((m) => `### ${m.role === 'user' ? 'Você' : 'Calmon IA'}\n\n${m.content}`)
          .join('\n\n---\n\n')
      : '# Conversa vazia';
    res.type('text/markdown').send(md);
  });

  // --- INFERÊNCIA DE CHAT (SÍNCRONA & STREAMING SSE) ---
  router.post('/chat', requireAuth, async (req: Request, res: Response) => {
    const user = getRequestUser(req);
    const ownerUserId = getRequestOwner(req);
    const gate = checkChatRateAndQuota(store, ownerUserId);
    if (!gate.allowed) {
      res.status(gate.status!).json(gate.body);
      return;
    }

    try {
      const payload = await runChatCompletion({
        req,
        store,
        ownerUserId,
        user,
        input: {
          prompt: String(req.body?.prompt || '').trim(),
          sessionId: String(req.body?.session_id || `sess_${Date.now()}`),
          projectId: req.body?.project_id ? String(req.body.project_id) : undefined,
          requestedModel: req.body?.model ? String(req.body.model) : undefined,
          enableWebSearch: typeof req.body?.enable_web_search === 'boolean' ? req.body.enable_web_search : undefined,
          assistantName: req.body?.assistant_name ? String(req.body.assistant_name) : undefined,
        },
      });
      res.json(payload);
    } catch (err: unknown) {
      res.status(502).json({
        detail: redactSecrets(err instanceof Error ? err.message : 'Falha ao executar inferência híbrida.'),
        code: 'inference_failed',
      });
    }
  });

  router.post('/chat/stream', requireAuth, async (req: Request, res: Response) => {
    const user = getRequestUser(req);
    const ownerUserId = getRequestOwner(req);
    const gate = checkChatRateAndQuota(store, ownerUserId);
    if (!gate.allowed) {
      res.status(gate.status!).json(gate.body);
      return;
    }

    const { valid: validatedAttachments, errors: attachmentErrors } = validateMultimodalAttachments(
      req.body?.attachments,
    );
    if (attachmentErrors.length > 0 && validatedAttachments.length === 0) {
      res.status(400).json({ detail: attachmentErrors.join(' ') });
      return;
    }

    await runChatStream({
      req,
      res,
      store,
      infra,
      durableRuns,
      ownerUserId,
      user,
      input: {
        prompt: String(req.body?.prompt || '').trim(),
        sessionId: String(req.body?.session_id || `sess_${Date.now()}`),
        projectId: req.body?.project_id ? String(req.body.project_id) : undefined,
        studioProjectId: req.body?.studio_project_id ? String(req.body.studio_project_id) : undefined,
        parentMessageId: req.body?.parent_message_id ? String(req.body.parent_message_id) : null,
        rawSessionSettings:
          req.body?.session_settings && typeof req.body.session_settings === 'object'
            ? (req.body.session_settings as Record<string, unknown>)
            : {},
        requestedModel: req.body?.model ? String(req.body.model) : undefined,
        enableWebSearch: typeof req.body?.enable_web_search === 'boolean' ? req.body.enable_web_search : undefined,
        enableNativeTools: req.body?.enable_tools !== false,
        validatedAttachments,
        assistantName: req.body?.assistant_name ? String(req.body.assistant_name) : undefined,
      },
    });
  });

  // --- EXECUÇÕES DURÁVEIS, CHECKPOINTS, REPLAY & ARTEFATOS ---
  router.get('/chat/runs', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const sessionId =
      typeof req.query.session_id === 'string' && req.query.session_id.trim()
        ? req.query.session_id.trim()
        : undefined;
    const limit = Number(req.query.limit || 25);
    res.json(listDurableRuns(durableRuns, store, ownerUserId, sessionId, limit));
  });

  router.get('/chat/runs/stats', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    res.json(getDurableRunStats(store, infra, ownerUserId));
  });

  router.get('/chat/runs/:runId', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const detail = durableRuns.getRunDetail(String(req.params.runId || ''), ownerUserId);
    if (!detail) {
      res.status(404).json({ detail: 'Execução não encontrada ou sem permissão de acesso.' });
      return;
    }
    res.json(detail);
  });

  router.post('/chat/runs/:runId/sandbox', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const command = String(req.body?.command || '').trim();
    const args = Array.isArray(req.body?.args) ? req.body.args.map((a: unknown) => String(a)) : [];
    if (!command) {
      res.status(400).json({ detail: 'Informe um comando permitido para executar no Sandbox.' });
      return;
    }
    const result = await executeRunSandboxCommand({
      durableRuns,
      infra,
      ownerUserId,
      runId: String(req.params.runId || ''),
      command,
      args,
    });
    if (!result) {
      res.status(404).json({ detail: 'Execução não encontrada ou sem permissão de acesso.' });
      return;
    }
    res.json(result);
  });

  router.post('/chat/runs/:runId/resume', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const fromStepIndex =
      typeof req.body?.from_step_index === 'number' ? req.body.from_step_index : undefined;
    const detail = await resumeDurableRun({
      req,
      store,
      durableRuns,
      ownerUserId,
      runId: String(req.params.runId || ''),
      fromStepIndex,
    });
    if (!detail) {
      res.status(404).json({ detail: 'Execução não encontrada para retomada.' });
      return;
    }
    res.json(detail);
  });

  router.get('/chat/runs/:runId/artifacts/:artifactId/download', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getRequestOwner(req);
    const download = await getRunArtifactDownload({
      durableRuns,
      infra,
      ownerUserId,
      runId: String(req.params.runId || ''),
      artifactId: String(req.params.artifactId || ''),
    });
    if ('detail' in download) {
      res.status(download.status).json({ detail: download.detail });
      return;
    }
    res.setHeader('Content-Type', download.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${download.filename}"`);
    res.send(download.content);
  });

  // --- TAREFAS ---
  router.get('/tasks', requireAuth, (_req: Request, res: Response) =>
    res.json(
      serverState.tasksList.map((t, idx) => ({
        ...t,
        id: String(t.id || t.task_id || `task_${idx}`),
        task_id: String(t.task_id || t.id || `task_${idx}`),
        prompt: String(t.prompt || t.user_prompt || ''),
        intent: String(t.intent || t.classified_intent || 'planejamento'),
        is_completed:
          typeof t.is_completed === 'boolean' ? t.is_completed : t.status === 'completed',
      })),
    ),
  );

  router.delete('/tasks/:id', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const before = serverState.tasksList.length;
    serverState.tasksList = serverState.tasksList.filter((t) => t.task_id !== id && t.id !== id);
    const dbDeleted = store.deleteTaskRecord(id);
    res.json({ deleted: serverState.tasksList.length < before || dbDeleted });
  });

  router.post('/tasks/purge', requireAuth, (req: Request, res: Response) => {
    const rawDays = Number(req.query.days_retention ?? req.body?.days_retention ?? 30);
    const retention = Number.isFinite(rawDays) ? Math.max(0, Math.min(3650, rawDays)) : 30;
    const cutoffMs = Date.now() - retention * 24 * 60 * 60 * 1000;
    const before = serverState.tasksList.length;
    serverState.tasksList = serverState.tasksList.filter((t) => {
      if (retention === 0) return false;
      const ts = Date.parse(String(t.created_at || ''));
      return Number.isNaN(ts) || ts > cutoffMs;
    });
    const memPurged = before - serverState.tasksList.length;
    const dbPurged = store.purgeOldTaskRecords(retention);
    res.json({ purged_count: Math.max(memPurged, dbPurged), retention_days: retention });
  });

  return router;
}
