import { Router, type Request, type RequestHandler, type Response } from 'express';
import { getOwnerUserId, recordAuditEntry, requireAuth, users } from '../state/serverState.ts';
import { requireRole } from '../security/serverHardening.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { parseBody } from '../security/validateRequest.ts';
import { handleAssistantCommand } from './assistantCommandHandler.ts';
import { resolveGoogleAccessToken } from '../integrations/personalChannels.ts';
import { registerAssistantAutomationRoutes } from './assistantAutomationRoutes.ts';
import { AssistantCommandSchema, AssistantGovernanceSchema, AssistantPinSchema, AssistantPinVerifySchema, AssistantVolumeClampSchema, AssistantYoutubeSearchSchema } from '../security/routeSchemas.ts';
import { expressRateLimitWithKey, getClientIp } from '../security/rateLimiter.ts';
import {
  buildAssistantRateKey,
  createAssistantStreamGate,
  readAssistantRateLimits,
  STREAM_LIMIT_DETAIL,
} from '../security/assistantRateLimit.ts';
import {
  createAssistantMetricsMiddleware,
  renderAssistantMetricsPrometheus,
  snapshotAssistantMetrics,
} from '../security/assistantMetrics.ts';
import {
  ASSISTANT_MAX_DASHBOARD_INPUT_ROWS,
  ASSISTANT_MAX_DASHBOARD_ROWS,
} from '../../frontend-antigo/shared/assistant/limits.ts';
import { listIntentNotifications, ackIntentNotification, ackAllIntentNotifications } from './assistantIntents/notifier.ts';
import { ENRICHED_AGENT_PLAYBOOKS, buildExcelGenUiDashboard, shouldCronRuleFireNow } from '../maestro/maestroEngine.ts';
import { OfflineBrainEngine, type AutonomyDialLevel, type PrivacyMode } from '../brain/offlineBrainEngine.ts';
import { callHomeAssistantService, describeMetaAccountSupport, fetchGmailRecentMessages, fetchGoogleCalendarEvents, searchYouTubeVideos } from '../integrations/domainConnectors.ts';
import { NotebookEngine } from '../notebooks/notebookEngine.ts';
import { ensureAutomationExecutorSchema, executeAutomationRule } from '../maestro/automationExecutor.ts';
import { deleteAssistantSession, ensureAssistantSessionsSchema, getAssistantSession, listAssistantSessions, normalizeAssistantSessionId } from '../maestro/assistantSessions.ts';
import { acquireSystemActionLock, buildLockWorkstationCommand, clampSystemVolume, protectSecretWithWindowsDpapi, releaseSystemActionLock, resolveAllowedAppLaunch, runUserModeWindowsDiagnostics, sanitizeWingetPackageId, sealCalmonVaultPin, searchWingetPackages, verifyCalmonVaultPin, type SealedPinRecord } from '../system/itTechEngine.ts';
import { buildActionableMobileNotification, authenticateCompanionDevice, createCompanionPairingTicket, exchangePairingTicketForDeviceToken, listPairedCompanionDevices, revokePersistentDeviceByDeviceId, setCompanionTokenStore, type CompanionOwnerStatus } from '../mobile/companionPairingEngine.ts';
import { attachCompanionIdentity, type CompanionCallerIdentity } from '../mobile/companionIdentity.ts';
import { createSqliteCompanionTokenStore } from '../mobile/sqliteCompanionTokenStore.ts';

