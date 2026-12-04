import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getOwnerUserId, requireAuth } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { parseBody } from '../security/validateRequest.ts';
import {
  AssistantCommandSchema,
  AssistantGovernanceSchema,
  AssistantPinSchema,
  AssistantVolumeClampSchema,
  AssistantYoutubeSearchSchema,
  AutomationOutboxAckSchema,
} from '../security/routeSchemas.ts';
import {
  ENRICHED_AGENT_PLAYBOOKS,
  HEALTH_INFO_DISCLAIMER_PT,
  adaptMaestroPlanOnFailure,
  buildExcelGenUiDashboard,
  buildProfessorLesson,
  evaluateQuickMathOrConversion,
  parseAutomationRule,
  reflectBeforeDelivery,
  routeMaestroCommand,
  selectCascadeTier,
  shouldCronRuleFireNow,
} from '../maestro/maestroEngine.ts';
import {
  OfflineBrainEngine,
  redactSensitivePiiForCloud,
  routeOfflineIntentBySimilarity,
  type AutonomyDialLevel,
  type PrivacyMode,
} from '../brain/offlineBrainEngine.ts';
import {
  callHomeAssistantService,
  controlSpotifyPlayback,
  describeMetaAccountSupport,
  fetchArxivPapers,
  fetchAwesomeApiRates,
  fetchBcbSelicSnapshot,
  fetchGmailRecentMessages,
  fetchGoogleCalendarEvents,
  fetchIbgeIpcaSnapshot,
  fetchOpenAlexWorks,
  fetchOpenFoodFactsProduct,
  fetchPubMedSummary,
  parseRssHeadlines,
  runAgentWebSearchFallback,
  searchYouTubeVideos,
} from '../integrations/domainConnectors.ts';
import { NotebookEngine } from '../notebooks/notebookEngine.ts';
import { generateAssistantReply } from '../maestro/assistantLlm.ts';
import {
  buildAssistantOrchestration,
  summarizeOrchestration,
  tryHandleAssistantControlCommand,
} from '../control-plane/assistantBridge.ts';
import { buildToolContext } from '../control-plane/controlPlaneRouter.ts';
import { buildMemoryContext, summarizeSession } from '../control-plane/memorySummarizer.ts';
import {
  ackAutomationOutboxItem,
  ensureAutomationExecutorSchema,
  executeAutomationRule,
  listAutomationOutbox,
} from '../maestro/automationExecutor.ts';
import {
  deleteAssistantSession,
  ensureAssistantSessionsSchema,
  extractAssistantReplyText,
  getAssistantSession,
  listAssistantSessions,
  loadAssistantHistory,
  normalizeAssistantSessionId,
  recordAssistantTurn,
} from '../maestro/assistantSessions.ts';
import {
  acquireSystemActionLock,
  buildLockWorkstationCommand,
  clampSystemVolume,
  protectSecretWithWindowsDpapi,
  releaseSystemActionLock,
  resolveAllowedAppLaunch,
  runUserModeWindowsDiagnostics,
  sanitizeWingetPackageId,
  sealCalmonVaultPin,
  searchWingetPackages,
  stripPinFromOutgoingText,
  verifyCalmonVaultPin,
  type SealedPinRecord,
} from '../system/itTechEngine.ts';
import {
  buildActionableMobileNotification,
  createCompanionPairingTicket,
  exchangePairingTicketForDeviceToken,
  verifyPersistentDeviceToken,
} from '../mobile/companionPairingEngine.ts';