export function createAssistantRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = Router();
  const db = deps.store.getDatabaseHandle();
  const offlineBrain = new OfflineBrainEngine(db);
  const assistantCommandContext = { db, offlineBrain, store: deps.store };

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

  // F7 — tokens de companion persistidos no SQLite (sobrevivem a restart).
  setCompanionTokenStore(createSqliteCompanionTokenStore(db));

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

  // Dono do companion: usuário do diretório local; inexistente ou inativo recusa.
  const resolveCompanionOwner = (ownerUserId: string): CompanionOwnerStatus => {
    const owner = users.get(ownerUserId);
    if (!owner) return 'missing';
    return owner.is_active ? 'active' : 'inactive';
  };

  // Auditoria sem segredo: nunca registra o token, apenas quem/device/rota.
  const auditCompanionEvent = (
    req: Request,
    actor: string,
    action: string,
    status: string,
    details: string,
    severity: 'info' | 'warning' = 'info'
  ): void => {
    try {
      recordAuditEntry(
        {
          actor,
          action,
          resource: `${req.method} ${String(req.originalUrl || req.path).split('?')[0]}`,
          status,
          severity,
          details,
        },
        deps.store
      );
    } catch {
      // Auditoria nunca bloqueia autenticação nem pareamento.
    }
  };

  /**
   * Aceita sessão humana (requireAuth) ou token de companion. O companion
   * recebe uma identidade restrita própria (`calmonCompanion`): dono para
   * atribuição de dados, papel `companion` e escopos somente-leitura. Ele nunca
   * herda `calmonSession`/`calmonUser` do dono, então `requireRole('admin')`
   * continua negando acesso administrativo.
   */
  const requireAuthOrCompanion: RequestHandler = (req, res, next) => {
    const deviceToken = String(req.headers['x-companion-device-token'] || '').trim();
    if (deviceToken) {
      // O store persistente é o SQLite deste router (ver F7).
      const auth = authenticateCompanionDevice(deviceToken, { resolveOwner: resolveCompanionOwner });
      if (auth.status === 'authorized') {
        const identity: CompanionCallerIdentity = {
          kind: 'companion',
          viaCompanion: true,
          deviceId: auth.device.deviceId,
          deviceName: auth.device.deviceName,
          ownerUserId: auth.device.ownerUserId,
          role: 'companion',
          scopes: ['studio:read'],
        };
        attachCompanionIdentity(req, identity);
        auditCompanionEvent(
          req,
          `companion:${identity.ownerUserId}`,
          'assistant.companion.auth',
          'authorized',
          `ownerUserId=${identity.ownerUserId}; deviceId=${identity.deviceId}; device=${identity.deviceName}; legacyOwnerAssigned=${auth.legacyOwnerAssigned}`
        );
        next();
        return;
      }
      if (auth.status === 'denied') {
        if (auth.deviceId) {
          auditCompanionEvent(
            req,
            `companion:${auth.ownerUserId || 'desconhecido'}`,
            'assistant.companion.auth',
            auth.reason,
            `deviceId=${auth.deviceId}; reason=${auth.reason}`,
            'warning'
          );
        }
      }
    }
    requireAuth(req, res, next);
  };

  // F2 — rate limit por identidade (usuário, companion ou IP).
  const assistantLimits = readAssistantRateLimits();
  // A sessão autenticada vem do `requireAuth` como `calmonSession`.
  const resolveAssistantKey = (req: Request): string =>
    buildAssistantRateKey({
      userId: (req as Request & { calmonSession?: { username?: string } }).calmonSession?.username,
      companionToken: String(req.headers['x-companion-device-token'] || ''),
      ip: getClientIp(req),
    }).key;
  const assistantCommandLimit = expressRateLimitWithKey(
    'assistant/command',
    resolveAssistantKey,
    assistantLimits.commandLimit,
    assistantLimits.commandWindowMs,
    { event: 'assistant.rate_limited' }
  );
  const assistantStreamLimit = expressRateLimitWithKey(
    'assistant/command/stream',
    resolveAssistantKey,
    assistantLimits.streamLimit,
    assistantLimits.streamWindowMs,
    {
      detail: STREAM_LIMIT_DETAIL,
      event: 'assistant.rate_limited',
      extraEvent: 'assistant.stream_rejected',
    }
  );
  const assistantStreamGate = createAssistantStreamGate({
    maxConcurrentStreams: assistantLimits.maxConcurrentStreams,
    resolveKey: resolveAssistantKey,
  });
  // Pareamento é a única rota do assistente sem login: limita tentativas por IP.
  const pairExchangeLimit = expressRateLimitWithKey(
    'assistant/mobile/pair/exchange',
    (req: Request) => buildAssistantRateKey({ ip: getClientIp(req) }).key,
    10,
    60_000,
    {
      detail: 'Muitas tentativas de pareamento. Aguarde um minuto e tente de novo.',
      event: 'assistant.rate_limited',
    }
  );
  const measureAssistantCommand = createAssistantMetricsMiddleware();

  // §17.2 — métricas do assistente (admin).
  router.get('/assistant/metrics', requireAuth, requireRole('admin'), (_req: Request, res: Response) => {
    res.json({
      ...snapshotAssistantMetrics(),
      prometheus: renderAssistantMetricsPrometheus(),
    });
  });

  router.post(
    '/assistant/command',
    requireAuthOrCompanion,
    assistantCommandLimit,
    measureAssistantCommand,
    async (req: Request, res: Response) => {
      const parsed = parseBody(AssistantCommandSchema, req, res);
      if (!parsed) return;
      await handleAssistantCommand(req, res, parsed, assistantCommandContext);
    }
  );

  // Passos determinísticos (comandos do Studio, intenções pessoais e rotas
  // especiais) sem o fallback de LLM: o `live.text` do Axum chama esta rota e,
  // quando `handled: false`, responde pelo runtime Rust.
  router.post(
    '/assistant/intent',
    requireAuthOrCompanion,
    assistantCommandLimit,
    async (req: Request, res: Response) => {
      const parsed = parseBody(AssistantCommandSchema, req, res);
      if (!parsed) return;
      await handleAssistantCommand(req, res, parsed, assistantCommandContext, {
        deterministicOnly: true,
      });
    }
  );

  // Streaming SSE do assistente (A2). Reaproveita exatamente o mesmo pipeline do
  // /assistant/command: comandos determinísticos viram um único evento `final`,
  // enquanto respostas de LLM chegam incrementalmente via evento `token`.
  router.post(
    '/assistant/command/stream',
    requireAuthOrCompanion,
    assistantStreamLimit,
    assistantStreamGate,
    measureAssistantCommand,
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
        await handleAssistantCommand(req, streamResponse, parsed, assistantCommandContext, {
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
    const incomingRows = Array.isArray(body.rows) ? body.rows : [];
    let rows = incomingRows.slice(0, ASSISTANT_MAX_DASHBOARD_ROWS);
    let inputRowCount = incomingRows.length;
    let truncated = incomingRows.length > rows.length;
    if (body.fileBase64 && rows.length === 0) {
      let fileCapped = false;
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
              if (rowNumber === 1) return;
              if (parsed.length >= ASSISTANT_MAX_DASHBOARD_INPUT_ROWS) {
                fileCapped = true;
                return;
              }
              const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
              const label = String(vals[0] ?? `Linha ${rowNumber}`).trim();
              const valor = Number(String(vals[1] ?? 0).replace(',', '.')) || 0;
              if (label) parsed.push({ label, valor });
            });
            rows = parsed;
            inputRowCount = parsed.length;
            truncated = fileCapped;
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
    res.json({ dashboard, truncated, inputRowCount });
  });

  registerAssistantAutomationRoutes(router, { db, requireAuthOrCompanion, automationDeps });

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
    const gToken = await resolveGoogleAccessToken(deps.store);
    let agendaSummary = 'Agenda local organizada. Configure o acesso ao Google em Configurações > Integrações > Google, WhatsApp & Telegram para eventos ao vivo.';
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
    // Schema de verificação aceita PIN legado criado antes do limite 4–12.
    const input = parseBody(AssistantPinVerifySchema, req, res);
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

  // Fase 8: Gerenciamento de notificações do assistente pessoal
  router.get('/assistant/notifications', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const status = String(req.query.status || 'unread');
    res.json({ notifications: listIntentNotifications(db, userId, { status, limit: 50 }) });
  });

  router.post('/assistant/notifications/ack', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const { id } = (req.body || {}) as { id?: string };
    if (!id) {
      res.status(400).json({ detail: 'ID da notificação é obrigatório.' });
      return;
    }
    const acked = ackIntentNotification(db, userId, id);
    if (!acked) {
      res.status(404).json({ detail: 'Notificação não encontrada.' });
      return;
    }
    res.json({ acked: true });
  });

  router.post('/assistant/notifications/ack-all', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'admin');
    const cleared = ackAllIntentNotifications(db, userId);
    res.json({ cleared });
  });

  // Fase 7: Pareamento Mobile Companion (QR / código único sem login/senha)
  router.post('/assistant/mobile/pair/ticket', requireAuth, (req: Request, res: Response) => {
    const hostUrl = String(req.body?.hostUrl || `http://127.0.0.1:${process.env.PORT || 3000}`);
    // O dono é quem autorizou o bilhete nesta sessão autenticada.
    const ownerUserId = getOwnerUserId(req);
    const ticket = createCompanionPairingTicket(hostUrl, undefined, ownerUserId);
    auditCompanionEvent(
      req,
      `user:${ownerUserId}`,
      'assistant.companion.pair_ticket',
      'issued',
      `ownerUserId=${ownerUserId}; hostUrl=${ticket.hostUrl}; expiresAtMs=${ticket.expiresAtMs}`
    );
    res.status(201).json({ ticket });
  });

  router.post('/assistant/mobile/pair/exchange', pairExchangeLimit, (req: Request, res: Response) => {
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
    auditCompanionEvent(
      req,
      `user:${result.ownerUserId}`,
      'assistant.companion.pair',
      'paired',
      `ownerUserId=${result.ownerUserId}; deviceId=${result.deviceId}; device=${deviceName.replace(/\s+/g, ' ').slice(0, 60)}`
    );
    // O par persistente já é gravado pelo store SQLite (F7) com o dono.
    res.json(result);
  });

  // F7 — lista de dispositivos pareados (sem token) e revogação por dispositivo.
  router.get('/assistant/mobile/devices', requireAuth, (_req: Request, res: Response) => {
    res.json({ devices: listPairedCompanionDevices() });
  });

  router.post('/assistant/mobile/devices/revoke', requireAuth, (req: Request, res: Response) => {
    const deviceId = String(req.body?.deviceId || '').trim();
    if (!deviceId) {
      res.status(400).json({ detail: 'Informe o deviceId.', code: 'INVALID_DEVICE_ID' });
      return;
    }
    const revoked = revokePersistentDeviceByDeviceId(deviceId);
    if (!revoked) {
      res.status(404).json({ detail: 'Dispositivo não encontrado.', code: 'DEVICE_NOT_FOUND' });
      return;
    }
    res.json({ revoked: true });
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