export function createAssistantRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = Router();
  const db = deps.store.getDatabaseHandle();
  const offlineBrain = new OfflineBrainEngine(db);

  // A3 — sessões/histórico do HUD com tabelas dedicadas.
  ensureAssistantSessionsSchema(db);
  // A5 — outbox de ações de dispositivo disparadas por automações.
  ensureAutomationExecutorSchema(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_pin_vault (
      user_id TEXT PRIMARY KEY,
      hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assistant_lists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assistant_automations (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      trigger_type TEXT DEFAULT 'cron',
      rule_text TEXT DEFAULT '',
      user_id TEXT DEFAULT 'admin',
      last_run_at TEXT,
      decided_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assistant_entity_graph (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      relation TEXT NOT NULL,
      object TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Garante migração segura caso assistant_automations / assistant_pin_vault já existam sem as colunas extras
  for (const alterSql of [
    "ALTER TABLE assistant_automations ADD COLUMN trigger_type TEXT DEFAULT 'cron'",
    "ALTER TABLE assistant_automations ADD COLUMN rule_text TEXT DEFAULT ''",
    'ALTER TABLE assistant_automations ADD COLUMN last_run_at TEXT',
    "ALTER TABLE assistant_automations ADD COLUMN user_id TEXT DEFAULT 'admin'",
    'ALTER TABLE assistant_automation_runs ADD COLUMN status TEXT DEFAULT \'executed\'',
    "ALTER TABLE assistant_automation_runs ADD COLUMN action_kind TEXT DEFAULT ''",
    "ALTER TABLE assistant_automation_runs ADD COLUMN summary_pt TEXT DEFAULT ''",
    'ALTER TABLE assistant_automation_runs ADD COLUMN outbox_id TEXT',
    "ALTER TABLE assistant_automation_runs ADD COLUMN user_id TEXT DEFAULT 'admin'",
    'ALTER TABLE assistant_pin_vault ADD COLUMN dpapi_blob TEXT',
  ]) {
    try {
      db.exec(alterSql);
    } catch {
      // coluna já existe
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_companion_devices (
      device_token TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      paired_at TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      fired_at TEXT NOT NULL,
      user_id TEXT DEFAULT 'admin',
      status TEXT DEFAULT 'executed',
      action_kind TEXT DEFAULT '',
      summary_pt TEXT DEFAULT '',
      outbox_id TEXT
    )
  `);

  const automationDeps = {
    enqueueOfflineAction: (
      ownerId: string,
      entityType: 'nota' | 'tarefa' | 'lembrete' | 'memoria',
      payload: Record<string, unknown>
    ) => offlineBrain.enqueueOfflineAction(ownerId, entityType, payload),
  };

  // Executor real em background para automações cron aprovadas (avalia HH:MM e janela sem repetição no mesmo dia/minuto)
  setInterval(() => {
    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const rows = db
        .prepare(
          `SELECT id, rule_text, last_run_at, user_id FROM assistant_automations WHERE status = 'approved' AND trigger_type = 'cron'`
        )
        .all() as Array<{
        id: string;
        rule_text: string | null;
        last_run_at: string | null;
        user_id: string | null;
      }>;

      const updateLastRun = db.prepare(`UPDATE assistant_automations SET last_run_at = ? WHERE id = ?`);
      const insertRun = db.prepare(
        `INSERT INTO assistant_automation_runs
           (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const row of rows) {
        const ruleText = row.rule_text || '';
        if (!shouldCronRuleFireNow(ruleText, row.last_run_at, now)) continue;

        const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const ownerId = String(row.user_id || 'admin');
        let status = 'executed';
        let actionKind = 'desconhecida';
        let summaryPt = '';
        let outboxId: string | null = null;
        try {
          const result = executeAutomationRule(db, automationDeps, {
            automationId: row.id,
            userId: ownerId,
            ruleText,
            now,
          });
          status = result.status;
          actionKind = result.actionKind;
          summaryPt = result.summaryPt;
          outboxId = result.outboxId || null;
        } catch (err) {
          status = 'failed';
          summaryPt = `Falha ao executar: ${(err instanceof Error ? err.message : 'erro desconhecido').slice(0, 180)}`;
        }

        // Marca o horário mesmo em falha: evita disparos repetidos no mesmo minuto.
        updateLastRun.run(nowIso, row.id);
        insertRun.run(runId, row.id, ruleText, nowIso, ownerId, status, actionKind, summaryPt, outboxId);
      }
    } catch {
      // ignora se banco foi fechado nos testes
    }
  }, 30_000).unref();

  // Catálogo dos 18+ playbooks enriquecidos
  router.get('/assistant/playbooks', requireAuth, (_req: Request, res: Response) => {
    res.json({ playbooks: ENRICHED_AGENT_PLAYBOOKS });
  });

  const requireAuthOrCompanion: typeof requireAuth = (req, res, next) => {
    const deviceToken = String(req.headers['x-companion-device-token'] || '').trim();
    if (deviceToken) {
      if (verifyPersistentDeviceToken(deviceToken)) {
        next();
        return;
      }
      const persisted = db
        .prepare('SELECT device_id FROM assistant_companion_devices WHERE device_token = ?')
        .get(deviceToken) as { device_id: string } | undefined;
      if (persisted) {
        next();
        return;
      }
    }
    requireAuth(req, res, next);
  };

  type AssistantCommandInput = z.infer<typeof AssistantCommandSchema>;

  // Roteador unificado do Maestro (Economia, Ciência, Saúde, Notícias, Professor, Alexa, TI, Offline)
  const handleAssistantCommand = async (
    req: Request,
    res: Response,
    parsed: AssistantCommandInput,
    options: {
      onToken?: (chunk: string) => void;
      onToolStep?: (event: { tool: string; phase: 'start' | 'done'; summary: string }) => void;
    } = {}
  ): Promise<void> => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const rawPrompt = parsed.prompt;

    const strippedPin = stripPinFromOutgoingText(rawPrompt);
    const gov = offlineBrain.getGovernancePrefs(userId);
    const safePrompt =
      gov.privacyMode === 'hybrid_redacted'
        ? redactSensitivePiiForCloud(strippedPin)
        : strippedPin;
    const route = routeMaestroCommand(safePrompt);
    const cascadeTier = selectCascadeTier(safePrompt);

    // A3 — sessão/histórico. Com `sessionId` válido o backend:
    // 1. carrega o histórico persistido (quando o cliente não mandou um);
    // 2. grava o turno (prompt + resposta) antes de responder.
    // Qualquer falha de persistência é logada e nunca derruba a resposta.
    const assistantSessionId = normalizeAssistantSessionId(parsed.sessionId);
    if (assistantSessionId) {
      if (!Array.isArray(parsed.history) || parsed.history.length === 0) {
        parsed.history = loadAssistantHistory(db, userId, assistantSessionId, 16);
      }
      const sendJson = res.json.bind(res);
      res.json = ((payload: unknown) => {
        const body =
          payload && typeof payload === 'object'
            ? (payload as Record<string, unknown>)
            : { reply: String(payload ?? '') };
        if (body.sessionId === undefined) body.sessionId = assistantSessionId;
        try {
          recordAssistantTurn(db, {
            userId,
            sessionId: assistantSessionId,
            userPrompt: safePrompt,
            assistantReply: extractAssistantReplyText(body),
          });
        } catch (err) {
          console.warn(
            JSON.stringify({
              event: 'assistant.session_persist_error',
              reason: (err instanceof Error ? err.message : 'erro desconhecido')
                .replace(/\s+/g, ' ')
                .slice(0, 180),
            })
          );
        }
        return sendJson(body as never);
      }) as Response['json'];

      // Memória longa: a partir de 8 turnos, consolida um resumo durável.
      // Local, determinístico e sem bloquear a resposta em caso de falha.
      if (Array.isArray(parsed.history) && parsed.history.length >= 8) {
        try {
          const turns = (parsed.history as Array<{ role?: unknown; content?: unknown }>)
            .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant'))
            .map((turn) => ({
              role: turn.role === 'assistant' ? ('assistant' as const) : ('user' as const),
              content: String(turn.content || ''),
            }))
            .filter((turn) => turn.content.trim().length > 0)
            .concat([{ role: 'user' as const, content: safePrompt }]);
          summarizeSession({ userId, sessionId: assistantSessionId, turns });
        } catch {
          // Resumo é otimização de contexto; nunca interrompe o turno.
        }
      }
    }

    // 4. Plano multi-agente: o Modo Assistente usa o MESMO catálogo do Chat.
    const orchestrationPlan = buildAssistantOrchestration(safePrompt, parsed.assistantName);
    const orchestration = summarizeOrchestration(orchestrationPlan);
    const resJsonWithOrchestration = res.json.bind(res);
    res.json = ((payload: unknown) => {
      const body: Record<string, unknown> =
        payload && typeof payload === 'object'
          ? { ...(payload as Record<string, unknown>) }
          : { reply: String(payload ?? '') };
      if (body.orchestration === undefined) body.orchestration = orchestration;
      return resJsonWithOrchestration(body as never);
    }) as Response['json'];

    // Contexto único do turno: usado tanto pelo registry determinístico quanto
    // pelo tool-calling nativo do LLM. Papel/autonomia vêm da sessão autenticada.
    const toolContext = buildToolContext(req, {
      store: deps.store,
      source: 'chat',
      sessionId: parsed.sessionId,
    });

    // 5. Comandos de Studio: resolvidos pelo registry e executados pelo Gateway.
    // Só intercepta quando o Maestro não tem uma rota de ação específica.
    if (route.actionKind === 'chat') {
      const control = await tryHandleAssistantControlCommand({
        req,
        store: deps.store,
        prompt: safePrompt,
        ctx: toolContext,
        sessionId: parsed.sessionId,
      });
      if (control.handled) {
        res.json({
          route,
          cascadeTier,
          reply: control.reply || 'Comando processado.',
          control: {
            status: control.status,
            commandId: control.commandId,
            confidence: control.confidence,
            capabilityId: control.result?.capabilityId,
            undoId: control.result?.undoId,
            approval: control.result?.approval,
          },
          // Reaproveita o card de aprovação existente, mas com origem explícita
          // para a UI decidir pelo endpoint do Control Plane.
          ...(control.result?.approval
            ? {
                pendingApproval: {
                  id: control.result.approval.id,
                  titlePt: control.result.approval.title,
                  dryRunPreviewPt: control.result.approval.summary,
                  actionKind: control.result.approval.capabilityId,
                  status: control.result.approval.status,
                  source: 'control_plane',
                },
              }
            : {}),
          ...(control.disambiguation ? { disambiguation: control.disambiguation } : {}),
        });
        return;
      }
    }

    if (gov.privacyMode === 'air_gapped') {
      const cached = offlineBrain.querySemanticCache(userId, safePrompt);
      const localIntent = routeOfflineIntentBySimilarity(safePrompt);
      if (cached) {
        res.json({
          route,
          cascadeTier: 'local_fast',
          offlineCacheHit: true,
          reply: `${cached.answer} (Modo 100% Local Air-Gapped)`,
        });
        return;
      }
      if (route.actionKind !== 'alexa_calculo' && route.actionKind !== 'alexa_lista' && route.actionKind !== 'alexa_timer') {
        offlineBrain.appendPrivacyAudit(userId, 'air_gapped_block', `Bloqueado acesso externo: ${route.actionKind}`);
        res.json({
          route,
          cascadeTier: 'local_fast',
          reply: localIntent
            ? `Modo 100% Local ativo (intenção: ${localIntent.intent}). Consultas externas bloqueadas por privacidade.`
            : 'Modo 100% Local (Air-Gapped) ativo. Nenhuma informação foi enviada para a nuvem.',
        });
        return;
      }
    }
    const entityContext = db
      .prepare(
        'SELECT subject, relation, object FROM assistant_entity_graph WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5'
      )
      .all(userId) as Array<{ subject: string; relation: string; object: string }>;

    if (route.disambiguation) {
      res.json({
        route,
        cascadeTier,
        entityContext,
        reply: route.disambiguation.questionPt,
        disambiguation: route.disambiguation,
      });
      return;
    }

    if (route.actionKind === 'professor') {
      const professorLesson = buildProfessorLesson(safePrompt);
      try {
        const nb = new NotebookEngine(db);
        const folders = nb.listFolders(userId);
        for (const f of folders.slice(0, 3)) {
          const hits = nb.searchSourcesHybrid(userId, f.id, professorLesson.topic, 1);
          if (hits.length > 0) {
            professorLesson.scaffoldingSteps.push(
              `Material da sua pasta "${f.name}": ${hits[0].excerpt.slice(0, 140)}...`
            );
            break;
          }
        }
      } catch {
        // segue sem material local
      }
      let youtubeEmbedUrl: string | undefined;
      if (process.env.YOUTUBE_API_KEY) {
        try {
          const yt = await searchYouTubeVideos(professorLesson.topic, process.env.YOUTUBE_API_KEY, 1);
          const ytUrl = yt.items[0]?.url || '';
          const vMatch = /[?&]v=([a-zA-Z0-9_-]{6,15})/.exec(ytUrl);
          if (vMatch?.[1]) {
            youtubeEmbedUrl = `https://www.youtube-nocookie.com/embed/${vMatch[1]}`;
          }
        } catch {
          // fallback para link de busca
        }
      }
      res.json({
        route,
        cascadeTier,
        entityContext,
        reply: `Modo Professor (${professorLesson.subjectPt}): ${professorLesson.scaffoldingSteps[0]}`,
        professorLesson: { ...professorLesson, ...(youtubeEmbedUrl ? { youtubeEmbedUrl } : {}) },
        card: {
          id: `prof_${Date.now()}`,
          kind: 'observacoes',
          title: `Aula: ${professorLesson.topic}`,
          badge: 'Modo Professor',
          summary: professorLesson.scaffoldingSteps.join(' '),
          sourceLabel: 'Professor Interativo Calmon',
          timestampLabel: 'Agora',
        },
      });
      return;
    }

    if (route.actionKind === 'alexa_timer') {
      const mins = route.timerMinutes || 25;
      res.json({
        route,
        cascadeTier,
        reply: `Timer de ${mins} minuto(s) iniciado agora.`,
        timerSeconds: mins * 60,
        card: {
          id: `timer_${Date.now()}`,
          kind: 'pomodoro',
          title: `Timer (${mins} min)`,
          badge: 'Timer Ativo',
          summary: `Contagem regressiva de ${mins} minuto(s) em andamento.`,
          timerSeconds: mins * 60,
          sourceLabel: 'Relógio Calmon',
          timestampLabel: 'Agora',
        },
      });
      return;
    }

    if (route.actionKind === 'rotina_encadeada') {
      const isAula = route.routineId === 'modo_aula';
      res.json({
        route,
        cascadeTier,
        reply: isAula
          ? 'Modo Aula ativado: abrindo suas pastas de estudo e preparando o Professor Interativo.'
          : 'Modo Dev ativado: convocando Arquitetura & Coding e abrindo o ambiente de desenvolvimento.',
        routineTargetTab: isAula ? 'knowledge' : 'coding',
      });
      return;
    }

    if (route.actionKind === 'excel_dashboard') {
      const sampleRows = Array.isArray(req.body?.rows)
        ? (req.body.rows as Array<Record<string, string | number>>)
        : [
            { label: 'Jan', valor: 12400 },
            { label: 'Fev', valor: 15800 },
            { label: 'Mar', valor: 14200 },
            { label: 'Abr', valor: 18900 },
          ];
      const genUiDashboard = buildExcelGenUiDashboard('Dashboard Analítico', sampleRows, 'label', 'valor');
      res.json({
        route,
        reply: `Dashboard gerado pelo Especialista em Dados (${genUiDashboard.rowCount} registros, total ${genUiDashboard.kpis[0]?.value}).`,
        genUiDashboard,
      });
      return;
    }

    if (route.actionKind === 'alexa_app') {
      const appCheck = resolveAllowedAppLaunch(safePrompt);
      if (appCheck.allowed && appCheck.target) {
        res.json({
          route,
          reply: `Abrindo ${appCheck.target}...`,
          electronAction: { type: 'openApp', target: appCheck.target },
        });
        return;
      }
    }

    if (route.actionKind === 'alexa_volume') {
      const lowerVol = safePrompt.toLowerCase();
      const direction =
        lowerVol.includes('silenc') || lowerVol.includes('mudo')
          ? 'mute'
          : lowerVol.includes('aument') || lowerVol.includes('subir')
            ? 'up'
            : 'down';
      res.json({
        route,
        reply:
          direction === 'mute'
            ? 'Silenciando o áudio do computador.'
            : direction === 'up'
              ? 'Aumentando o volume do computador.'
              : 'Diminuindo o volume do computador.',
        electronAction: { type: 'volume', direction },
      });
      return;
    }

    if (route.requiresApproval) {
      const isLock = /\bbloquear\b/i.test(safePrompt);
      const isWinget = /\b(instalar|winget)\b/i.test(safePrompt);
      const pkgMatch = /(?:instalar|winget)\s+(?:o\s+programa\s+)?([A-Za-z0-9._-]{2,60})/i.exec(safePrompt);
      const safePkg = pkgMatch ? sanitizeWingetPackageId(pkgMatch[1]) : null;
      const isUacRepair = /\b(driver|windows update)\b/i.test(safePrompt);
      const parsedRule = route.actionKind === 'automacao_rascunho' ? parseAutomationRule(safePrompt) : null;
      const electronAction = isLock
        ? { type: 'lockWorkstation' as const }
        : isWinget && safePkg
          ? { type: 'wingetInstall' as const, target: safePkg }
          : isUacRepair
            ? { type: 'uacRepair' as const, target: 'windows_update' }
            : undefined;
      res.json({
        route,
        cascadeTier,
        reply: isLock
          ? 'Bloqueio do computador pronto. Confirme para executar agora.'
          : parsedRule?.dryRunPreviewPt || route.dryRunPreviewPt || 'Ação aguardando sua autorização.',
        pendingApproval: {
          id: `apr_${Date.now()}`,
          titlePt: route.specialistLabelPt,
          dryRunPreviewPt: parsedRule?.dryRunPreviewPt || route.dryRunPreviewPt || safePrompt,
          actionKind: route.actionKind,
          status: 'pending',
          ...(parsedRule ? { rule: parsedRule } : {}),
        },
        ...(electronAction ? { electronAction } : {}),
      });
      return;
    }

    if (route.actionKind === 'gerar_midia') {
      const nb = new NotebookEngine(db);
      const folders = nb.listFolders(userId);
      const targetFolder = folders[0] || nb.createFolder(userId, { name: 'Mídia Gerada', color_hex: '#8b5cf6' });
      let imageUrl = '';
      let sourceProvider = 'Estúdio Visual Calmon';
      if (process.env.OPENAI_API_KEY) {
        try {
          const imgResp = await fetch('https://api.openai.com/v1/images/generations', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ model: 'gpt-image-1', prompt: safePrompt, size: '1024x1024' }),
            signal: AbortSignal.timeout(15_000),
          });
          if (imgResp.ok) {
            const imgData = (await imgResp.json()) as { data?: Array<{ url?: string; b64_json?: string }> };
            const first = imgData.data?.[0];
            if (first?.url) imageUrl = first.url;
            else if (first?.b64_json) imageUrl = `data:image/png;base64,${first.b64_json}`;
            sourceProvider = 'OpenAI Image Gen';
          }
        } catch {
          // fallback SVG abaixo
        }
      }
      if (!imageUrl) {
        const safeLabel = safePrompt.replace(/[<>&"]/g, '').slice(0, 42);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="220" viewBox="0 0 480 220"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e1b4b"/></linearGradient></defs><rect width="480" height="220" rx="16" fill="url(#g)"/><circle cx="240" cy="95" r="44" fill="none" stroke="#38bdf8" stroke-width="3"/><text x="240" y="175" text-anchor="middle" fill="#e2e8f0" font-size="14" font-family="sans-serif">${safeLabel}</text></svg>`;
        imageUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
      }
      nb.addSource(userId, targetFolder.id, {
        title: `Mídia: ${safePrompt.slice(0, 40)}`,
        source_type: 'texto',
        content: `Mídia gerada para "${safePrompt}" via ${sourceProvider}.`,
      });
      res.json({
        route,
        cascadeTier,
        reply: `Mídia gerada e salva na pasta "${targetFolder.name}".`,
        card: {
          id: `media_${Date.now()}`,
          kind: 'midia',
          title: 'Mídia Gerada',
          badge: 'Mídia',
          summary: `Salva automaticamente na pasta "${targetFolder.name}".`,
          imageUrl,
          sourceLabel: sourceProvider,
          timestampLabel: 'Agora',
        },
      });
      return;
    }

    if (route.actionKind === 'criar_workspace') {
      const nameMatch = /(?:chamado|nome|projeto|workspace|pasta)\s+["']?([A-Za-zÀ-ÿ0-9 _-]{2,50})["']?/i.exec(
        safePrompt
      );
      const projectName = (nameMatch?.[1] || 'Novo Projeto').trim();
      const nb = new NotebookEngine(db);
      const folder = nb.createFolder(userId, { name: projectName, color_hex: '#38bdf8' });
      res.json({
        route,
        reply: `Projeto/pasta "${folder.name}" criado no Studio pela equipe de Arquitetura & Coding.`,
        card: {
          id: `ws_${Date.now()}`,
          kind: 'observacoes',
          title: `Workspace: ${folder.name}`,
          badge: 'Arquitetura',
          summary: `Pasta inteligente criada e pronta para fontes, código e entregas.`,
          sourceLabel: 'Maestro Calmon',
          timestampLabel: 'Agora',
        },
      });
      return;
    }

    if (route.actionKind === 'alexa_calculo') {
      const calcReply = evaluateQuickMathOrConversion(safePrompt);
      if (calcReply) {
        res.json({ route, cascadeTier, reply: calcReply });
        return;
      }
    }

    if (route.actionKind === 'alexa_lista') {
      const id = `lst_${Date.now()}`;
      db.prepare('INSERT INTO assistant_lists (id, user_id, text, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        userId,
        safePrompt,
        new Date().toISOString()
      );
      res.json({
        route,
        reply: `Anotado na sua lista: "${safePrompt}".`,
      });
      return;
    }

    // 1. Economia real (AwesomeAPI Dólar/Euro, BCB Selic e IBGE IPCA)
    if (route.actionKind === 'economia') {
      try {
        const useCambio = /\b(dolar|euro|cambio|cotacao)\b/i.test(safePrompt);
        const useIbge = /\b(ipca|inflacao|ibge)\b/i.test(safePrompt);
        const card = useCambio
          ? await fetchAwesomeApiRates()
          : useIbge
            ? await fetchIbgeIpcaSnapshot()
            : await fetchBcbSelicSnapshot();
        const reflected = reflectBeforeDelivery('economia', card.summary);
        offlineBrain.storeSemanticCache(userId, safePrompt, reflected.refinedText, card.source);
        res.json({
          route,
          reply: reflected.refinedText,
          card: {
            id: `eco_${Date.now()}`,
            kind: 'observacoes',
            title: 'Panorama Econômico',
            badge: 'Economia',
            summary: reflected.refinedText,
            deltaText: card.items[0]?.delta,
            sourceLabel: card.source,
            timestampLabel: card.timestamp,
          },
        });
        return;
      } catch (err) {
        const adapted = adaptMaestroPlanOnFailure(
          'Economia',
          err instanceof Error ? err.message : 'network'
        );
        const cached = offlineBrain.querySemanticCache(userId, safePrompt);
        if (cached) {
          res.json({
            route,
            reply: `${cached.answer} (${adapted.notePt})`,
            offlineCacheHit: true,
          });
          return;
        }
      }
    }

    // 2. Ciência real (arXiv, PubMed e OpenAlex)
    if (route.actionKind === 'ciencia') {
      try {
        const card = /\barxiv\b/i.test(safePrompt)
          ? await fetchArxivPapers(safePrompt, 3)
          : /\bpubmed\b/i.test(safePrompt)
            ? await fetchPubMedSummary(safePrompt, 3)
            : await fetchOpenAlexWorks(safePrompt, 3);
        offlineBrain.storeSemanticCache(userId, safePrompt, card.summary, card.source);
        res.json({
          route,
          reply: card.summary,
          card: {
            id: `sci_${Date.now()}`,
            kind: 'noticias',
            title: 'Pesquisa Científica',
            badge: 'Ciência',
            summary: card.items.map((i) => `${i.label}: ${i.value}`).join(' • ') || card.summary,
            sourceLabel: card.source,
            timestampLabel: 'Agora',
          },
        });
        return;
      } catch {
        // fallback abaixo
      }
    }

    // 3. Saúde & Nutrição (Open Food Facts + Disclaimer)
    if (route.actionKind === 'saude') {
      const barcodeMatch = /\b\d{8,14}\b/.exec(safePrompt);
      if (barcodeMatch) {
        try {
          const card = await fetchOpenFoodFactsProduct(barcodeMatch[0]);
          res.json({
            route,
            reply: `${card.summary} ${HEALTH_INFO_DISCLAIMER_PT}`,
            card: {
              id: `health_${Date.now()}`,
              kind: 'observacoes',
              title: 'Nutrição & Bem-Estar',
              badge: 'Saúde',
              summary: `${card.summary}\n${HEALTH_INFO_DISCLAIMER_PT}`,
              sourceLabel: card.source,
              timestampLabel: 'Agora',
            },
          });
          return;
        } catch {
          // fallback
        }
      }
    }

    // 4. Notícias reais (RSS G1 Tecnologia/Economia fallback)
    if (route.actionKind === 'noticias_voz') {
      try {
        const rssResp = await fetch('https://g1.globo.com/rss/g1/tecnologia/', {
          signal: AbortSignal.timeout(5000),
        });
        if (rssResp.ok) {
          const xml = await rssResp.text();
          const headlines = parseRssHeadlines(xml, 4);
          if (headlines.length > 0) {
            const spoken =
              'Aqui estão as principais notícias de hoje: ' +
              headlines.map((h, i) => `${i + 1}: ${h.title}`).join('. ');
            res.json({
              route,
              reply: spoken,
              card: {
                id: `news_${Date.now()}`,
                kind: 'noticias',
                title: 'Notícias em Voz Alta',
                badge: 'Notícias',
                summary: headlines.map((h) => `• ${h.title}`).join('\n'),
                sourceLabel: 'RSS G1 Tecnologia',
                timestampLabel: 'Agora',
              },
            });
            return;
          }
        }
      } catch {
        // fallback para cache offline abaixo
      }
    }

    // 4.2 Clima ao vivo (Open-Meteo)
    if (route.actionKind === 'clima') {
      try {
        const wResp = await fetch(
          'https://api.open-meteo.com/v1/forecast?latitude=-23.55&longitude=-46.63&current_weather=true',
          { signal: AbortSignal.timeout(4500) }
        );
        if (wResp.ok) {
          const wData = (await wResp.json()) as { current_weather?: { temperature?: number; windspeed?: number } };
          const temp = wData.current_weather?.temperature;
          const wind = wData.current_weather?.windspeed;
          const summary =
            temp !== undefined
              ? `Temperatura atual: ${temp}°C com ventos de ${wind ?? '--'} km/h.`
              : 'Previsão do tempo sincronizada.';
          res.json({
            route,
            cascadeTier,
            reply: summary,
            card: {
              id: `clima_${Date.now()}`,
              kind: 'clima',
              title: 'Clima Agora',
              badge: 'Clima',
              summary,
              sourceLabel: 'Open-Meteo',
              timestampLabel: 'Agora',
            },
          });
          return;
        }
      } catch {
        // fallback abaixo
      }
    }

    // 4.3 Casa Inteligente (Home Assistant)
    if (route.actionKind === 'iot_casa') {
      const haUrl = process.env.HOME_ASSISTANT_URL || '';
      const haToken = process.env.HOME_ASSISTANT_TOKEN || '';
      if (haUrl && haToken) {
        const isOff = /\b(apaga|desliga)\b/i.test(safePrompt);
        try {
          await callHomeAssistantService(haUrl, haToken, 'light', isOff ? 'turn_off' : 'turn_on', 'light.sala');
          res.json({
            route,
            cascadeTier,
            reply: isOff ? 'Luzes desligadas via Home Assistant.' : 'Luzes ligadas via Home Assistant.',
          });
          return;
        } catch {
          // fallback abaixo
        }
      }
      res.json({
        route,
        cascadeTier,
        reply: 'Conector Home Assistant pronto. Configure HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN ou use /assistant/connectors/home-assistant.',
      });
      return;
    }

    // 4.5 Controle de Mídia (passar de música, anterior, pausar, Spotify e YouTube)
    if (route.actionKind === 'alexa_midia') {
      const lowerMidia = safePrompt.toLowerCase();
      if (/\b(passar|proxima|próxima|avancar|avançar|pausa|pausar|anterior|voltar|continuar)\b/.test(lowerMidia)) {
        const key =
          lowerMidia.includes('passar') || lowerMidia.includes('prox') || lowerMidia.includes('próx') || lowerMidia.includes('avanc')
            ? 'next'
            : lowerMidia.includes('anterior') || lowerMidia.includes('voltar')
              ? 'prev'
              : 'play_pause';
        const spotifyToken = String(req.body?.spotifyToken || process.env.SPOTIFY_ACCESS_TOKEN || '');
        if (spotifyToken) {
          void controlSpotifyPlayback(
            spotifyToken,
            key === 'next' ? 'next' : key === 'prev' ? 'prev' : 'pause'
          ).catch(() => {});
        }
        res.json({
          route,
          cascadeTier,
          reply:
            key === 'next'
              ? 'Avançando para a próxima música.'
              : key === 'prev'
                ? 'Voltando para a faixa anterior.'
                : 'Alternando reprodução/pausa da mídia.',
          electronAction: { type: 'mediaKey', key },
        });
        return;
      }

      if (lowerMidia.includes('youtube')) {
        const ytQuery = safePrompt
          .replace(/^(calmon,?\s*)?(pesquise|busca|toca|toque|abre)\s*(o\s*video|o\s*vídeo|no\s*youtube)?/gi, '')
          .replace(/\bno youtube\b/gi, '')
          .trim() || safePrompt;
        const ytApiKey = process.env.YOUTUBE_API_KEY || '';
        if (ytApiKey) {
          try {
            const ytCard = await searchYouTubeVideos(ytQuery, ytApiKey, 3);
            const firstUrl = ytCard.items[0]?.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`;
            res.json({
              route,
              cascadeTier,
              reply: `${ytCard.summary} Primeiro resultado: ${ytCard.items[0]?.value || ytQuery}.`,
              card: {
                id: `yt_${Date.now()}`,
                kind: 'midia',
                title: `YouTube: ${ytQuery}`,
                badge: 'YouTube',
                summary: ytCard.items.map((i) => `• ${i.value}`).join('\n') || ytCard.summary,
                linkUrl: firstUrl,
                sourceLabel: ytCard.source,
                timestampLabel: 'Agora',
              },
            });
            return;
          } catch {
            // fallback para link direto abaixo
          }
        }
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`;
        res.json({
          route,
          cascadeTier,
          reply: `Pesquisa preparada no YouTube para "${ytQuery}".`,
          card: {
            id: `yt_${Date.now()}`,
            kind: 'midia',
            title: `YouTube: ${ytQuery}`,
            badge: 'YouTube',
            summary: `Clique para abrir e reproduzir "${ytQuery}" no YouTube.`,
            linkUrl: searchUrl,
            sourceLabel: 'YouTube',
            timestampLabel: 'Agora',
          },
        });
        return;
      }

      const songQuery = safePrompt
        .replace(/^(calmon,?\s*)?(toca|toque|reproduz|ouvir)\s*(a\s*musica|a\s*música)?/gi, '')
        .replace(/\bno spotify\b/gi, '')
        .trim() || safePrompt;
      res.json({
        route,
        cascadeTier,
        reply: `Abrindo "${songQuery}" no Spotify.`,
        electronAction: { type: 'openApp', target: 'spotify:' },
        card: {
          id: `sp_${Date.now()}`,
          kind: 'midia',
          title: `Spotify: ${songQuery}`,
          badge: 'Spotify',
          summary: `Reprodução solicitada para "${songQuery}".`,
          linkUrl: `https://open.spotify.com/search/${encodeURIComponent(songQuery)}`,
          sourceLabel: 'Spotify',
          timestampLabel: 'Agora',
        },
      });
      return;
    }

    // 5. Fallback para Cache Semântico Offline (sem LLM)
    const cached = offlineBrain.querySemanticCache(userId, safePrompt);
    if (cached) {
      res.json({
        route,
        reply: `${cached.answer}`,
        offlineCacheHit: true,
        sourceLabel: cached.sourceLabel,
      });
      return;
    }

    // 5b. Resposta conversacional real via LLM configurado (A1).
    // Respeita o modo Air-Gapped (nunca sai da máquina) e cai de volta para as
    // regras determinísticas se não houver provedor ou se ele falhar.
    const llmReply = await generateAssistantReply({
      req,
      store: deps.store,
      userId,
      prompt: safePrompt,
      history: parsed.history,
      assistantName: parsed.assistantName,
      specialistLabelPt: route.specialistLabelPt,
      privacyMode: gov.privacyMode,
      orchestration: orchestrationPlan,
      toolContext,
      memorySummary: assistantSessionId ? buildMemoryContext(userId, assistantSessionId) : undefined,
      onToolStep: options.onToolStep,
      onToken: options.onToken,
    });
    if (llmReply) {
      try {
        offlineBrain.storeSemanticCache(
          userId,
          safePrompt,
          llmReply.text,
          `LLM: ${llmReply.provider}`
        );
      } catch {
        // Cache é otimização; nunca bloqueia a resposta.
      }
      res.json({
        route,
        cascadeTier,
        entityContext,
        reply: llmReply.text,
        llm: {
          provider: llmReply.provider,
          model: llmReply.modelUsed,
          latencyMs: llmReply.latencyMs,
          ...(llmReply.toolCalls?.length ? { toolCalls: llmReply.toolCalls } : {}),
        },
      });
      return;
    }

    // 6. Web Search Fallback automático (Wikipedia PT-BR + DuckDuckGo) quando não há evidência local
    if (safePrompt.length >= 6) {
      const webCard = await runAgentWebSearchFallback(safePrompt);
      if (webCard) {
        const topItem = webCard.items[0];
        db.prepare(
          'INSERT OR REPLACE INTO assistant_entity_graph (id, user_id, subject, relation, object, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(
          `ent_${Date.now()}`,
          userId,
          topItem?.label || safePrompt.slice(0, 40),
          'pesquisado_em',
          webCard.source,
          new Date().toISOString()
        );
        offlineBrain.storeSemanticCache(userId, safePrompt, webCard.summary, webCard.source);
        res.json({
          route,
          reply: `${webCard.summary} (Fonte: ${webCard.source})`,
          card: {
            id: `web_${Date.now()}`,
            kind: 'noticias',
            title: topItem?.label || 'Pesquisa Web',
            badge: 'Busca Web',
            summary: webCard.summary,
            linkUrl: topItem?.url,
            sourceLabel: webCard.source,
            timestampLabel: 'Agora',
          },
        });
        return;
      }
    }

    res.json({
      route,
      reply:
        route.dryRunPreviewPt ||
        `Especialista ativo: ${route.specialistLabelPt}. Comando encaminhado ao Maestro.`,
    });
  };

  router.post('/assistant/command', requireAuthOrCompanion, async (req: Request, res: Response) => {
    const parsed = parseBody(AssistantCommandSchema, req, res);
    if (!parsed) return;
    await handleAssistantCommand(req, res, parsed);
  });

  // Streaming SSE do assistente (A2). Reaproveita exatamente o mesmo pipeline do
  // /assistant/command: comandos determinísticos viram um único evento `final`,
  // enquanto respostas de LLM chegam incrementalmente via evento `token`.
  router.post(
    '/assistant/command/stream',
    requireAuthOrCompanion,
    async (req: Request, res: Response) => {
      const parsed = parseBody(AssistantCommandSchema, req, res);
      if (!parsed) return;

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      let finished = false;
      const sendEvent = (payload: Record<string, unknown>): void => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      // O pipeline só entrega o payload final através de `res.json`. Redireciona
      // para o evento `final` mantendo `token` como canal incremental.
      const streamResponse = Object.create(res) as Response;
      streamResponse.json = ((payload: Record<string, unknown>) => {
        finished = true;
        sendEvent({ type: 'final', ...payload });
        if (!res.writableEnded) res.end();
        return streamResponse;
      }) as Response['json'];

      try {
        await handleAssistantCommand(req, streamResponse, parsed, {
          onToken: (chunk) => {
            if (chunk) sendEvent({ type: 'token', chunk });
          },
          onToolStep: (event) => {
            sendEvent({ type: 'tool', ...event });
          },
        });
        if (!finished && !res.writableEnded) {
          sendEvent({ type: 'error', detail: 'O assistente não produziu resposta.' });
          res.end();
        }
      } catch (err) {
        console.warn(
          JSON.stringify({
            event: 'assistant.stream_error',
            reason: (err instanceof Error ? err.message : 'erro desconhecido')
              .replace(/\s+/g, ' ')
              .slice(0, 180),
          })
        );
        sendEvent({ type: 'error', detail: 'Falha ao processar o comando.' });
        if (!res.writableEnded) res.end();
      }
    }
  );

  // A3 — sessões/histórico do Modo Assistente.
  router.get('/assistant/sessions', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
    res.json({ sessions: listAssistantSessions(db, userId, limit) });
  });

  router.get('/assistant/sessions/:sessionId', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const sessionId = normalizeAssistantSessionId(req.params.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: 'invalid_session_id' });
      return;
    }
    const rawLimit = Number(req.query.messageLimit);
    const detail = getAssistantSession(
      db,
      userId,
      sessionId,
      Number.isFinite(rawLimit) ? rawLimit : 200
    );
    if (!detail) {
      res.status(404).json({ error: 'session_not_found' });
      return;
    }
    res.json(detail);
  });

  router.delete('/assistant/sessions/:sessionId', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const sessionId = normalizeAssistantSessionId(req.params.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: 'invalid_session_id' });
      return;
    }
    const deleted = deleteAssistantSession(db, userId, sessionId);
    if (!deleted) {
      res.status(404).json({ error: 'session_not_found' });
      return;
    }
    res.json({ deleted: true, sessionId });
  });

  // Dashboard GenUI de Excel/CSV (suporta rows JSON ou fileBase64 .xlsx via exceljs)
  router.post('/assistant/excel-dashboard', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      title?: string;
      rows?: Array<Record<string, string | number>>;
      fileBase64?: string;
      labelKey?: string;
      valueKey?: string;
    };
    let rows = Array.isArray(body.rows) ? body.rows : [];
    if (body.fileBase64 && rows.length === 0) {
      try {
        const ExcelJS = await import('exceljs');
        const WorkbookCtor =
          (ExcelJS as unknown as { Workbook?: new () => any; default?: { Workbook?: new () => any } }).Workbook ||
          (ExcelJS as unknown as { default?: { Workbook?: new () => any } }).default?.Workbook;
        if (WorkbookCtor) {
          const wb = new WorkbookCtor();
          await wb.xlsx.load(Buffer.from(body.fileBase64, 'base64'));
          const sheet = wb.worksheets[0];
          if (sheet) {
            const parsed: Array<Record<string, string | number>> = [];
            sheet.eachRow((row: any, rowNumber: number) => {
              if (rowNumber === 1 || parsed.length >= 100) return;
              const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
              const label = String(vals[0] ?? `Linha ${rowNumber}`).trim();
              const valor = Number(String(vals[1] ?? 0).replace(',', '.')) || 0;
              if (label) parsed.push({ label, valor });
            });
            rows = parsed;
          }
        }
      } catch {
        // mantém rows vazio
      }
    }
    const dashboard = buildExcelGenUiDashboard(
      body.title || 'Dashboard de Dados',
      rows,
      body.labelKey || 'label',
      body.valueKey || 'valor'
    );
    res.json({ dashboard });
  });

  // Disparo por webhook HTTP assinado para automação já aprovada
  router.post('/assistant/automations/webhook/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const secret = process.env.CALMON_WEBHOOK_SECRET || '';
    if (secret) {
      const sig = String(req.headers['x-calmon-signature'] || '');
      const expected = crypto
        .createHmac('sha256', secret)
        .update(JSON.stringify(req.body || {}))
        .digest('hex');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ detail: 'Assinatura HMAC de webhook inválida.' });
        return;
      }
    }
    const row = db
      .prepare('SELECT id, status, rule_text, user_id FROM assistant_automations WHERE id = ?')
      .get(id) as
      | { id: string; status: string; rule_text: string | null; user_id: string | null }
      | undefined;
    if (!row || row.status !== 'approved') {
      res.status(403).json({ detail: 'Automação não encontrada ou não autorizada.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const ownerId = String(row.user_id || 'admin');
    const ruleText = row.rule_text || '';
    let execution;
    try {
      execution = executeAutomationRule(db, automationDeps, {
        automationId: id,
        userId: ownerId,
        ruleText,
        now: new Date(nowIso),
      });
    } catch (err) {
      execution = {
        status: 'failed' as const,
        actionKind: 'desconhecida' as const,
        summaryPt: `Falha ao executar: ${(err instanceof Error ? err.message : 'erro desconhecido').slice(0, 180)}`,
      };
    }

    db.prepare('UPDATE assistant_automations SET last_run_at = ? WHERE id = ?').run(nowIso, id);
    db.prepare(
      `INSERT INTO assistant_automation_runs
         (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      id,
      ruleText,
      nowIso,
      ownerId,
      execution.status,
      execution.actionKind,
      execution.summaryPt,
      execution.outboxId || null
    );

    res.json({
      triggered: true,
      id,
      receivedAt: nowIso,
      execution,
    });
  });

  router.get('/assistant/automations', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const items = db
      .prepare(
        `SELECT id, status, trigger_type, rule_text, user_id, last_run_at, decided_at
         FROM assistant_automations
         WHERE user_id = ?
         ORDER BY decided_at DESC
         LIMIT 50`
      )
      .all(ownerId);
    res.json({ automations: items });
  });

  router.get('/assistant/automations/runs', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const runs = db
      .prepare(
        `SELECT id, automation_id, rule_text, fired_at, status, action_kind, summary_pt, outbox_id
         FROM assistant_automation_runs
         WHERE user_id = ?
         ORDER BY fired_at DESC
         LIMIT 30`
      )
      .all(ownerId);
    res.json({ runs });
  });

  // Execução manual (útil para testar a regra antes do próximo horário).
  router.post('/assistant/automations/:id/run', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const ownerId = String(getOwnerUserId(req) || 'admin');
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'invalid_automation_id' });
      return;
    }
    const row = db
      .prepare(
        'SELECT id, status, rule_text, user_id FROM assistant_automations WHERE id = ? AND user_id = ?'
      )
      .get(id, ownerId) as
      | { id: string; status: string; rule_text: string | null; user_id: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'automation_not_found' });
      return;
    }
    if (row.status !== 'approved') {
      res.status(409).json({ error: 'automation_not_approved' });
      return;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const ruleText = row.rule_text || '';
    let execution;
    try {
      execution = executeAutomationRule(db, automationDeps, {
        automationId: id,
        userId: ownerId,
        ruleText,
        now,
      });
    } catch (err) {
      execution = {
        status: 'failed' as const,
        actionKind: 'desconhecida' as const,
        summaryPt: `Falha ao executar: ${(err instanceof Error ? err.message : 'erro desconhecido').slice(0, 180)}`,
      };
    }

    db.prepare('UPDATE assistant_automations SET last_run_at = ? WHERE id = ?').run(nowIso, id);
    db.prepare(
      `INSERT INTO assistant_automation_runs
         (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      id,
      ruleText,
      nowIso,
      ownerId,
      execution.status,
      execution.actionKind,
      execution.summaryPt,
      execution.outboxId || null
    );

    res.json({ id, executedAt: nowIso, execution });
  });

  // Ações de dispositivo aguardando o cliente (HUD/desktop) executar e confirmar.
  router.get('/assistant/automations/outbox', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const rawLimit = Number(req.query.limit);
    res.json({
      actions: listAutomationOutbox(db, ownerId, Number.isFinite(rawLimit) ? rawLimit : 20),
    });
  });

  router.post(
    '/assistant/automations/outbox/:id/ack',
    requireAuth,
    (req: Request, res: Response) => {
      const ownerId = String(getOwnerUserId(req) || 'admin');
      const id = String(req.params.id || '');
      const body = parseBody(AutomationOutboxAckSchema, req, res);
      if (!body) return;
      const status = body.status;
      const updated = ackAutomationOutboxItem(db, ownerId, id, status);
      if (!updated) {
        res.status(404).json({ error: 'outbox_item_not_found' });
        return;
      }
      res.json({ id, status });
    }
  );

  // Fase 5: Governança (Autonomia & Privacidade), Auditoria, Memórias e Backup SHA-256
  router.get('/assistant/governance', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json(offlineBrain.getGovernancePrefs(userId));
  });

  router.put('/assistant/governance', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const input = parseBody(AssistantGovernanceSchema, req, res);
    if (!input) return;
    const autonomyLevel = (input.autonomyLevel || 'semi_autonomous') as AutonomyDialLevel;
    const privacyMode = (input.privacyMode || 'hybrid_redacted') as PrivacyMode;
    offlineBrain.setGovernancePrefs(userId, autonomyLevel, privacyMode);
    res.json(offlineBrain.getGovernancePrefs(userId));
  });

  router.get('/assistant/brain/memories', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json({ memories: offlineBrain.listSemanticCache(userId) });
  });

  router.delete('/assistant/brain/memories', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json({ cleared: offlineBrain.clearSemanticCache(userId) });
  });

  router.get('/assistant/brain/audit', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json({ audit: offlineBrain.listPrivacyAudit(userId) });
  });

  router.get('/assistant/brain/backup', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json(offlineBrain.exportBackupSnapshot(userId));
  });

  router.post('/assistant/brain/restore', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const result = offlineBrain.restoreBackupSnapshot(userId, req.body || {});
    if (!result.ok) {
      res.status(400).json({ detail: result.reason, code: 'BACKUP_SHA256_MISMATCH' });
      return;
    }
    res.json(result);
  });

  // Aprovação ou recusa de automação / ação administrativa (Autorizar / Recusar)
  router.post('/assistant/automations/decide', requireAuthOrCompanion, (req: Request, res: Response) => {
    const id = String(req.body?.id || `apr_${Date.now()}`);
    const decision = req.body?.decision === 'approve' ? 'approved' : 'rejected';
    const triggerType = String(req.body?.rule?.triggerType || 'cron');
    const ruleText = String(req.body?.rule?.actionPt || '');
    const ownerId = String(getOwnerUserId(req) || 'admin');
    db.prepare(
      `INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         trigger_type = excluded.trigger_type,
         rule_text = excluded.rule_text,
         user_id = excluded.user_id,
         decided_at = excluded.decided_at`
    ).run(id, decision, triggerType, ruleText, ownerId, new Date().toISOString());
    res.json({
      id,
      status: decision,
      messagePt:
        decision === 'approved'
          ? 'Ação autorizada e registrada na trilha de execução.'
          : 'Ação recusada com segurança. Nenhuma alteração foi feita.',
    });
  });

  // Cérebro Offline: fila de sincronização delta
  router.get('/assistant/offline/queue', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    res.json({ items: offlineBrain.listPendingSync(userId) });
  });

  router.post('/assistant/offline/queue', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const body = (req.body || {}) as {
      entityType?: 'nota' | 'tarefa' | 'lembrete' | 'memoria';
      payload?: Record<string, unknown>;
    };
    const item = offlineBrain.enqueueOfflineAction(
      userId,
      body.entityType || 'nota',
      body.payload || {}
    );
    res.status(201).json({ item });
  });

  router.post('/assistant/offline/sync', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : [];
    const synced = offlineBrain.markSynced(userId, ids);
    res.json({ synced });
  });

  // Meta Graph API check transparente
  router.get('/assistant/meta/support', requireAuth, (req: Request, res: Response) => {
    const accountType = String(req.query.type || 'pessoal') as
      | 'pessoal'
      | 'profissional'
      | 'pagina';
    res.json(describeMetaAccountSupport(accountType));
  });

  // Conectores modulares: Home Assistant & YouTube Data API v3
  router.post('/assistant/connectors/home-assistant', requireAuth, async (req: Request, res: Response) => {
    const { baseUrl, token, domain, service, entityId } = (req.body || {}) as Record<string, string>;
    if (!baseUrl || !token || !domain || !service || !entityId) {
      res.status(400).json({ detail: 'Parâmetros do Home Assistant incompletos.' });
      return;
    }
    try {
      const result = await callHomeAssistantService(baseUrl, token, domain, service, entityId);
      res.json(result);
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : 'Falha no Home Assistant.' });
    }
  });

  router.post('/assistant/connectors/youtube-search', requireAuth, async (req: Request, res: Response) => {
    const input = parseBody(AssistantYoutubeSearchSchema, req, res);
    if (!input) return;
    const query = input.query;
    const apiKey = String(input.apiKey || process.env.YOUTUBE_API_KEY || '');
    if (!query) {
      res.status(400).json({ detail: 'Informe o termo de pesquisa.' });
      return;
    }
    try {
      const card = await searchYouTubeVideos(query, apiKey, 3);
      res.json({ card });
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : 'Falha na busca YouTube.' });
    }
  });

  // Fase 6: Endpoints seguros de Controle de PC, TI & Cofre PIN
  router.post('/assistant/system/app-check', requireAuth, (req: Request, res: Response) => {
    const appName = String(req.body?.app || '');
    res.json(resolveAllowedAppLaunch(appName));
  });

  router.post('/assistant/system/volume-clamp', requireAuth, (req: Request, res: Response) => {
    const input = parseBody(AssistantVolumeClampSchema, req, res);
    if (!input) return;
    const volume = clampSystemVolume(input.volume);
    res.json({ volume });
  });

  router.post('/assistant/system/winget-validate', requireAuth, (req: Request, res: Response) => {
    const pkgId = sanitizeWingetPackageId(String(req.body?.packageId || ''));
    if (!pkgId) {
      res.status(400).json({ detail: 'Identificador de pacote inválido.', code: 'INVALID_WINGET_ID' });
      return;
    }
    const locked = acquireSystemActionLock(`winget:${pkgId}`);
    if (!locked) {
      res.status(409).json({ detail: 'Já existe uma instalação/atualização em andamento.' });
      return;
    }
    releaseSystemActionLock(`winget:${pkgId}`);
    res.json({ valid: true, packageId: pkgId, requiresApproval: true });
  });

  router.get('/assistant/system/lock-command', requireAuth, (_req: Request, res: Response) => {
    res.json(buildLockWorkstationCommand());
  });

  router.get('/assistant/system/diagnostics', requireAuthOrCompanion, async (_req: Request, res: Response) => {
    const report = await runUserModeWindowsDiagnostics();
    res.json({ report });
  });

  router.get('/assistant/system/winget-search', requireAuth, async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const results = await searchWingetPackages(q);
    res.json({ results });
  });

  router.get('/assistant/briefing/live', requireAuth, async (_req: Request, res: Response) => {
    const gToken = process.env.GOOGLE_ACCESS_TOKEN || '';
    let agendaSummary = 'Agenda local organizada. Conecte GOOGLE_ACCESS_TOKEN para eventos ao vivo.';
    let emailSummary = 'Caixa prioritária verificada.';
    if (gToken) {
      try {
        const [cal, mail] = await Promise.all([
          fetchGoogleCalendarEvents(gToken, 3).catch(() => null),
          fetchGmailRecentMessages(gToken, 3).catch(() => null),
        ]);
        if (cal) agendaSummary = cal.summary;
        if (mail) emailSummary = mail.summary;
      } catch {
        // fallback local
      }
    }
    res.json({ agendaSummary, emailSummary });
  });

  router.post('/assistant/security/pin', requireAuth, async (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const input = parseBody(AssistantPinSchema, req, res);
    if (!input) return;
    try {
      const rawPin = input.pin;
      const sealed = sealCalmonVaultPin(rawPin);
      const dpapi = await protectSecretWithWindowsDpapi(rawPin);
      db.prepare(
        `INSERT INTO assistant_pin_vault (user_id, hash, salt, dpapi_blob, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, dpapi_blob = excluded.dpapi_blob, updated_at = excluded.updated_at`
      ).run(userId, sealed.hashHex, sealed.saltHex, dpapi.ok ? dpapi.protectedBase64 || null : null, new Date().toISOString());
      res.json({ configured: true, dpapiProtected: dpapi.ok });
    } catch (err) {
      res.status(400).json({
        detail: err instanceof Error ? err.message : 'PIN inválido.',
        code: 'INVALID_PIN',
      });
    }
  });

  router.post('/assistant/security/pin/verify', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const input = parseBody(AssistantPinSchema, req, res);
    if (!input) return;
    const row = db
      .prepare('SELECT hash AS hashHex, salt AS saltHex FROM assistant_pin_vault WHERE user_id = ?')
      .get(userId) as unknown as SealedPinRecord | undefined;
    if (!row) {
      res.status(404).json({ detail: 'PIN ainda não configurado.', code: 'PIN_NOT_SET' });
      return;
    }
    const ok = verifyCalmonVaultPin(input.pin, row);
    res.json({ unlocked: ok });
  });

  // Fase 7: Pareamento Mobile Companion (QR / código único sem login/senha)
  router.post('/assistant/mobile/pair/ticket', requireAuth, (req: Request, res: Response) => {
    const hostUrl = String(req.body?.hostUrl || `http://127.0.0.1:${process.env.PORT || 3000}`);
    const ticket = createCompanionPairingTicket(hostUrl);
    res.status(201).json({ ticket });
  });

  router.post('/assistant/mobile/pair/exchange', (req: Request, res: Response) => {
    const pairingToken = String(req.body?.pairingToken || '');
    const deviceName = String(req.body?.deviceName || 'Celular');
    const result = exchangePairingTicketForDeviceToken(pairingToken, deviceName);
    if (!result.ok) {
      res.status(401).json({
        detail: 'reason' in result ? result.reason : 'Falha no pareamento.',
        code: 'PAIRING_FAILED',
      });
      return;
    }
    if ('deviceToken' in result) {
      db.prepare(
        `INSERT OR REPLACE INTO assistant_companion_devices (device_token, device_id, device_name, paired_at)
         VALUES (?, ?, ?, ?)`
      ).run(result.deviceToken, result.deviceId, deviceName.slice(0, 60), new Date().toISOString());
    }
    res.json(result);
  });

  router.post('/assistant/mobile/upload-to-folder', requireAuthOrCompanion, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const filename = String(req.body?.filename || 'captura-mobile.txt').trim();
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ detail: 'Conteúdo vazio.' });
      return;
    }
    const nb = new NotebookEngine(db);
    const folders = nb.listFolders(userId);
    const folder = folders[0] || nb.createFolder(userId, { name: 'Capturas do Celular', color_hex: '#10b981' });
    const src = nb.addSource(userId, folder.id, {
      title: filename,
      source_type: 'texto',
      content: content.slice(0, 100_000),
    });
    res.status(201).json({ folderName: folder.name, source: src });
  });

  router.post('/assistant/mobile/action-card', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as { id?: string; title?: string; body?: string };
    res.json(
      buildActionableMobileNotification(
        body.id || `act_${Date.now()}`,
        body.title || 'Aprovação solicitada',
        body.body || 'Deseja autorizar esta operação no computador?'
      )
    );
  });

  return router;
}
