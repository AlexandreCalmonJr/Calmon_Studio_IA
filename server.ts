import './server/loadEnv.ts';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import express, { Request, Response, NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { isGeminiApiConfigured } from './server/providers/hybridAiEngine.ts';
import {
  handleGlobalServerError,
  verifyWebSocketUpgrade,
} from './server/security/serverHardening.ts';
import {
  createLocalSqliteBrainStore,
  type LocalSqliteBrainStore,
} from './server/brain/sqliteBrainStore.ts';
import { createBrainRouter } from './server/brain/brainRouter.ts';
import { startRemoteDiscoveryBeacon } from './server/mobile/remoteDiscovery.ts';
import {
  getRegisteredSidecarStatus,
  startPythonSidecarSupervisor,
} from './server/python_sidecar/pythonSidecarSupervisor.ts';
import { resolvePythonWorkerUrl } from './server/python_sidecar/workerEndpoint.ts';
import {
  createRemoteControlRouter,
  disposePersistentPsWorker,
  executeRemoteInput,
} from './server/routes/remoteControlRouter.ts';
import { createSyncRouter } from './server/routes/syncRouter.ts';
import { createStudioExtensionsRouter } from './server/routes/studioExtensionsRouter.ts';
import { createHubInfraRegistry } from './server/infra/infraRegistry.ts';
import { validateSandboxCommand } from './server/infra/sandboxRunner.ts';
import { redactSecrets } from './server/security/redaction.ts';
import { securityHeaders } from './server/security/securityHeaders.ts';
import { corsAllowlist } from './server/security/corsAllowlist.ts';
import { getClientIp } from './server/security/rateLimiter.ts';
import { jsonGzip } from './server/security/httpCompression.ts';
import { jsonBodyLimits, payloadErrorHandler, DEFAULT_JSON_LIMIT } from './server/security/bodyLimits.ts';
import {
  PORT,
  appendServerLog,
  broadcastRealtimeEvent,
  buildHardwareAdvisorPayload,
  getActiveHardwareProfile,
  serverState,
  sessions,
  userProfiles,
  users,
  learningProgress,
  isBootstrapRequestFromLoopback,
  requireAuth,
  realtimeClients,
  nowIso,
  recordAgentVersion,
  createFreshPairingSession,
  getPushConfigPayload,
  getCompanionStatePayload,
  getSessionFromReq,
  hydrateServerStateFromSqlite,
  SessionRecord,
} from './server/state/serverState.ts';
import { SESSION_TTL_MS } from './server/state/authSessionManager.ts';
import { getDeploymentMode } from './server/state/deploymentMode.ts';
import { normalizePersistedAgentMemoryEntries } from './server/agents/agentOwnerScope.ts';
import {
  recordRouteMetric,
  sendRealtimeEventToTarget,
  setRealtimeClientValidator,
} from './server/state/telemetryLogger.ts';
import {
  createAuthRouter,
  createSystemRouter,
  createChatRouter,
  createPacksRouter,
  createAgentsRouter,
  createModelsRouter,
  createWorkspaceRouter,
  createSkillsRouter,
  createKnowledgeRouter,
  createOntologyRouter,
  createPythonArtifactsRouter,
  createPersonalChannelsRouter,
  createIntegrationsRouter,
  createWorkflowsRouter,
  createSecurityRouter,
  createVoiceCompanionRouter,
  createStudiosRouter,
  createMediaRouter,
  createPresentationsRouter,
  createBrandKitsRouter,
  createIntelligenceRouter,
} from './server/routes/index.ts';
import { createNotebooksRouter } from './server/routes/notebooksRouter.ts';
import {
  ensureNotebookSchema,
  extractReadableTextFromHtml,
  extractTextFromUploadedFile,
  isSafePublicWebUrl,
} from './server/notebooks/notebookEngine.ts';
import { createMaestroRouter } from './server/routes/maestroRouter.ts';
import { createAssistantRouter } from './server/routes/assistantRouter.ts';
import { createControlPlaneRouter } from './server/control-plane/controlPlaneRouter.ts';
import { attachMetricsStore } from './server/control-plane/metricsStore.ts';
import { attachSummaryStore } from './server/control-plane/memorySummarizer.ts';
import { listUndo } from './server/control-plane/undoLedger.ts';
import { startProactivityScheduler } from './server/control-plane/proactivityScheduler.ts';
import { handleLiveMessage } from './server/control-plane/liveTransport.ts';
import { startAssistantNotificationScheduler } from './server/routes/assistantIntents/notifier.ts';
import { SPREADSHEET_PRESETS } from './frontend-antigo/services/studios/spreadsheetEngine.ts';
import { generateCompanionBridgeScript } from './frontend-antigo/services/voice/voiceCompanion.ts';
import { ensureBlueprintAgents } from './server/agents/seedBlueprintAgents.ts';

// Fase 5: CALMON_RUST_WRITES é uma lista de domínios separada por vírgula
// (ex.: "skills,notebooks,workflows,workspace"). Entradas desconhecidas são
// ignoradas com log e a flag vazia (default) mantém o Node como único escritor.
const RUST_WRITE_DOMAINS = new Set(['skills', 'notebooks', 'workflows', 'workspace', 'knowledge', 'packs', 'maestro', 'remote-control', 'studios', 'studio-extensions', 'agents', 'chat', 'security', 'auth', 'models', 'voice', 'assistant', 'brain', 'integrations', 'brand-kits', 'presentations']);
const parseRustWriteDomains = (raw: string | undefined): Set<string> => {
  const enabled = new Set<string>();
  for (const entry of String(raw || '').split(',')) {
    const domain = entry.trim().toLowerCase();
    if (!domain) continue;
    if (!RUST_WRITE_DOMAINS.has(domain)) {
      console.warn(`[rust-writes] domínio desconhecido ignorado: ${domain}`);
      continue;
    }
    enabled.add(domain);
  }
  return enabled;
};

export function buildApiRouter(options?: {
  store?: LocalSqliteBrainStore;
  onStoreReady?: (store: LocalSqliteBrainStore) => void;
}) {
  const api = express.Router();
  // Limite por rota: 2 MB padrão; 15 MB apenas em áudio/mídia/planilhas.
  api.use(jsonBodyLimits());
  api.use(express.urlencoded({ extended: true, limit: DEFAULT_JSON_LIMIT }));

  // Padroniza erros da API em { detail/error, code } sem vazar stack traces.
  api.use((_req: Request, res: Response, next: NextFunction) => {
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (
        res.statusCode >= 400 &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body)
      ) {
        const record = body as Record<string, unknown>;
        if (record.error && typeof record.error === 'object' && 'code' in (record.error as Record<string, unknown>)) {
          return originalJson(record);
        }
        if ((record.detail || record.error) && !record.code) {
          const fallbackCode =
            res.statusCode === 401
              ? 'unauthorized'
              : res.statusCode === 403
                ? 'forbidden'
                : res.statusCode === 404
                  ? 'not_found'
                  : res.statusCode === 429
                    ? 'rate_limited'
                    : res.statusCode >= 500
                      ? 'internal_error'
                      : 'api_error';
          return originalJson({ ...record, code: fallbackCode });
        }
      }
      return originalJson(body);
    }) as Response['json'];
    next();
  });

  // Telemetria real de requisições da API para Logs do Servidor & Métricas
  api.use((req: Request, res: Response, next: NextFunction) => {
    const reqPath = req.path || '';
    if (reqPath === '/health' || reqPath.startsWith('/logs') || reqPath.startsWith('/system/resources')) {
      next();
      return;
    }
    const startedAt = Date.now();
    const correlationId = String(
      req.headers['x-correlation-id'] || req.headers['x-request-id'] || crypto.randomUUID()
    );
    (req as Request & { correlationId?: string }).correlationId = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);
    res.on('finish', () => {
      const elapsed = Date.now() - startedAt;
      const status = res.statusCode;
      recordRouteMetric(req.method, reqPath, status, elapsed);
      if (req.method === 'GET' && status < 400) return;
      const level = status >= 500 ? 'ERROR' : status >= 400 ? 'WARNING' : 'INFO';
      appendServerLog(level, 'api_gateway', `${req.method} ${reqPath} → ${status} (${elapsed} ms) [corr=${correlationId}]`);
    });
    next();
  });

  // ==================== SERVIDOR CÉREBRO REAL (LOCAL_SQLITE WAL + STORE) ====================
  const localBrainStore = options?.store || createLocalSqliteBrainStore({
    defaultOrigin: `http://localhost:${process.env.PORT || 3000}`,
    brainName: process.env.BRAIN_NAME || 'Esta Máquina · Local (Sem Docker)',
    assistantName: process.env.ASSISTANT_NAME || 'Calmon',
  });
  options?.onStoreReady?.(localBrainStore);

  // Observabilidade e memória longa do Control Plane sobrevivem a reinícios.
  attachMetricsStore(localBrainStore);
  attachSummaryStore(localBrainStore);

  const syncRuntimeToSqlite = () => {
    localBrainStore.syncWorkspaceSnapshot({
      agents: serverState.agentsList,
      skills: serverState.skillsList,
      workflows: serverState.savedWorkflows as any[],
      knowledge: serverState.knowledgeDocs as any[],
    });
  };

  // Hidrata estado persistido do SQLite WAL antes de montar os roteadores
  hydrateServerStateFromSqlite(localBrainStore);

  const rustWriteDomains = parseRustWriteDomains(process.env.CALMON_RUST_WRITES);
  // No modo frontdoor o processo Express recebe `CALMON_RUST_WRITES` vazio (as
  // escritas pertencem ao Axum), mas os snapshots iniciais ainda precisam
  // existir no SQLite para o primeiro write Rust. Semear também no frontdoor.
  const rustWriteSeedMode = process.env.CALMON_AXUM_FRONTDOOR === '1';
  const shouldSeedRustState = (domain: string): boolean =>
    rustWriteDomains.has(domain) || rustWriteSeedMode;

  // Fase 5 (porta G9): com a escrita de skills no Axum, o snapshot
  // `skills_list` é a fonte do estado que o Rust recarrega sob lease. Se ele
  // ainda não existe (primeiro boot), o Node o cria UMA vez aqui, antes de
  // aceitar qualquer escrita proxied. Sem a flag, nada muda.
  if (shouldSeedRustState('skills')) {
    try {
      if (localBrainStore.loadStateNamespace('skills_list') == null) {
        localBrainStore.saveStateNamespace('skills_list', serverState.skillsList);
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }
  // Mesma ideia para notebooks: o schema do domínio é criado (idempotente) no
  // boot pelo Node, antes de qualquer escrita proxied; os INSERT/UPDATE/DELETE
  // são do Axum sob lease.
  if (shouldSeedRustState('notebooks')) {
    try {
      ensureNotebookSchema(localBrainStore.getDatabaseHandle());
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }
  // Mesma ideia para workflows: o snapshot em `app_state_snapshots` precisa
  // existir antes da primeira escrita Rust (o Axum não tem o estado em memória
  // do Node para semear). Só cria quando ainda não há nada gravado.
  if (shouldSeedRustState('workflows')) {
    try {
      if (localBrainStore.loadStateNamespace('saved_workflows') == null) {
        localBrainStore.saveStateNamespace('saved_workflows', serverState.savedWorkflows);
      }
      if (localBrainStore.loadStateNamespace('workflow_runs') == null) {
        localBrainStore.saveStateNamespace('workflow_runs', serverState.workflowRuns);
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }
  // Workspace: `persistWorkspace` regrava quatro namespaces; o Axum não tem a
  // memória do Node para semear o primeiro boot. Só grava o que ainda não existe.
  if (shouldSeedRustState('workspace')) {
    try {
      if (localBrainStore.loadStateNamespace('workspace_projects') == null) {
        localBrainStore.saveStateNamespace('workspace_projects', serverState.workspaceProjects);
      }
      if (localBrainStore.loadStateNamespace('ide_files') == null) {
        localBrainStore.saveStateNamespace('ide_files', serverState.ideFiles);
      }
      if (localBrainStore.loadStateNamespace('ide_checkpoints') == null) {
        localBrainStore.saveStateNamespace(
          'ide_checkpoints',
          serverState.ideCheckpoints.slice(0, 60)
        );
      }
      if (localBrainStore.loadStateNamespace('project_memories') == null) {
        localBrainStore.saveStateNamespace(
          'project_memories',
          Array.from(serverState.projectMemories.entries())
        );
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Studios: as escritas migradas mutam os namespaces `mock_endpoints` e
  // `approvals`, que o Axum não tem como semear a partir da memória do Node.
  // Só grava o que ainda não existe (o mock server tem 2 endpoints semeados em
  // memória que nunca foram persistidos no primeiro boot).
  if (shouldSeedRustState('studios')) {
    try {
      if (localBrainStore.loadStateNamespace('mock_endpoints') == null) {
        localBrainStore.saveStateNamespace('mock_endpoints', serverState.mockEndpoints);
      }
      if (localBrainStore.loadStateNamespace('approvals') == null) {
        localBrainStore.saveStateNamespace('approvals', serverState.approvals);
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Agents: as escritas migradas (memórias, rotas de modelo e
  // apply-model-recommendations) operam sobre namespaces que o Axum não tem
  // como semear a partir da memória do Node. Só grava o que ainda não existe.
  if (shouldSeedRustState('agents')) {
    try {
      if (localBrainStore.loadStateNamespace('agents_list') == null) {
        localBrainStore.saveStateNamespace('agents_list', serverState.agentsList);
      }
      if (localBrainStore.loadStateNamespace('agent_routes') == null) {
        localBrainStore.saveStateNamespace('agent_routes', serverState.agentRoutes);
      }
      if (localBrainStore.loadStateNamespace('agent_memories') == null) {
        localBrainStore.saveStateNamespace(
          'agent_memories',
          Array.from(serverState.agentMemories.entries())
        );
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Security: as 3 escritas migradas (isolamento de rede, aplicar política e
  // matriz de permissões) persistem `security_flags`, `permissions_matrix` e
  // `sentinel_incidents`; o Axum não tem a memória do Node para semear o
  // primeiro boot. Só grava o que ainda não existe.
  if (shouldSeedRustState('security')) {
    try {
      if (localBrainStore.loadStateNamespace('permissions_matrix') == null) {
        localBrainStore.saveStateNamespace('permissions_matrix', serverState.permissionsMatrix);
      }
      if (localBrainStore.loadStateNamespace('sentinel_incidents') == null) {
        localBrainStore.saveStateNamespace(
          'sentinel_incidents',
          serverState.sentinelIncidents.slice(0, 100)
        );
      }
      if (localBrainStore.loadStateNamespace('security_flags') == null) {
        localBrainStore.saveStateNamespace('security_flags', {
          networkIsolated: serverState.networkIsolated,
          killSwitchActive: serverState.killSwitchActive,
          vaultLocked: serverState.vaultLocked,
          piiShieldEnabled: serverState.piiShieldEnabled,
          quarantinedAgents: serverState.quarantinedAgents,
          onboardingCompleted: serverState.onboardingCompleted,
          brainAutoDistill: serverState.brainAutoDistill,
        });
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Integrations: as 4 escritas migradas regravam `integration_connectors` e
  // `context_sets`; o Axum não tem a memória do Node para semear o primeiro
  // boot. Só grava o que ainda não existe.
  if (shouldSeedRustState('integrations')) {
    try {
      if (localBrainStore.loadStateNamespace('integration_connectors') == null) {
        localBrainStore.saveStateNamespace(
          'integration_connectors',
          serverState.integrationConnectors
        );
      }
      if (localBrainStore.loadStateNamespace('context_sets') == null) {
        localBrainStore.saveStateNamespace('context_sets', serverState.contextSets);
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Auth: as escritas migradas regravam `user_profiles` e `learning_progress`
  // (mapas em memória do Node) e o Axum não tem como semear o primeiro boot.
  // Sem o snapshot, a primeira escrita Rust gravaria só a entrada do usuário da
  // requisição e o reload do Node apagaria as demais da memória. Só grava o que
  // ainda não existe, como nos demais domínios.
  if (shouldSeedRustState('auth')) {
    try {
      if (localBrainStore.loadStateNamespace('user_profiles') == null) {
        localBrainStore.saveStateNamespace('user_profiles', Array.from(userProfiles.entries()));
      }
      if (localBrainStore.loadStateNamespace('learning_progress') == null) {
        localBrainStore.saveStateNamespace(
          'learning_progress',
          Array.from(learningProgress.entries())
        );
      }
    } catch {
      // Best-effort: a primeira escrita Rust responde erro claro se faltar.
    }
  }

  // Diretório de agentes: todos os blueprints compilados da pasta
  // `agent-blueprints/` ficam disponíveis no banco (uma vez; exclusões são
  // respeitadas pelo marcador de semeadura).
  try {
    const blueprintSeed = ensureBlueprintAgents(localBrainStore);
    if (blueprintSeed.added.length > 0) {
      console.log(
        `[agents] ${blueprintSeed.added.length} blueprint(s) disponibilizados no diretório: ${blueprintSeed.added.join(', ')}`
      );
    }
  } catch (err) {
    console.warn('[agents] falha ao semear os blueprints do diretório:', String(err));
  }

  localBrainStore.seedPairedDevicesIfEmpty(serverState.pairedDevicesList);
  serverState.pairedDevicesList = localBrainStore.listPairedDevices();
  syncRuntimeToSqlite();

  const infraRegistry = createHubInfraRegistry(localBrainStore);

  // ==================== MÓDULOS DE ROTAS DOMAIN-DRIVEN ====================
  api.use(createAuthRouter({ store: localBrainStore }));
  api.use(createSystemRouter({ store: localBrainStore }));
  api.use(createChatRouter({ store: localBrainStore, infra: infraRegistry }));
  api.use(createStudioExtensionsRouter({ store: localBrainStore }));
  api.use(createPacksRouter({ store: localBrainStore }));
  api.use(createAgentsRouter({ store: localBrainStore }));
  api.use(createModelsRouter({ store: localBrainStore }));
  api.use(createWorkspaceRouter({ store: localBrainStore }));
  api.use(createIntelligenceRouter());
  api.use(createSkillsRouter({ store: localBrainStore }));
  api.use(createKnowledgeRouter({ store: localBrainStore }));
  api.use(createOntologyRouter());
  api.use(createPythonArtifactsRouter());
  api.use(createPersonalChannelsRouter({ store: localBrainStore }));
  api.use(createIntegrationsRouter({ store: localBrainStore }));
  api.use(createWorkflowsRouter({ store: localBrainStore }));
  api.use(createSecurityRouter({ store: localBrainStore }));
  api.use(createVoiceCompanionRouter({ store: localBrainStore }));
  api.use(createStudiosRouter({ store: localBrainStore }));
  api.use(createMediaRouter({ store: localBrainStore }));
  api.use(createPresentationsRouter({ store: localBrainStore }));
  api.use(createBrandKitsRouter({ store: localBrainStore }));
  api.use(createRemoteControlRouter({ store: localBrainStore }));
  api.use(createSyncRouter({ store: localBrainStore }));
  api.use(createNotebooksRouter({ store: localBrainStore }));
  api.use(createMaestroRouter({ store: localBrainStore }));
  api.use(createAssistantRouter({ store: localBrainStore }));
  api.use(createControlPlaneRouter({ store: localBrainStore }));

  // Roteador dedicado do Segundo Cérebro (Brain)
  api.use(
    '/brain',
    createBrainRouter({
      store: localBrainStore,
      infra: infraRegistry,
      requireAuth,
      isGeminiConfigured: isGeminiApiConfigured,
      getLiveCounts: () => ({
        agents: serverState.agentsList.length,
        skills: serverState.skillsList.length,
        workflows: serverState.savedWorkflows.length,
        knowledge: serverState.knowledgeDocs.length,
        sessions: serverState.chatSessions.size,
        paired_devices: serverState.pairedDevicesList.length,
      }),
      syncSnapshotBeforeExport: syncRuntimeToSqlite,
      onPackImported: (pack) => {
        for (const a of pack.agents) {
          if (!serverState.agentsList.some((existing) => existing.role === a.role)) {
            const created: import('./server/state/serverState.ts').AgentServerRecord = {
              role: a.role,
              name: a.name,
              proper_name: a.name,
              handle: a.handle || `@${a.role}`,
              category: 'specialist',
              mission: a.description || 'Agente migrado via .calmon-pack.',
              description: a.description || 'Agente migrado via .calmon-pack.',
              system_prompt: a.system_prompt || 'Responda sempre em português do Brasil com clareza.',
              preferred_model: 'gemini-2.5-flash',
              routing_policy: 'auto_hybrid',
              autonomy_level: 'ask_approval',
              is_read_only: false,
              strict_focus: false,
              strict_topic: '',
              delegation_targets: [],
              allowed_tools: ['read_file', 'web_search'],
              mascot: { id: 'custom', color: '#f97316', accessory: 'spark', mood: 'ready' },
              is_custom: true,
              installed_skills: a.installed_skills || [],
              version: 1,
              updated_at: nowIso(),
            };
            serverState.agentsList.unshift(created);
            recordAgentVersion(created, `Migrado de ${pack.sourceBrain.name}`);
          }
        }
        for (const s of pack.skills) {
          if (!serverState.skillsList.some((existing) => existing.name.toLowerCase() === s.name.toLowerCase())) {
            serverState.skillsList.unshift({
              id: s.id || `skill_pack_${Date.now().toString(36)}`,
              name: s.name,
              version: '1.0.0',
              origin: 'custom',
              license: 'calmon Pack',
              description: s.description || 'Habilidade migrada via .calmon-pack.',
              domain: s.domain || 'geral',
              allowed_tools: ['read_file', 'web_search'],
              required_permissions: ['skills:read'],
              assigned_agents: s.assigned_agents || [],
              content_hash: `sha256:${crypto.randomBytes(6).toString('hex')}`,
              is_approved: true,
              is_revoked: false,
              instructions: s.instructions || '',
              created_at: nowIso(),
              updated_at: nowIso(),
            });
          }
        }
        for (const w of pack.workflows) {
          if (!serverState.savedWorkflows.some((existing: any) => existing.title.toLowerCase() === w.title.toLowerCase())) {
            serverState.savedWorkflows.unshift({
              id: w.id || `wf_pack_${Date.now().toString(36)}`,
              title: w.title,
              description: w.description || 'Fluxo migrado via .calmon-pack.',
              schedule_cron: w.schedule_cron || '0 8 * * *',
              schedule_enabled: Boolean(w.schedule_enabled),
              nodes: Array.isArray(w.nodes) ? w.nodes : [],
              edges: Array.isArray(w.edges) ? w.edges : [],
              updated_at: nowIso(),
            } as any);
          }
        }
        for (const k of pack.knowledge) {
          if (!serverState.knowledgeDocs.some((existing: any) => existing.name === k.name)) {
            serverState.knowledgeDocs.unshift({
              name: k.name,
              category: k.category || 'geral',
              chunks: Math.max(1, Math.ceil(k.content.length / 650)),
              size_bytes: Buffer.byteLength(k.content, 'utf8'),
              file_type: k.file_type || 'md',
              indexed_at: nowIso(),
              content: k.content,
            });
          }
        }
      },
      onActiveBrainChanged: ({ name, baseUrl }) => {
        try {
          serverState.activePairingSession = createFreshPairingSession({
            serverUrl: baseUrl,
            brainName: name,
          });
        } catch {
          // Mantém sessão de pareamento atual se a URL for apenas modelo
        }
      },
    })
  );

  // Retorna 404 estruturado para qualquer endpoint de API não mapeado
  api.use(requireAuth, (req, res) => {
    res.status(404).json({
      error: 'Not Found',
      detail: `Endpoint de API não encontrado: ${req.method} ${req.originalUrl}`,
      status: 404,
    });
  });

  // Erros de body parser (413/400) em JSON, não HTML.
  api.use(payloadErrorHandler);

  return api;
}

let isShuttingDown = false;

export async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const trustProxyEnv = String(process.env.calmon_TRUST_PROXY || 'loopback').trim();
  app.set('trust proxy', trustProxyEnv === 'false' ? false : trustProxyEnv);

  // Revalida a sessão antes de cada entrega de evento em tempo real (expiração/revogação/usuário inativo).
  setRealtimeClientValidator(({ sessionId, username }) => {
    if (!sessionId || !username) return false;
    const session = sessions.get(sessionId);
    const user = users.get(username);
    if (!session || !user?.is_active) return false;
    return Date.now() - session.created_at <= SESSION_TTL_MS;
  });

  // Hardening HTTP: headers em todas as respostas, CORS estrito por allowlist
  // (shell Tauri + origens explícitas + loopback em dev) e gzip só para JSON grande.
  app.use(securityHeaders());
  app.use(corsAllowlist());
  app.use(jsonGzip());

  isShuttingDown = false;
  let localStore: LocalSqliteBrainStore | null = null;
  let checkpointTimer: ReturnType<typeof setInterval> | null = null;
  let retentionTimer: ReturnType<typeof setInterval> | null = null;

  // Fase 4b: modo frontdoor. O Axum vira a porta pública e o Express escuta uma
  // porta interna. Exige a porta interna explícita: só a flag não muda nada.
  const frontdoorRequested = process.env.CALMON_AXUM_FRONTDOOR === '1';
  const frontdoorInternalPortRaw = Number(process.env.CALMON_EXPRESS_INTERNAL_PORT || '');
  const frontdoorInternalPort =
    Number.isInteger(frontdoorInternalPortRaw) &&
    frontdoorInternalPortRaw > 0 &&
    frontdoorInternalPortRaw <= 65535
      ? frontdoorInternalPortRaw
      : null;
  const frontdoorActive = frontdoorRequested && frontdoorInternalPort !== null;
  if (frontdoorRequested && !frontdoorActive) {
    console.warn(
      '[frontdoor] CALMON_AXUM_FRONTDOOR=1 sem CALMON_EXPRESS_INTERNAL_PORT válido; mantendo o Express na porta pública.'
    );
  }
  if (frontdoorActive) {
    // O Express é o backend interno: proxiar de volta ao Axum criaria loop
    // (as rotas migradas e as escritas são atendidas pelo próprio frontdoor).
    if (process.env.CALMON_USE_AXUM === '1') {
      console.warn('[frontdoor] CALMON_USE_AXUM ignorado: Express é backend interno no modo frontdoor.');
      process.env.CALMON_USE_AXUM = '0';
    }
    if (String(process.env.CALMON_RUST_WRITES || '').trim()) {
      console.warn(
        '[frontdoor] CALMON_RUST_WRITES ignorado no Express: as escritas pertencem ao processo Axum no modo frontdoor.'
      );
      process.env.CALMON_RUST_WRITES = '';
    }
  }

  app.use((req, res, next) => {
    if (isShuttingDown && req.path !== '/livez') {
      res.setHeader('Connection', 'close');
      res.status(503).json({ status: 'shutting_down', error: 'Servidor em encerramento gracioso.' });
      return;
    }
    next();
  });

  // Probes separados: liveness nunca depende do banco; readiness reflete o shutdown.
  app.get('/livez', (_req, res) => {
    res.status(200).json({ status: 'ok', uptime_s: Math.round(process.uptime()) });
  });
  app.get('/readyz', async (_req, res) => {
    if (isShuttingDown) {
      res.status(503).json({ status: 'shutting_down' });
      return;
    }
    try {
      // quick_check roda em worker thread para não bloquear o event loop.
      const health = localStore?.getDatabaseHealthAsync
        ? await localStore.getDatabaseHealthAsync()
        : localStore?.getDatabaseHealth?.();
      if (health && health.ok === false) {
        res.status(503).json({ status: 'degraded', database: health.integrity });
        return;
      }
      res.status(200).json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'degraded', database: 'check_failed' });
    }
  });

  // Ponte de eventos Axum → Express: os clientes WebSocket vivem neste processo
  // (`realtimeClients`), então o Axum envia `{type, payload, target?}` para cá
  // em vez de manter um segundo estado. Superfície mínima: só loopback, token
  // interno obrigatório (`CALMON_INTERNAL_EVENT_TOKEN`) e corpo ≤ 16 KB. Com a
  // 4b ativa o Axum responde 404 nesse caminho na porta pública (nunca proxiado).
  const internalEventToken = String(process.env.CALMON_INTERNAL_EVENT_TOKEN || '').trim();
  if (internalEventToken) {
    const isLoopbackAddress = (address: string | undefined): boolean => {
      const normalized = String(address || '').toLowerCase();
      return (
        normalized === '127.0.0.1' ||
        normalized === '::1' ||
        normalized === '::ffff:127.0.0.1'
      );
    };
    const internalTokenMatches = (provided: string): boolean => {
      const expected = Buffer.from(internalEventToken, 'utf8');
      const actual = Buffer.from(provided, 'utf8');
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    };
    const internalEvents = express.Router();
    internalEvents.use(express.json({ limit: '16kb' }));
    internalEvents.post('/', (req: Request, res: Response) => {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res
          .status(403)
          .json({ detail: 'Endpoint interno acessível apenas por loopback.', code: 'forbidden' });
        return;
      }
      if (!internalTokenMatches(String(req.headers['x-calmon-internal-token'] || ''))) {
        res.status(401).json({ detail: 'Token interno inválido.', code: 'unauthorized' });
        return;
      }
      const body = req.body as
        | { type?: unknown; payload?: unknown; target?: { sessionId?: unknown; username?: unknown } }
        | undefined;
      const type = typeof body?.type === 'string' ? body.type.trim() : '';
      if (!type || type.length > 64 || !/^[A-Za-z0-9_.:-]+$/.test(type)) {
        res.status(400).json({
          detail: 'Campo type inválido (1-64 caracteres [A-Za-z0-9_.:-]).',
          code: 'api_error',
        });
        return;
      }
      let target: { sessionId?: string; username?: string } | undefined;
      const rawTarget = body?.target;
      if (rawTarget !== undefined) {
        if (!rawTarget || typeof rawTarget !== 'object' || Array.isArray(rawTarget)) {
          res.status(400).json({ detail: 'Campo target inválido.', code: 'api_error' });
          return;
        }
        const sessionId = typeof rawTarget.sessionId === 'string' ? rawTarget.sessionId : '';
        const username = typeof rawTarget.username === 'string' ? rawTarget.username : '';
        if (!sessionId && !username) {
          res.status(400).json({ detail: 'target exige sessionId ou username.', code: 'api_error' });
          return;
        }
        target = { ...(sessionId ? { sessionId } : {}), ...(username ? { username } : {}) };
      }
      const payload = body?.payload ?? null;
      if (Buffer.byteLength(JSON.stringify({ type, payload, target }), 'utf8') > 16 * 1024) {
        res.status(413).json({ detail: 'Evento excede o limite de 16 KB.', code: 'payload_too_large' });
        return;
      }
      if (target) sendRealtimeEventToTarget(target, type, payload);
      else broadcastRealtimeEvent(type, payload);
      res.json({ ok: true });
    });
    internalEvents.use(payloadErrorHandler);
    app.use('/internal/realtime/broadcast', internalEvents);
  }

  // Helpers compartilhados pelos proxies do Axum (leitura da Fase 4 e escrita
  // do domínio skills na porta G9).
  // Credencial original da sessão (mesma precedência do Express/Axum).
  const sessionForwardHeaders = (req: Request): Record<string, string> => {
    const headers: Record<string, string> = {};
    for (const name of ['x-calmon-session', 'authorization', 'cookie']) {
      const value = req.headers[name];
      if (typeof value === 'string' && value) headers[name] = value;
    }
    return headers;
  };

  const readRawBody = async (req: Request): Promise<Buffer | undefined> => {
    if (req.method === 'GET' || req.method === 'HEAD') return undefined;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return chunks.length ? Buffer.concat(chunks) : undefined;
  };

  // Fase 4: com CALMON_USE_AXUM=1 delega SOMENTE as rotas já migradas ao Axum
  // (loopback). Timeout curto e fallback transparente para o handler Express:
  // qualquer erro/indisponibilidade mantém o contrato atual do cliente.
  if (process.env.CALMON_USE_AXUM === '1') {
    const axumBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_PROXY_TIMEOUT_MS = 2000;
    // Inferência não cabe nos 2s das leituras: as rotas de IA usam um teto
    // maior (configurável) e, no streaming, ele cobre só o handshake (headers).
    const AXUM_AI_PROXY_TIMEOUT_MS =
      Number(process.env.CALMON_AXUM_AI_TIMEOUT_MS) || 180_000;
    // Mesma semântica de `AssistantRuntime::from_env` no Axum (1/true/yes): o
    // runtime de IA e as rotas de IA só existem no Axum com a flag ligada.
    const rustAssistantLoopEnabled = ['1', 'true', 'yes'].includes(
      String(process.env.CALMON_RUST_ASSISTANT_LOOP || '').trim().toLowerCase()
    );
    // Limite do JSON de estado em header (o Axum valida o mesmo teto).
    const MAX_STATE_HEADER_BYTES = 2048;

    // JSON em ASCII puro (não-ASCII vira \uXXXX) para ser um header HTTP válido.
    const headerSafeJson = (value: unknown): string =>
      JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
        `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
      );

    // Respeita o limite do header truncando apenas o campo livre `lastError`.
    const boundedHeaderSafeJson = (value: unknown, limit: number): string => {
      const full = headerSafeJson(value);
      if (Buffer.byteLength(full, 'utf8') <= limit) return full;
      const record = (value ?? {}) as Record<string, unknown>;
      const lastError = typeof record.lastError === 'string' ? record.lastError : '';
      for (let keep = lastError.length; keep >= 0; keep -= 16) {
        const suffix = keep < lastError.length ? '...[truncado]' : '';
        const candidate = headerSafeJson({
          ...record,
          lastError: `${lastError.slice(0, keep)}${suffix}`,
        });
        if (Buffer.byteLength(candidate, 'utf8') <= limit) return candidate;
      }
      return headerSafeJson({ ...record, lastError: 'truncado' });
    };

    // O Node segue como fonte da verdade do estado nesta fase.
    const currentNodeStateHeaders = (): Record<string, string> => {
      const sidecar = getRegisteredSidecarStatus() || {
        state: 'unavailable',
        url: resolvePythonWorkerUrl(),
        pid: null,
        restarts: 0,
        lastError: 'supervisor não iniciado',
      };
      return {
        'X-Calmon-Sidecar-Status': boundedHeaderSafeJson(sidecar, MAX_STATE_HEADER_BYTES),
        'X-Calmon-Onboarding': serverState.onboardingCompleted ? '1' : '0',
      };
    };

    // Tetos do estado do domínio skills (abaixo do limite de header HTTP). O
    // estado grande é OMITIDO, nunca truncado: o Axum responde 503 e o proxy
    // cai no handler Express, preservando o contrato externo.
    const MAX_SKILLS_LIST_HEADER_BYTES = 12_288;
    const MAX_PONYTAIL_STATE_HEADER_BYTES = 2_048;

    const boundedHeaderSafeJsonOrNull = (value: unknown, limit: number): string | null => {
      const full = headerSafeJson(value);
      return Buffer.byteLength(full, 'utf8') <= limit ? full : null;
    };

    const skillsStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const skills = boundedHeaderSafeJsonOrNull(
        serverState.skillsList,
        MAX_SKILLS_LIST_HEADER_BYTES
      );
      if (skills) headers['X-Calmon-Skills-List'] = skills;
      const ponytail = boundedHeaderSafeJsonOrNull(
        serverState.ponytailState,
        MAX_PONYTAIL_STATE_HEADER_BYTES
      );
      if (ponytail) headers['X-Calmon-Ponytail-State'] = ponytail;
      return headers;
    };

    // --- Domínio integrations (Lote U): 2 leituras migradas ---
    // Mesmo limite dos outros estados: JSON acima do teto é OMITIDO (nunca
    // truncado); o Axum responde 503 e o handler Express atende.
    const MAX_INTEGRATION_CONNECTORS_HEADER_BYTES = 8_192;
    const MAX_CONTEXT_SETS_HEADER_BYTES = 12_288;
    const MAX_GITHUB_INSPECTIONS_HEADER_BYTES = 12_288;

    const integrationsStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const connectors = boundedHeaderSafeJsonOrNull(
        serverState.integrationConnectors,
        MAX_INTEGRATION_CONNECTORS_HEADER_BYTES
      );
      if (connectors) headers['X-Calmon-Integration-Connectors'] = connectors;
      headers['X-Calmon-Hf-Connected'] = serverState.providerConnectivity.huggingface_connected
        ? '1'
        : '0';
      const contextSets = boundedHeaderSafeJsonOrNull(
        serverState.contextSets,
        MAX_CONTEXT_SETS_HEADER_BYTES
      );
      if (contextSets) headers['X-Calmon-Context-Sets'] = contextSets;
      return headers;
    };

    const githubHistoryStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const inspections = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.githubInspectionStore.values()),
        MAX_GITHUB_INSPECTIONS_HEADER_BYTES
      );
      if (inspections) headers['X-Calmon-Github-Inspections'] = inspections;
      return headers;
    };

    // Repassa a credencial e o estado atual; 4xx do Axum (ex.: 401) fazem parte
    // do contrato, então só 5xx/erro/timeout caem no handler Express.
    // `forwardQuery` preserva a query string original (ex.: `since` do sync).
    // `route` pode ser uma função para rotas com parâmetro (`/tech-debt/:id`).
    const proxyStateRoute =
      (
        route: string | ((req: Request) => string),
        stateHeaders: (
          req: Request
        ) => Record<string, string> | Promise<Record<string, string>> = currentNodeStateHeaders,
        forwardQuery = false
      ) =>
      async (req: Request, res: Response, next: NextFunction) => {
        const routePath = typeof route === 'string' ? route : route(req);
        const queryIndex = req.originalUrl.indexOf('?');
        const target =
          forwardQuery && queryIndex >= 0
            ? `${routePath}${req.originalUrl.slice(queryIndex)}`
            : routePath;
        try {
          const upstream = await fetch(`${axumBaseUrl}${target}`, {
            headers: { ...sessionForwardHeaders(req), ...(await stateHeaders(req)) },
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const body = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(body);
        } catch (err) {
          console.warn(
            `[axum-proxy] GET ${routePath} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          next();
        }
      };

    // Encaminha um método com corpo opcional ao Axum (POST de leitura pura,
    // TTS/STT, pareamento etc.): repassa credencial, guard CSRF/Origin, host
    // original e o corpo bruto. Em 5xx/erro/timeout devolve o corpo ao pipeline
    // do Express (`req._body`) e cai no handler original, preservando o
    // contrato do cliente. `stateHeaders`/`timeoutMs` são opcionais: as rotas
    // de IA precisam do kill switch e de um teto maior que os 2s das leituras.
    const proxyBodyRoute =
      (
        method: 'GET' | 'POST',
        options: {
          stateHeaders?: (req: Request) => Record<string, string>;
          timeoutMs?: number;
        } = {}
      ) =>
      async (req: Request, res: Response, next: NextFunction) => {
        const body = await readRawBody(req);
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.path}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              // O guard do Axum infere a porta local do Host; repassa o host
              // original para a allowlist same-host/loopback ficar idêntica.
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...(options.stateHeaders?.(req) || {}),
              ...(body
                ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
                : {}),
            },
            body: body as unknown as BodyInit,
            signal: AbortSignal.timeout(options.timeoutMs ?? AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const text = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(text);
        } catch (err) {
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          // O corpo já foi consumido da stream: devolve-o ao pipeline do
          // Express, cujo parser verifica req._body antes de reler.
          if (body) {
            try {
              req.body = JSON.parse(body.toString('utf8'));
            } catch {
              // O parser do Express responderia 400 `invalid_json`; entregar
              // `{}` ao handler mudaria o contrato no fallback.
              res.status(400).json({
                error: 'Bad Request',
                detail: 'JSON inválido no corpo da requisição.',
                code: 'invalid_json',
                status: 400,
              });
              return;
            }
            (req as Request & { _body?: boolean })._body = true;
          }
          next();
        }
      };

    // Encaminha rotas SSE/streaming ao Axum SEM bufferizar: o corpo do upstream
    // é repassado ao cliente conforme chega (`Readable.fromWeb`). O timeout vale
    // só até o handshake (headers); depois disso o stream vive enquanto o
    // cliente estiver conectado, e o upstream é abortado se ele desconectar.
    // Antes do primeiro byte, erro/timeout devolve o corpo ao pipeline do
    // Express e cai no handler original; depois, só encerra o stream.
    const proxyStreamRoute =
      (
        method: 'GET' | 'POST',
        stateHeaders: (req: Request) => Record<string, string> = () => ({})
      ) =>
      async (req: Request, res: Response, next: NextFunction) => {
        const body = await readRawBody(req);
        const controller = new AbortController();
        let handshakeTimedOut = false;
        const handshakeTimeout = setTimeout(() => {
          handshakeTimedOut = true;
          controller.abort();
        }, AXUM_AI_PROXY_TIMEOUT_MS);
        // Cliente desconectou: aborta o upstream em vez de deixar a inferência
        // rodando órfã no Axum (o SSE do Axum encerra junto com a conexão).
        const abortOnClientClose = () => {
          if (!res.writableEnded) controller.abort();
        };
        res.on('close', abortOnClientClose);
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.path}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...stateHeaders(req),
              ...(body
                ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
                : {}),
            },
            body: body as unknown as BodyInit,
            signal: controller.signal,
          });
          // Handshake concluído: o timeout não pode mais derrubar o SSE.
          clearTimeout(handshakeTimeout);
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          res.status(upstream.status);
          for (const name of ['content-type', 'cache-control', 'connection', 'x-accel-buffering']) {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name, value);
          }
          // SSE não pode passar por buffer de intermediário; o Axum não emite
          // o header, então garante `no` quando o content-type é de stream.
          if (
            !upstream.headers.get('x-accel-buffering') &&
            /text\/event-stream/i.test(upstream.headers.get('content-type') || '')
          ) {
            res.setHeader('X-Accel-Buffering', 'no');
          }
          res.flushHeaders?.();
          if (!upstream.body) {
            res.end();
            return;
          }
          const stream = Readable.fromWeb(upstream.body as any);
          stream.on('error', (streamError) => {
            // Abort esperado (cliente desconectou): só libera a resposta.
            if (controller.signal.aborted) {
              if (!res.writableEnded) res.destroy();
              return;
            }
            console.warn(
              `[axum-proxy] stream ${method} ${req.path} interrompido:`,
              streamError instanceof Error ? streamError.message : streamError
            );
            if (!res.writableEnded) res.destroy();
          });
          stream.pipe(res);
        } catch (err) {
          clearTimeout(handshakeTimeout);
          res.off('close', abortOnClientClose);
          if (res.headersSent) {
            // Depois do primeiro byte o contrato (SSE) já foi aberto: não há
            // como voltar ao Express, só encerrar o stream.
            if (!res.writableEnded) res.end();
            return;
          }
          // Cliente desconectou (não é timeout): não vale abrir a inferência
          // no Express para uma resposta que ninguém vai receber.
          if (!handshakeTimedOut && controller.signal.aborted) return;
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          if (body) {
            try {
              req.body = JSON.parse(body.toString('utf8'));
            } catch {
              res.status(400).json({
                error: 'Bad Request',
                detail: 'JSON inválido no corpo da requisição.',
                code: 'invalid_json',
                status: 400,
              });
              return;
            }
            (req as Request & { _body?: boolean })._body = true;
          }
          next();
        }
      };

    // Encaminha rotas cujo corpo é BINÁRIO (ZIP/arquivo). Os proxies acima usam
    // `text()` e reinterpretariam os bytes: aqui o upstream é lido como
    // `arrayBuffer` e reenviado como Buffer, preservando `Content-Type`,
    // `Content-Disposition` e `Content-Length`. Mesma credencial/guard dos
    // demais proxies; erro/timeout/5xx ANTES de enviar cai no handler Express.
    // `stateHeaders` é opcional: os handlers binários migrados leem o SQLite ou
    // o storage diretamente, sem estado em memória do Node.
    const proxyBinaryRoute =
      (
        route: string | ((req: Request) => string),
        stateHeaders: (req: Request) => Record<string, string> = () => ({}),
        forwardQuery = false,
        timeoutMs = AXUM_PROXY_TIMEOUT_MS,
        options: {
          method?: 'GET' | 'POST';
          forwardBody?: boolean;
          // Rotas que só existem no Axum não têm handler Express equivalente:
          // repassar o 5xx do Axum (ex.: 501 do export PNG) é melhor que cair
          // no 404 do Express.
          passThrough5xx?: boolean;
        } = {}
      ) =>
      async (req: Request, res: Response, next: NextFunction) => {
        const routePath = typeof route === 'string' ? route : route(req);
        const queryIndex = req.originalUrl.indexOf('?');
        const target =
          forwardQuery && queryIndex >= 0
            ? `${routePath}${req.originalUrl.slice(queryIndex)}`
            : routePath;
        const body = options.forwardBody ? await readRawBody(req) : undefined;
        try {
          const upstream = await fetch(`${axumBaseUrl}${target}`, {
            method: options.method ?? 'GET',
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...stateHeaders(req),
              ...(body
                ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
                : {}),
            },
            body: body as unknown as BodyInit,
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (upstream.status >= 500 && !options.passThrough5xx)
            throw new Error(`axum_http_${upstream.status}`);
          // Sem conversão de texto: o Buffer mantém os bytes do ZIP/arquivo.
          const buffer = Buffer.from(await upstream.arrayBuffer());
          res.status(upstream.status);
          for (const name of ['content-type', 'content-disposition', 'content-length']) {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name, value);
          }
          res.send(buffer);
        } catch (err) {
          console.warn(
            `[axum-proxy] GET ${routePath} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          if (res.headersSent) {
            if (!res.writableEnded) res.end();
            return;
          }
          next();
        }
      };

    app.get('/api/v1/system/sidecar', proxyStateRoute('/api/v1/system/sidecar'));
    app.get('/api/v1/system/onboarding', proxyStateRoute('/api/v1/system/onboarding'));

    // --- Domínio system: leituras e POSTs puros já migrados ---
    // `resources` recebe o isolamento de rede do Node (fonte da verdade); o
    // restante lê o SQLite/OS ou constantes e não exige header interno.
    app.get(
      '/api/v1/system/resources',
      proxyStateRoute('/api/v1/system/resources', () => ({
        'X-Calmon-Network-Isolated': serverState.networkIsolated ? '1' : '0',
      }))
    );
    app.get('/api/v1/system/discovery', proxyStateRoute('/api/v1/system/discovery', () => ({})));
    app.get(
      '/api/v1/system/inference-telemetry',
      proxyStateRoute('/api/v1/system/inference-telemetry', () => ({}))
    );
    app.get('/api/v1/system/webhooks', proxyStateRoute('/api/v1/system/webhooks', () => ({})));
    app.get(
      '/api/v1/system/hardware-profile',
      proxyStateRoute('/api/v1/system/hardware-profile', () => ({}))
    );
    app.get(
      '/api/v1/hardware/performance-mode',
      proxyStateRoute('/api/v1/hardware/performance-mode', () => ({}))
    );
    app.get('/api/v1/audit/logs', proxyStateRoute('/api/v1/audit/logs', () => ({}), true));
    app.post('/api/v1/system/webhooks/test', proxyBodyRoute('POST'));
    app.post('/api/v1/system/apply-hardware-optimizations', proxyBodyRoute('POST'));
    app.post('/api/v1/system/client-errors', proxyBodyRoute('POST'));
    app.get('/api/v1/skills/ponytail', proxyStateRoute('/api/v1/skills/ponytail', skillsStateHeaders));
    app.get('/api/v1/skills', proxyStateRoute('/api/v1/skills', skillsStateHeaders));

    // --- Domínio auth (Lote W): 6 leituras migradas ---
    // `/auth/me` lê a sessão direto do SQLite; as demais recebem o estado em
    // memória do Node por headers internos (o Node segue fonte da verdade).
    // Mesmos tetos do Axum (`routes/auth.rs`); acima do teto o proxy OMITE
    // (nunca trunca), o Axum responde 503 e o handler Express atende.
    const MAX_AUTH_USERS_HEADER_BYTES = 8_192;
    const MAX_AUTH_PROFILES_HEADER_BYTES = 8_192;
    const MAX_USER_PROFILE_HEADER_BYTES = 8_192;
    const MAX_LEARNING_PROGRESS_HEADER_BYTES = 4_096;

    const authUsersState = () =>
      Array.from(users.values()).map((user) => ({
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        is_active: user.is_active,
        created_at: user.created_at,
      }));

    const authProfilesState = () =>
      Array.from(userProfiles.entries()).map(([username, profile]) => [
        username,
        {
          displayName: profile?.displayName,
          assistantName: profile?.assistantName,
          experienceMode: profile?.experienceMode,
          avatarIcon: profile?.avatarIcon,
        },
      ]);

    const authUsersHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const json = boundedHeaderSafeJsonOrNull(authUsersState(), MAX_AUTH_USERS_HEADER_BYTES);
      if (json) headers['X-Calmon-Auth-Users'] = json;
      return headers;
    };

    const authProfilesHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const json = boundedHeaderSafeJsonOrNull(authProfilesState(), MAX_AUTH_PROFILES_HEADER_BYTES);
      if (json) headers['X-Calmon-Auth-Profiles'] = json;
      return headers;
    };

    const authUserProfileHeaders = (req: Request): Record<string, string> => {
      const session = getSessionFromReq(req);
      if (!session) return {};
      const headers: Record<string, string> = {};
      const json = boundedHeaderSafeJsonOrNull(
        userProfiles.get(session.username) ?? null,
        MAX_USER_PROFILE_HEADER_BYTES
      );
      if (json) headers['X-Calmon-User-Profile'] = json;
      return headers;
    };

    const authLearningProgressHeaders = (req: Request): Record<string, string> => {
      const session = getSessionFromReq(req);
      if (!session) return {};
      const headers: Record<string, string> = {};
      const json = boundedHeaderSafeJsonOrNull(
        learningProgress.get(session.username) ?? null,
        MAX_LEARNING_PROGRESS_HEADER_BYTES
      );
      if (json) headers['X-Calmon-Learning-Progress'] = json;
      return headers;
    };

    app.get(
      '/api/v1/auth/mode',
      proxyStateRoute('/api/v1/auth/mode', (req) => ({
        'X-Calmon-Loopback': isBootstrapRequestFromLoopback(req) ? '1' : '0',
        'X-Calmon-Deployment-Mode': getDeploymentMode(),
      }))
    );
    app.get('/api/v1/auth/me', proxyStateRoute('/api/v1/auth/me', () => ({})));
    app.get(
      '/api/v1/auth/profiles',
      proxyStateRoute('/api/v1/auth/profiles', () => ({
        ...authUsersHeaders(),
        ...authProfilesHeaders(),
      }))
    );
    app.get('/api/v1/auth/users', proxyStateRoute('/api/v1/auth/users', authUsersHeaders));
    app.get('/api/v1/user/profile', proxyStateRoute('/api/v1/user/profile', authUserProfileHeaders));
    app.get(
      '/api/v1/learning/progress',
      proxyStateRoute('/api/v1/learning/progress', authLearningProgressHeaders)
    );
    // `GET /auth/local-security` lê o snapshot durável no SQLite (sem header
    // interno); o 501 do Firebase é estático e o pareamento móvel só emite um
    // token efêmero a partir da sessão (nada persistido).
    app.get(
      '/api/v1/auth/local-security',
      proxyStateRoute('/api/v1/auth/local-security', () => ({}))
    );
    app.post('/api/v1/auth/firebase-session', proxyBodyRoute('POST'));
    app.post('/api/v1/mobile/pair', proxyBodyRoute('POST'));

    // --- Domínio brain (Lote T): 2 leituras migradas ---
    // `GET /brain/profiles` e `GET /brain/mcp/servers` leem só o SQLite;
    // nenhum estado do Node é injetado.
    app.get('/api/v1/brain/profiles', proxyStateRoute('/api/v1/brain/profiles', () => ({})));
    app.get('/api/v1/brain/mcp/servers', proxyStateRoute('/api/v1/brain/mcp/servers', () => ({})));
    // Backups (disco), scheduler e canais leem SQLite/ambiente no Axum; nenhum
    // header interno é lido. `workspaces` e a memória do workspace ativo ficam
    // de fora: o workspace ativo é estado do processo Node, sem header de
    // transporte no handler Axum.
    app.get('/api/v1/brain/backups', proxyStateRoute('/api/v1/brain/backups', () => ({})));
    app.get(
      '/api/v1/brain/scheduler/jobs',
      proxyStateRoute('/api/v1/brain/scheduler/jobs', () => ({}))
    );
    app.get(
      '/api/v1/brain/channels/bindings',
      proxyStateRoute('/api/v1/brain/channels/bindings', () => ({}))
    );
    // Worker Python (status/reindex/extract-facts): o Axum fala com o worker
    // pelo supervisor/ponte do processo. Reindex/extract exigem o escritor
    // `brain`; sem ele o Axum responde 503 e o Express atende pelo fallback.
    app.get(
      '/api/v1/brain/python/status',
      proxyStateRoute('/api/v1/brain/python/status', () => ({}))
    );
    app.post('/api/v1/brain/python/reindex', proxyBodyRoute('POST'));
    app.post('/api/v1/brain/python/extract-facts', proxyBodyRoute('POST'));
    // Teste de resposta do canal: só lê o vínculo do dono e o ambiente.
    app.post('/api/v1/brain/channels/bindings/:id/test-reply', proxyBodyRoute('POST'));
    // Métricas do assistente: registro em processo do Axum, alimentado pelas
    // rotas command/command-stream que ele já atende.
    app.get(
      '/api/v1/assistant/metrics',
      proxyStateRoute('/api/v1/assistant/metrics', () => ({}))
    );

    // --- Domínio packs (Lote H): 1 leitura migrada ---
    // `GET /admin/packs` só lê `custom_packs` no Axum; o catálogo oficial é
    // estático no próprio Axum (packs_catalog.json), sem header de estado.
    app.get('/api/v1/admin/packs', proxyStateRoute('/api/v1/admin/packs', () => ({})));

    // --- Domínio brand-kits: 2 leituras migradas ---
    // O Axum lê o mesmo namespace `brand_kits` do SQLite; nada de estado do Node
    // é injetado. Escritas seguem no Express até a flag do domínio ser ligada.
    app.get('/api/v1/brand-kits', proxyStateRoute('/api/v1/brand-kits', () => ({})));
    app.get(
      '/api/v1/brand-kits/:id/export',
      proxyStateRoute(
        (req) => `/api/v1/brand-kits/${encodeURIComponent(String(req.params.id))}/export`,
        () => ({})
      )
    );

    // --- Domínio integrations (Lote U): 2 leituras migradas ---
    app.get(
      '/api/v1/integrations',
      proxyStateRoute('/api/v1/integrations', integrationsStateHeaders)
    );
    app.get(
      '/api/v1/github/history',
      proxyStateRoute('/api/v1/github/history', githubHistoryStateHeaders)
    );


    // --- Domínio notebooks (Lote B): 4 leituras migradas ---
    // Os GETs não têm corpo; a consulta (POST) é somente leitura no Axum, mas
    // exige repassar o corpo e os headers do guard CSRF para cookie-only.
    app.get('/api/v1/notebooks/folders', proxyBodyRoute('GET'));
    app.get('/api/v1/notebooks/folders/:id/sources', proxyBodyRoute('GET'));
    app.get('/api/v1/notebooks/folders/:id/deliverables', proxyBodyRoute('GET'));
    app.post('/api/v1/notebooks/folders/:id/query', proxyBodyRoute('POST'));

    // --- Domínio presentations: 3 leituras/export migrados ---
    // O Axum lê o mesmo namespace `presentation_decks` do SQLite. O export é um
    // POST somente leitura (sem escrita), então usa o mesmo encaminhador de corpo
    // dos notebooks, preservando CSRF/Origin e o corpo original.
    app.get('/api/v1/presentations', proxyStateRoute('/api/v1/presentations', () => ({})));
    app.get(
      '/api/v1/presentations/:id',
      proxyStateRoute(
        (req) => `/api/v1/presentations/${encodeURIComponent(String(req.params.id))}`,
        () => ({})
      )
    );
    app.post('/api/v1/presentations/:id/export', proxyBodyRoute('POST'));
    // Export binário (PPTX/PDF): rota só do Axum, sem contraparte no Express.
    // O proxy repassa o corpo `{kind}` e o arquivo binário (Content-Type e
    // Content-Disposition preservados); sem o Axum o Express responde o 404
    // padrão da API e o frontend trata como indisponível.
    app.post(
      '/api/v1/presentations/:id/export/file',
      proxyBinaryRoute(
        (req) =>
          `/api/v1/presentations/${encodeURIComponent(String(req.params.id))}/export/file`,
        () => ({}),
        false,
        AXUM_PROXY_TIMEOUT_MS,
        { method: 'POST', forwardBody: true, passThrough5xx: true }
      )
    );

    // --- Domínio maestro (Lote I): 4 leituras migradas ---
    // Playbooks são estáticos no Axum (maestro_playbooks.json) e a fila offline
    // lê o SQLite direto: nenhum header de estado. As duas POST são somente
    // leitura no Axum (dashboard puro e cache semântica), mas exigem corpo e
    // os headers do guard CSRF para cookie-only.
    app.get('/api/v1/maestro/playbooks', proxyStateRoute('/api/v1/maestro/playbooks', () => ({})));
    app.post('/api/v1/maestro/excel-dashboard', proxyBodyRoute('POST'));
    app.post('/api/v1/offline-brain/query', proxyBodyRoute('POST'));
    app.get('/api/v1/offline-brain/queue', proxyStateRoute('/api/v1/offline-brain/queue', () => ({})));

    // --- Domínio control-plane (Lote V): 8 leituras migradas ---
    // O manifesto de capabilities/comandos é estático no Axum
    // (control_plane_manifest.json); só o estado vivo do Node vai por header.
    // Acima do teto o header é OMITIDO (nunca truncado) e o Axum responde 503
    // para o Express atender. Nenhuma escrita é interceptada: as 33 restantes
    // mutam estado do processo ou executam capabilities (sem dono em Rust).
    const MAX_UNDO_LEDGER_HEADER_BYTES = 12_288;
    const MAX_APPROVALS_HEADER_BYTES = 32_768;
    const controlPlaneKillSwitchHeaders = (): Record<string, string> => ({
      'X-Calmon-Kill-Switch': serverState.killSwitchActive ? '1' : '0',
    });
    const controlPlaneUndoHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const ledger = boundedHeaderSafeJsonOrNull(listUndo(100), MAX_UNDO_LEDGER_HEADER_BYTES);
      if (ledger) headers['X-Calmon-Undo-Ledger'] = ledger;
      return headers;
    };
    const controlPlaneApprovalsHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const approvals = boundedHeaderSafeJsonOrNull(
        serverState.approvals,
        MAX_APPROVALS_HEADER_BYTES
      );
      if (approvals) headers['X-Calmon-Approvals'] = approvals;
      return headers;
    };
    app.get(
      '/api/v1/control-plane/health',
      proxyStateRoute('/api/v1/control-plane/health', controlPlaneKillSwitchHeaders)
    );
    app.get(
      '/api/v1/control-plane/capabilities',
      proxyStateRoute('/api/v1/control-plane/capabilities', () => ({}), true)
    );
    app.get(
      '/api/v1/control-plane/commands',
      proxyStateRoute('/api/v1/control-plane/commands', () => ({}))
    );
    app.get(
      '/api/v1/control-plane/commands/help',
      proxyStateRoute('/api/v1/control-plane/commands/help', () => ({}))
    );
    app.get(
      '/api/v1/control-plane/undo',
      proxyStateRoute('/api/v1/control-plane/undo', controlPlaneUndoHeaders, true)
    );
    app.get(
      '/api/v1/control-plane/approvals',
      proxyStateRoute('/api/v1/control-plane/approvals', controlPlaneApprovalsHeaders, true)
    );
    app.post('/api/v1/control-plane/context/redact', proxyBodyRoute('POST'));
    // `commands/resolve` é o motor puro de casamento sobre o registro
    // estático de comandos: não lê estado do gateway nem escreve.
    app.post('/api/v1/control-plane/commands/resolve', proxyBodyRoute('POST'));
    app.get(
      '/api/v1/control-plane/mcp',
      proxyStateRoute('/api/v1/control-plane/mcp', () => ({}))
    );

    // --- Domínio studios (Lote L): 15 leituras migradas ---
    // `GET /mock-server/endpoints` lê `serverState.mockEndpoints` no Node (fonte
    // da verdade nesta fase) via header; acima do teto o header é OMITIDO e o
    // Axum responde 503 para o Express atender. As demais leem o SQLite
    // (coding tools/mensagens) ou são puras/estáticas (sem estado).
    const MAX_MOCK_ENDPOINTS_HEADER_BYTES = 12_288;
    const studiosStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const mockEndpoints = boundedHeaderSafeJsonOrNull(
        serverState.mockEndpoints,
        MAX_MOCK_ENDPOINTS_HEADER_BYTES
      );
      if (mockEndpoints) headers['X-Calmon-Mock-Endpoints'] = mockEndpoints;
      return headers;
    };
    app.get(
      '/api/v1/mock-server/endpoints',
      proxyStateRoute('/api/v1/mock-server/endpoints', studiosStateHeaders)
    );
    app.get('/api/v1/coding/tools', proxyStateRoute('/api/v1/coding/tools', () => ({})));
    app.post('/api/v1/mcp/reload', proxyBodyRoute('POST'));
    app.get('/api/v1/coding/sessions/:id/messages', proxyBodyRoute('GET'));
    app.get('/api/v1/backend-studio/databases/:projectId', proxyBodyRoute('GET'));
    app.post('/api/v1/backend-studio/sql/inspect', proxyBodyRoute('POST'));
    app.post('/api/v1/backend-studio/sql/query', proxyBodyRoute('POST'));
    app.post('/api/v1/backend-studio/sql/audit', proxyBodyRoute('POST'));
    app.get('/api/v1/quality-studio/tests/:projectId', proxyBodyRoute('GET'));
    app.post('/api/v1/quality-studio/run', proxyBodyRoute('POST'));
    app.post('/api/v1/quality-studio/generate-playwright', proxyBodyRoute('POST'));
    app.get('/api/v1/quality-studio/chaos-edge-cases', proxyBodyRoute('GET'));
    app.post('/api/v1/design-studio/palette', proxyBodyRoute('POST'));
    app.post('/api/v1/design-studio/audit-wcag', proxyBodyRoute('POST'));
    app.get('/api/v1/design-studio/components/:type', proxyBodyRoute('GET'));

    // --- Domínio studio-extensions (Lote M): 9 leituras migradas ---
    // Todas são GET e leem o SQLite (ou constantes puras). O proxy repassa
    // credencial, guard CSRF/Origin e o host original. `GET /prompts` responde
    // 503 no Axum quando o seed dos 3 modelos ainda não rodou (escrita
    // incidental do Express): o fallback mantém o comportamento original.
    const proxyStudioExtensionsRead = async (
      req: Request,
      res: Response,
      next: NextFunction
    ) => {
      try {
        const upstream = await fetch(`${axumBaseUrl}${req.originalUrl}`, {
          method: 'GET',
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
          },
          signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
        });
        if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
        const body = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(body);
      } catch (err) {
        console.warn(
          `[axum-proxy] GET ${req.path} indisponível no Axum; usando Express:`,
          err instanceof Error ? err.message : err
        );
        next();
      }
    };

    app.get('/api/v1/chat/folders', proxyStudioExtensionsRead);
    app.get('/api/v1/studio-projects', proxyStudioExtensionsRead);
    app.get('/api/v1/studio-projects/:id', proxyStudioExtensionsRead);
    app.get('/api/v1/prompts', proxyStudioExtensionsRead);
    app.get('/api/v1/prompts/:id/versions', proxyStudioExtensionsRead);
    app.get('/api/v1/artifacts/:id/versions', proxyStudioExtensionsRead);
    app.get('/api/v1/usage/quotas', proxyStudioExtensionsRead);
    app.get('/api/v1/usage/pgvector-schema', proxyStudioExtensionsRead);
    app.get('/api/v1/studios/preferences', proxyStudioExtensionsRead);

    // --- Domínio media (Lote C): 2 leituras migradas ---
    // Tetos do estado em memória do Node. Acima do teto o header é OMITIDO
    // (nunca truncado): o Axum responde 503 e cai no handler Express.
    const MAX_SPREADSHEET_PRESETS_HEADER_BYTES = 4_096;
    const MAX_SPREADSHEET_ITEMS_HEADER_BYTES = 12_288;
    const MAX_VIDEO_JOB_HEADER_BYTES = 4_096;

    const spreadsheetStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const presets = boundedHeaderSafeJsonOrNull(
        SPREADSHEET_PRESETS,
        MAX_SPREADSHEET_PRESETS_HEADER_BYTES
      );
      if (presets) headers['X-Calmon-Spreadsheet-Presets'] = presets;
      const items = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.spreadsheetStore.values()).map((entry) => entry.spec),
        MAX_SPREADSHEET_ITEMS_HEADER_BYTES
      );
      if (items) headers['X-Calmon-Spreadsheet-Items'] = items;
      return headers;
    };

    app.get(
      '/api/v1/spreadsheets',
      proxyStateRoute('/api/v1/spreadsheets', spreadsheetStateHeaders)
    );

    // Job de vídeo: um único objeto por id. Job inexistente → sem header
    // (Axum 404); job grande demais → marcador de overflow (Axum 503 →
    // fallback Express), nunca truncado.
    app.get('/api/v1/media/videos/:jobId', async (req, res, next) => {
      const jobId = String(req.params.jobId || '');
      const entry = serverState.videoJobStore.get(jobId);
      const headers: Record<string, string> = { ...sessionForwardHeaders(req) };
      if (entry) {
        const job = boundedHeaderSafeJsonOrNull(entry.job, MAX_VIDEO_JOB_HEADER_BYTES);
        if (job) headers['X-Calmon-Video-Job'] = job;
        else headers['X-Calmon-Video-Job-Overflow'] = '1';
      }
      try {
        const upstream = await fetch(
          `${axumBaseUrl}/api/v1/media/videos/${encodeURIComponent(jobId)}`,
          { headers, signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS) }
        );
        if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
        const body = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(body);
      } catch (err) {
        console.warn(
          '[axum-proxy] GET /api/v1/media/videos/:jobId indisponível no Axum; usando Express:',
          err instanceof Error ? err.message : err
        );
        next();
      }
    });

    // --- Domínio intelligence (Lote X): 3 leituras migradas ---
    // O Node segue fonte da verdade. Só os campos que as rotas leem são
    // projetados (tasks/telemetria) e o restante vai inteiro; acima do teto o
    // header é OMITIDO (nunca truncado): o Axum responde 503 e o Express atende.
    const MAX_TASKS_LIST_HEADER_BYTES = 32_768;
    const MAX_TELEMETRY_RECORDS_HEADER_BYTES = 32_768;
    const MAX_INTELLIGENCE_PROJECTS_HEADER_BYTES = 8_192;
    const MAX_INTELLIGENCE_IDE_FILES_HEADER_BYTES = 32_768;
    const MAX_PROCESS_CWD_HEADER_BYTES = 1_024;
    // `scanProject` lê no máximo 60 arquivos da IDE.
    const MAX_SCANNED_IDE_FILES = 60;

    const intelligenceStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        // `getTimezoneOffset()` = minutos UTC−local (o pt-BR do relatório).
        'X-Calmon-Local-Offset-Minutes': String(new Date().getTimezoneOffset()),
      };
      // `process.cwd()` do Node como string JSON: o Axum resolve os mesmos
      // caminhos que o Express leria do disco.
      const cwd = boundedHeaderSafeJsonOrNull(process.cwd(), MAX_PROCESS_CWD_HEADER_BYTES);
      if (cwd) headers['X-Calmon-Process-Cwd'] = cwd;
      const tasks = boundedHeaderSafeJsonOrNull(
        serverState.tasksList.map((task) => ({
          is_completed: task?.is_completed,
          status: task?.status,
        })),
        MAX_TASKS_LIST_HEADER_BYTES
      );
      if (tasks) headers['X-Calmon-Tasks-List'] = tasks;
      const telemetry = boundedHeaderSafeJsonOrNull(
        serverState.telemetryRecords.map((record) => ({
          provider: record?.provider,
          prompt_tokens: record?.prompt_tokens,
          completion_tokens: record?.completion_tokens,
          cost_usd: record?.cost_usd,
        })),
        MAX_TELEMETRY_RECORDS_HEADER_BYTES
      );
      if (telemetry) headers['X-Calmon-Telemetry-Records'] = telemetry;
      const projects = boundedHeaderSafeJsonOrNull(
        serverState.workspaceProjects,
        MAX_INTELLIGENCE_PROJECTS_HEADER_BYTES
      );
      if (projects) headers['X-Calmon-Workspace-Projects'] = projects;
      // Só a janela que a rota usa (slice(0, 60)) e só o campo lido.
      const ideFiles = boundedHeaderSafeJsonOrNull(
        serverState.ideFiles
          .slice(0, MAX_SCANNED_IDE_FILES)
          .map((file) => ({ content: typeof file?.content === 'string' ? file.content : null })),
        MAX_INTELLIGENCE_IDE_FILES_HEADER_BYTES
      );
      if (ideFiles) headers['X-Calmon-Ide-Files'] = ideFiles;
      return headers;
    };

    app.get(
      '/api/v1/intelligence/productivity-roi',
      proxyStateRoute('/api/v1/intelligence/productivity-roi', intelligenceStateHeaders)
    );
    app.get(
      '/api/v1/intelligence/tech-debt/:projectId',
      proxyStateRoute(
        (req) =>
          `/api/v1/intelligence/tech-debt/${encodeURIComponent(String(req.params.projectId || ''))}`,
        intelligenceStateHeaders
      )
    );
    app.get(
      '/api/v1/intelligence/executive-report',
      proxyStateRoute('/api/v1/intelligence/executive-report', intelligenceStateHeaders, true)
    );

    // --- Domínio sync (Lote J): GET migrado ---
    // Tetos do estado em memória do Node (idênticos aos do Axum). Acima do teto
    // o header é OMITIDO (nunca truncado): o Axum responde 503 e cai no Express.
    const MAX_SYNC_AGENTS_HEADER_BYTES = 32_768;
    const MAX_SYNC_SKILLS_HEADER_BYTES = 12_288;
    const MAX_SYNC_MEDIA_HEADER_BYTES = 12_288;
    const MAX_PROVIDER_CONNECTIVITY_HEADER_BYTES = 2_048;
    const MAX_HYBRID_CONFIG_HEADER_BYTES = 2_048;
    const MAX_CHAT_SESSIONS_HEADER_BYTES = 8_192;

    const syncStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Paired-Devices': String(serverState.pairedDevicesList.length),
      };
      const agents = boundedHeaderSafeJsonOrNull(
        serverState.agentsList,
        MAX_SYNC_AGENTS_HEADER_BYTES
      );
      if (agents) headers['X-Calmon-Agents-List'] = agents;
      const skills = boundedHeaderSafeJsonOrNull(
        serverState.skillsList,
        MAX_SYNC_SKILLS_HEADER_BYTES
      );
      if (skills) headers['X-Calmon-Skills-List'] = skills;
      // `serverState.mediaAssets || serverState.generatedImages || []`.
      const rawMedia = ((serverState as unknown as Record<string, unknown>).mediaAssets ||
        (serverState as unknown as Record<string, unknown>).generatedImages ||
        []) as unknown;
      const media = boundedHeaderSafeJsonOrNull(rawMedia, MAX_SYNC_MEDIA_HEADER_BYTES);
      if (media) headers['X-Calmon-Media-Assets'] = media;
      const provider = boundedHeaderSafeJsonOrNull(
        serverState.providerConnectivity,
        MAX_PROVIDER_CONNECTIVITY_HEADER_BYTES
      );
      if (provider) headers['X-Calmon-Provider-Connectivity'] = provider;
      const hybrid = boundedHeaderSafeJsonOrNull(
        serverState.hybridConfig,
        MAX_HYBRID_CONFIG_HEADER_BYTES
      );
      if (hybrid) headers['X-Calmon-Hybrid-Config'] = hybrid;

      // Fallback de `chatSessions`: só as sessões sem mensagens relacionais
      // podem ser usadas pelo Axum, então só elas entram no header. Acima do
      // teto o marker de overflow deixa o Axum decidir (503 só se precisar).
      const fallbacks: Record<string, { first_prompt: string; messages: unknown[] }> = {};
      for (const session of serverState.chatSessions.values()) {
        let hasRelational = false;
        try {
          hasRelational =
            (localStore?.getChatSessionMessagesRelational(session.session_id, 1).length ?? 0) > 0;
        } catch {
          hasRelational = false;
        }
        if (hasRelational) continue;
        fallbacks[session.session_id] = {
          first_prompt: session.first_prompt,
          messages: session.messages.slice(-40),
        };
      }
      const chatSessions = boundedHeaderSafeJsonOrNull(
        fallbacks,
        MAX_CHAT_SESSIONS_HEADER_BYTES
      );
      if (chatSessions) headers['X-Calmon-Chat-Sessions'] = chatSessions;
      else headers['X-Calmon-Chat-Sessions-Overflow'] = '1';
      return headers;
    };

    app.get(
      '/api/v1/sync/delta',
      proxyStateRoute('/api/v1/sync/delta', syncStateHeaders, true)
    );
    // POST migrado: o merge em memória e os eventos WS vivem no Axum.
    app.post('/api/v1/sync/delta', proxyBodyRoute('POST'));

    // --- Domínio models (Lote Q): 4 leituras migradas ---
    // `POST /models/detect-provider` é puro (só o corpo), mas é POST: reusa o
    // proxy com corpo e headers de CSRF. `curated` e `agent-recommendations`
    // recebem estado do Node por header interno (o advisor roda aqui porque faz
    // probe do Ollama; o Axum não fala com a rede). `models/vault` só lê os
    // METADADOS do cofre no SQLite; nada de criptografia é proxiado.
    const MAX_HARDWARE_PROFILE_HEADER_BYTES = 2_048;
    const MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES = 12_288;
    const modelsHardwareStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Hf-Connected': serverState.providerConnectivity.huggingface_connected
          ? '1'
          : '0',
      };
      const profile = boundedHeaderSafeJsonOrNull(
        getActiveHardwareProfile(),
        MAX_HARDWARE_PROFILE_HEADER_BYTES
      );
      if (profile) headers['X-Calmon-Hardware-Profile'] = profile;
      return headers;
    };
    const modelsRecommendationsStateHeaders = async (): Promise<Record<string, string>> => {
      const advisor = await buildHardwareAdvisorPayload();
      const compact = advisor.recommendations.map((rec) => ({
        agent_role: rec.agent_role,
        recommended_model: rec.recommended_model,
        reason: rec.reason,
        execution_mode: rec.execution_mode,
      }));
      const raw = boundedHeaderSafeJsonOrNull(
        compact,
        MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES
      );
      return raw ? { 'X-Calmon-Agent-Recommendations': raw } : {};
    };

    app.post('/api/v1/models/detect-provider', proxyBodyRoute('POST'));
    app.get(
      '/api/v1/models/huggingface/curated',
      proxyStateRoute('/api/v1/models/huggingface/curated', modelsHardwareStateHeaders)
    );
    app.get(
      '/api/v1/models/agent-recommendations',
      proxyStateRoute('/api/v1/models/agent-recommendations', modelsRecommendationsStateHeaders)
    );
    app.get('/api/v1/models/vault', proxyStateRoute('/api/v1/models/vault', () => ({})));
    // `GET /models/hardware` lê o perfil ativo (header) + worker Python e o
    // `agents_list` do SQLite; `hybrid-config` exige o `hybridConfig` do Node;
    // `provider-keys` lê o cofre/cookie e não usa header interno.
    const hybridConfigStateHeaders = (): Record<string, string> => {
      const config = boundedHeaderSafeJsonOrNull(
        serverState.hybridConfig,
        MAX_HYBRID_CONFIG_HEADER_BYTES
      );
      return config ? { 'X-Calmon-Hybrid-Config': config } : {};
    };
    app.get(
      '/api/v1/models/hardware',
      proxyStateRoute('/api/v1/models/hardware', modelsHardwareStateHeaders)
    );
    app.get(
      '/api/v1/models/hybrid-config',
      proxyStateRoute('/api/v1/models/hybrid-config', hybridConfigStateHeaders)
    );
    app.get(
      '/api/v1/settings/provider-keys',
      proxyStateRoute('/api/v1/settings/provider-keys', () => ({}))
    );

    // --- Domínio voice (Lote R): 7 leituras migradas ---
    // O Node segue fonte da verdade: o estado é serializado em headers internos
    // (teto 12 KB cada). Acima do teto o header é OMITIDO (nunca truncado): o
    // Axum responde 503 e o Express atende. `GET /devices` só é proxiado com a
    // sessão de pareamento válida; expirada, o Express renova a sessão.
    const MAX_VOICE_STATE_HEADER_BYTES = 12_288;
    const voiceStateHeader = (name: string, value: unknown): Record<string, string> => {
      const raw = boundedHeaderSafeJsonOrNull(value, MAX_VOICE_STATE_HEADER_BYTES);
      return raw ? { [name]: raw } : {};
    };
    const briefingStateHeaders = (req: Request): Record<string, string> => {
      const session = getSessionFromReq(req);
      const profile = session ? userProfiles.get(session.username) : undefined;
      const account = session ? users.get(session.username) : undefined;
      return {
        'X-Calmon-Assistant-Name': String(profile?.assistantName || 'Calmon IA'),
        'X-Calmon-User-Name': String(
          profile?.displayName || account?.display_name || 'Você'
        ),
        'X-Calmon-Local-Hour': String(new Date().getHours()),
        'X-Calmon-Pending-Approvals': String(
          serverState.approvals.filter((approval) => approval.status === 'pending').length
        ),
        'X-Calmon-Open-Incidents': String(
          serverState.sentinelIncidents.filter((incident) => incident.status === 'open').length
        ),
        'X-Calmon-Active-Workflows': String(
          serverState.savedWorkflows.filter((workflow: any) => workflow.schedule_enabled).length
        ),
      };
    };
    const pushConfigStateHeaders = (): Record<string, string> =>
      voiceStateHeader('X-Calmon-Push-Config', getPushConfigPayload());
    const companionStateHeaders = (req: Request): Record<string, string> =>
      voiceStateHeader('X-Calmon-Companion-State', getCompanionStatePayload(req));
    const companionScriptStateHeaders = (req: Request): Record<string, string> => {
      const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
      const host = req.get('host') || `localhost:${PORT}`;
      const deviceName = String(req.query?.device_name || 'Notebook Principal');
      return voiceStateHeader('X-Calmon-Companion-Script', {
        filename: 'calmon-companion.mjs',
        script: generateCompanionBridgeScript({
          serverUrl: `${proto}://${host}`,
          pairingCode: serverState.currentPairingCode,
          deviceName,
        }),
        pairing_code: serverState.currentPairingCode,
      });
    };
    const devicesStateHeaders = (): Record<string, string> => {
      const pairing = serverState.activePairingSession;
      if (!pairing || Date.now() > Date.parse(pairing.expires_at)) return {};
      return voiceStateHeader('X-Calmon-Devices-State', {
        devices: serverState.pairedDevicesList,
        pairing,
      });
    };

    app.get('/api/v1/voice/briefing', proxyStateRoute('/api/v1/voice/briefing', briefingStateHeaders));
    app.get('/api/v1/voice/local-models', proxyStateRoute('/api/v1/voice/local-models', () => ({})));
    // POST puro (sem estado): usa o proxy de corpo compartilhado.
    app.post('/api/v1/voice/tts/sentences', proxyBodyRoute('POST'));
    // Engines e TTS/STT falam com os mesmos serviços locais do Node (Kokoro e
    // worker Python), sem estado do processo a transportar.
    app.get('/api/v1/voice/engines', proxyStateRoute('/api/v1/voice/engines', () => ({})));
    app.post('/api/v1/voice/tts', proxyBodyRoute('POST'));
    app.post('/api/v1/voice/transcribe', proxyBodyRoute('POST'));
    app.get('/api/v1/push/config', proxyStateRoute('/api/v1/push/config', pushConfigStateHeaders));
    app.get('/api/v1/companion/state', proxyStateRoute('/api/v1/companion/state', companionStateHeaders));
    app.get('/api/v1/companion/script', proxyStateRoute('/api/v1/companion/script', companionScriptStateHeaders));
    app.get('/api/v1/devices', proxyStateRoute('/api/v1/devices', devicesStateHeaders));

    // --- Domínio assistant (Lote S): 17 leituras migradas ---
    // Todo o estado lido aqui é SQLite ou constante pura (sem header interno):
    // sessões/mensagens, governança, cache semântica, auditoria, backup,
    // fila offline, notificações, automações/execuções/outbox e as rotas puras
    // (playbooks, meta/support, app-check, volume-clamp, lock-command,
    // action-card). As 19 adiadas (IA/SSE, xlsx, rede, SO, cofre/PIN, estado do
    // Node, companion e executor) não são interceptadas.
    const proxyAssistantRead =
      (method: 'GET' | 'POST') => async (req: Request, res: Response, next: NextFunction) => {
        const body = method === 'POST' ? await readRawBody(req) : undefined;
        const queryIndex = req.originalUrl.indexOf('?');
        const target =
          queryIndex >= 0 ? `${req.path}${req.originalUrl.slice(queryIndex)}` : req.path;
        try {
          const upstream = await fetch(`${axumBaseUrl}${target}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...(body
                ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
                : {}),
            },
            body: body as unknown as BodyInit,
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const text = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(text);
        } catch (err) {
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          if (body) {
            try {
              req.body = JSON.parse(body.toString('utf8'));
            } catch {
              res.status(400).json({
                error: 'Bad Request',
                detail: 'JSON inválido no corpo da requisição.',
                code: 'invalid_json',
                status: 400,
              });
              return;
            }
            (req as Request & { _body?: boolean })._body = true;
          }
          next();
        }
      };

    app.get('/api/v1/assistant/playbooks', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/sessions', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/sessions/:sessionId', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/governance', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/brain/memories', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/brain/audit', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/brain/backup', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/offline/queue', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/meta/support', proxyAssistantRead('GET'));
    app.post('/api/v1/assistant/system/app-check', proxyAssistantRead('POST'));
    app.post('/api/v1/assistant/system/volume-clamp', proxyAssistantRead('POST'));
    app.get('/api/v1/assistant/system/lock-command', proxyAssistantRead('GET'));
    app.post('/api/v1/assistant/mobile/action-card', proxyAssistantRead('POST'));
    app.get('/api/v1/assistant/notifications', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/automations', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/automations/runs', proxyAssistantRead('GET'));
    app.get('/api/v1/assistant/automations/outbox', proxyAssistantRead('GET'));

    // --- Domínio chat (Lote O): 5 leituras migradas ---
    // As sessões, a busca e o export leem o SQLite; `tasks` e as tarefas da
    // sessão vêm da memória do Node por header interno. Acima do teto o header
    // é OMITIDO (nunca truncado): o Axum responde 503 e o Express atende.
    const MAX_TASKS_HEADER_BYTES = 32_768;
    const MAX_SESSION_TASKS_HEADER_BYTES = 8_192;
    const tasksStateHeaders = (): Record<string, string> => {
      const tasks = boundedHeaderSafeJsonOrNull(
        serverState.tasksList,
        MAX_TASKS_HEADER_BYTES
      );
      return tasks ? { 'X-Calmon-Tasks-List': tasks } : {};
    };
    const sessionTasksHeaders = (req: Request): Record<string, string> => {
      const sessionId = String(req.params.id || '');
      const tasks = serverState.chatSessions.get(sessionId)?.tasks || [];
      const raw = boundedHeaderSafeJsonOrNull(tasks, MAX_SESSION_TASKS_HEADER_BYTES);
      return raw ? { 'X-Calmon-Chat-Tasks': raw } : {};
    };
    const proxyChatRead =
      (stateHeaders: (req: Request) => Record<string, string> = () => ({})) =>
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.originalUrl}`, {
            headers: { ...sessionForwardHeaders(req), ...stateHeaders(req) },
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const body = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(body);
        } catch (err) {
          console.warn(
            `[axum-proxy] GET ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          next();
        }
      };

    app.get('/api/v1/chat/sessions', proxyChatRead());
    app.get('/api/v1/chat/sessions/:id/export', proxyChatRead());
    app.get('/api/v1/chat/sessions/:id', proxyChatRead(sessionTasksHeaders));
    app.get('/api/v1/chat/search', proxyChatRead());
    app.get('/api/v1/tasks', proxyChatRead(tasksStateHeaders));
    // Motor de runs duráveis: lê as mesmas tabelas do SQLite pelo
    // `RunsRepository`; a query (`session_id`, `limit`) é preservada.
    app.get('/api/v1/chat/runs', proxyChatRead());
    app.get('/api/v1/chat/runs/stats', proxyChatRead());
    app.get('/api/v1/chat/runs/:runId', proxyChatRead());
    // Download de artefato: corpo binário lido do storage pelo Axum (o Node
    // não tem o arquivo em memória), então não pode passar pelo `text()`.
    app.get(
      '/api/v1/chat/runs/:runId/artifacts/:artifactId/download',
      proxyBinaryRoute(
        (req) =>
          `/api/v1/chat/runs/${encodeURIComponent(String(req.params.runId))}/artifacts/${encodeURIComponent(String(req.params.artifactId))}/download`
      )
    );

    // --- Domínio agents (Lote N): 8 leituras migradas ---
    // Estado em memória do Node via headers internos (tetos idênticos aos do
    // Axum). Acima do teto o header é OMITIDO (nunca truncado): o Axum responde
    // 503 e o fallback Express preserva o contrato externo.
    const MAX_AGENTS_STATE_HEADER_BYTES = 32_768;
    const MAX_AGENT_VERSIONS_HEADER_BYTES = 12_288;
    const MAX_AGENT_ROUTES_HEADER_BYTES = 8_192;
    const MAX_AGENT_MEMORIES_HEADER_BYTES = 32_768;

    const agentsStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const agents = boundedHeaderSafeJsonOrNull(
        serverState.agentsList,
        MAX_AGENTS_STATE_HEADER_BYTES
      );
      if (agents) headers['X-Calmon-Agents-List'] = agents;
      const versions = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.agentVersions.entries()),
        MAX_AGENT_VERSIONS_HEADER_BYTES
      );
      if (versions) headers['X-Calmon-Agent-Versions'] = versions;
      const routes = boundedHeaderSafeJsonOrNull(
        serverState.agentRoutes,
        MAX_AGENT_ROUTES_HEADER_BYTES
      );
      if (routes) headers['X-Calmon-Agent-Routes'] = routes;
      const memories = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.agentMemories.entries()),
        MAX_AGENT_MEMORIES_HEADER_BYTES
      );
      if (memories) headers['X-Calmon-Agent-Memories'] = memories;
      return headers;
    };

    const proxyAgentsRead = async (
      req: Request,
      res: Response,
      next: NextFunction
    ) => {
      try {
        const upstream = await fetch(`${axumBaseUrl}${req.originalUrl}`, {
          method: 'GET',
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...agentsStateHeaders(),
          },
          signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
        });
        if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
        const body = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(body);
      } catch (err) {
        console.warn(
          `[axum-proxy] GET ${req.path} indisponível no Axum; usando Express:`,
          err instanceof Error ? err.message : err
        );
        next();
      }
    };

    app.get('/api/v1/agents/:role/versions', proxyAgentsRead);
    app.get('/api/v1/agent-routes', proxyAgentsRead);
    app.get('/api/v1/agents/:role/memories', proxyAgentsRead);
    app.get('/api/v1/agents/:role/references/:referencePath', proxyAgentsRead);
    app.get('/api/v1/agents/:role/references', proxyAgentsRead);
    app.get('/api/v1/agents/:role/history', proxyAgentsRead);
    app.get('/api/v1/tools', proxyAgentsRead);
    // `GET /agents/cores` é adiada e seria capturada por `:role`: deixa o
    // Express atendê-la.
    app.get('/api/v1/agents/:role', (req, res, next) =>
      req.params.role === 'cores' ? next() : proxyAgentsRead(req, res, next)
    );
    // Export do pacote: ZIP montado no Axum a partir de `agent_cores` e
    // `agents_list` do SQLite (sem header de estado).
    app.get(
      '/api/v1/agents/:role/package/export',
      proxyBinaryRoute(
        (req) => `/api/v1/agents/${encodeURIComponent(String(req.params.role))}/package/export`
      )
    );

    // --- Domínio workflows (Lote D): 2 leituras migradas ---
    // Tetos do estado em memória do Node (idênticos aos do Axum). Acima do teto
    // o header é OMITIDO (nunca truncado): o Axum responde 503 e cai no Express.
    const MAX_WORKFLOWS_HEADER_BYTES = 12_288;
    const MAX_WORKFLOW_RUNS_HEADER_BYTES = 12_288;
    const MAX_OFFICE_STATUSES_HEADER_BYTES = 8_192;
    const MAX_ACTIVE_ROUNDTABLE_HEADER_BYTES = 8_192;
    const MAX_RECENT_ROUNDTABLES_HEADER_BYTES = 12_288;

    const workflowsStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const workflows = boundedHeaderSafeJsonOrNull(
        serverState.savedWorkflows,
        MAX_WORKFLOWS_HEADER_BYTES
      );
      if (workflows) headers['X-Calmon-Workflows'] = workflows;
      const runs = boundedHeaderSafeJsonOrNull(
        serverState.workflowRuns,
        MAX_WORKFLOW_RUNS_HEADER_BYTES
      );
      if (runs) headers['X-Calmon-Workflow-Runs'] = runs;
      return headers;
    };

    const officeStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const statuses = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.officeAgentStatuses.values()),
        MAX_OFFICE_STATUSES_HEADER_BYTES
      );
      if (statuses) headers['X-Calmon-Office-Statuses'] = statuses;
      const active = boundedHeaderSafeJsonOrNull(
        serverState.activeRoundtable,
        MAX_ACTIVE_ROUNDTABLE_HEADER_BYTES
      );
      if (active) headers['X-Calmon-Active-Roundtable'] = active;
      const recent = boundedHeaderSafeJsonOrNull(
        serverState.recentRoundtables,
        MAX_RECENT_ROUNDTABLES_HEADER_BYTES
      );
      if (recent) headers['X-Calmon-Recent-Roundtables'] = recent;
      return headers;
    };

    app.get('/api/v1/workflows', proxyStateRoute('/api/v1/workflows', workflowsStateHeaders));
    app.get(
      '/api/v1/office/state',
      proxyStateRoute('/api/v1/office/state', officeStateHeaders)
    );

    // --- Domínio workspace (Lote E): 8 leituras migradas ---
    // Mesmos tetos do Axum (`routes/workspace.rs`). Estado acima do teto é
    // OMITIDO (nunca truncado): o Axum responde 503 e cai no Express.
    const MAX_WORKSPACE_PROJECTS_HEADER_BYTES = 8_192;
    const MAX_PROJECT_MEMORIES_HEADER_BYTES = 12_288;
    const MAX_IDE_FILES_HEADER_BYTES = 12_288;
    const MAX_IDE_CHECKPOINTS_HEADER_BYTES = 12_288;

    const workspaceProjectsHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const projects = boundedHeaderSafeJsonOrNull(
        serverState.workspaceProjects,
        MAX_WORKSPACE_PROJECTS_HEADER_BYTES
      );
      if (projects) headers['X-Calmon-Workspace-Projects'] = projects;
      return headers;
    };

    const projectMemoriesHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const memories = boundedHeaderSafeJsonOrNull(
        Array.from(serverState.projectMemories.entries()),
        MAX_PROJECT_MEMORIES_HEADER_BYTES
      );
      if (memories) headers['X-Calmon-Project-Memories'] = memories;
      return headers;
    };

    const ideCheckpointsHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {};
      const checkpoints = boundedHeaderSafeJsonOrNull(
        serverState.ideCheckpoints,
        MAX_IDE_CHECKPOINTS_HEADER_BYTES
      );
      if (checkpoints) headers['X-Calmon-Ide-Checkpoints'] = checkpoints;
      return headers;
    };

    const ideWorkspaceHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
      };
      const files = boundedHeaderSafeJsonOrNull(serverState.ideFiles, MAX_IDE_FILES_HEADER_BYTES);
      if (files) headers['X-Calmon-Ide-Files'] = files;
      const checkpoints = boundedHeaderSafeJsonOrNull(
        serverState.ideCheckpoints,
        MAX_IDE_CHECKPOINTS_HEADER_BYTES
      );
      if (checkpoints) headers['X-Calmon-Ide-Checkpoints'] = checkpoints;
      return headers;
    };

    // GETs sem corpo e POSTs sem efeito (open-root/open-folder/open-code): o
    // mesmo proxy repassa credencial, guard CSRF e o host original.
    const proxyWorkspaceRoute =
      (method: 'GET' | 'POST', stateHeaders: () => Record<string, string>) =>
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.path}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...stateHeaders(),
            },
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const body = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(body);
        } catch (err) {
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          next();
        }
      };

    app.get(
      '/api/v1/workspace/projects',
      proxyWorkspaceRoute('GET', workspaceProjectsHeaders)
    );
    app.get(
      '/api/v1/workspace/projects/:id/memory',
      proxyWorkspaceRoute('GET', projectMemoriesHeaders)
    );
    app.get(
      '/api/v1/workspace/projects/:id/git-history',
      proxyWorkspaceRoute('GET', ideCheckpointsHeaders)
    );
    app.get(
      '/api/v1/workspace/projects/:id/preview',
      proxyWorkspaceRoute('GET', workspaceProjectsHeaders)
    );
    app.post('/api/v1/workspace/open-root', proxyWorkspaceRoute('POST', () => ({})));
    app.post(
      '/api/v1/workspace/projects/:id/open-folder',
      proxyWorkspaceRoute('POST', workspaceProjectsHeaders)
    );
    app.post('/api/v1/workspace/projects/:id/open-code', proxyWorkspaceRoute('POST', () => ({})));
    app.get('/api/v1/ide/workspace', proxyWorkspaceRoute('GET', ideWorkspaceHeaders));
    // `GET /workspace/projects/:id/file` lê primeiro o store da IDE, depois os
    // projetos e por fim o disco (path guard + Vault): os três estados vão por
    // header. O `?path=` é preservado.
    const workspaceFileHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
      };
      const projects = boundedHeaderSafeJsonOrNull(
        serverState.workspaceProjects,
        MAX_WORKSPACE_PROJECTS_HEADER_BYTES
      );
      if (projects) headers['X-Calmon-Workspace-Projects'] = projects;
      const files = boundedHeaderSafeJsonOrNull(serverState.ideFiles, MAX_IDE_FILES_HEADER_BYTES);
      if (files) headers['X-Calmon-Ide-Files'] = files;
      return headers;
    };
    app.get(
      '/api/v1/workspace/projects/:id/file',
      proxyStateRoute(
        (req) => `/api/v1/workspace/projects/${encodeURIComponent(String(req.params.id))}/file`,
        workspaceFileHeaders,
        true
      )
    );
    // Export ZIP do projeto: o Axum lê `ide_files`/`workspace_projects` do
    // SQLite e devolve `application/zip` (sem header de estado).
    app.get(
      '/api/v1/workspace/projects/:id/export-zip',
      proxyBinaryRoute(
        (req) =>
          `/api/v1/workspace/projects/${encodeURIComponent(String(req.params.id))}/export-zip`
      )
    );

    // --- Domínio knowledge (Lote G): 4 leituras migradas ---
    // knowledge/brain leem o snapshot direto do SQLite no Axum; federation
    // recebe o estado em memória do Node por headers internos. Acima do teto o
    // header é OMITIDO (nunca truncado): o Axum responde 503 e cai no Express.
    const MAX_FEDERATION_PEERS_HEADER_BYTES = 8_192;
    const MAX_FEDERATION_MESSAGES_HEADER_BYTES = 12_288;
    const MAX_SHARED_ASSETS_HEADER_BYTES = 12_288;
    const MAX_USER_PROFILES_HEADER_BYTES = 8_192;

    const federationStateHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Household-Memories': String(
          serverState.brainMemories.filter((memory) => memory.layer === 'household').length
        ),
      };
      const peers = boundedHeaderSafeJsonOrNull(
        serverState.assistantPeers,
        MAX_FEDERATION_PEERS_HEADER_BYTES
      );
      if (peers) headers['X-Calmon-Federation-Peers'] = peers;
      const messages = boundedHeaderSafeJsonOrNull(
        serverState.assistantRelayMessages,
        MAX_FEDERATION_MESSAGES_HEADER_BYTES
      );
      if (messages) headers['X-Calmon-Federation-Messages'] = messages;
      const assets = boundedHeaderSafeJsonOrNull(
        serverState.sharedAssetTransfers,
        MAX_SHARED_ASSETS_HEADER_BYTES
      );
      if (assets) headers['X-Calmon-Shared-Assets'] = assets;
      const profiles = boundedHeaderSafeJsonOrNull(
        Array.from(userProfiles.entries()),
        MAX_USER_PROFILES_HEADER_BYTES
      );
      if (profiles) headers['X-Calmon-User-Profiles'] = profiles;
      return headers;
    };

    // GETs sem corpo e o POST de busca (somente leitura): repassa credencial,
    // guard CSRF, host original e o corpo bruto quando existe.
    const proxyKnowledgeRoute =
      (method: 'GET' | 'POST', stateHeaders: () => Record<string, string> = () => ({})) =>
      async (req: Request, res: Response, next: NextFunction) => {
        const body = await readRawBody(req);
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.originalUrl}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...stateHeaders(),
              ...(body
                ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
                : {}),
            },
            body: body as unknown as BodyInit,
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const text = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(text);
        } catch (err) {
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          if (body) {
            try {
              req.body = JSON.parse(body.toString('utf8'));
            } catch {
              req.body = {};
            }
            (req as Request & { _body?: boolean })._body = true;
          }
          next();
        }
      };

    app.get('/api/v1/knowledge/documents', proxyKnowledgeRoute('GET'));
    app.post('/api/v1/knowledge/search', proxyKnowledgeRoute('POST'));
    app.get('/api/v1/brain/memories', proxyKnowledgeRoute('GET'));
    app.get(
      '/api/v1/assistants/federation',
      proxyKnowledgeRoute('GET', federationStateHeaders)
    );

    // --- Domínio security (Lote P): 5 leituras migradas ---
    // O Node segue a fonte da verdade do estado de segurança; o red-team e o
    // status recebem os valores por headers internos e o restante é constante.
    // Matriz/incidentes acima do teto são OMITIDOS (nunca truncados): o Axum
    // responde 503 e o Express atende.
    const MAX_PERMISSIONS_MATRIX_HEADER_BYTES = 12_288;
    const MAX_QUARANTINED_AGENTS_HEADER_BYTES = 4_096;
    const MAX_SENTINEL_INCIDENTS_HEADER_BYTES = 12_288;

    const cyberShieldHeaders = (): Record<string, string> => ({
      'X-Calmon-Network-Isolated': serverState.networkIsolated ? '1' : '0',
      'X-Calmon-Kill-Switch': serverState.killSwitchActive ? '1' : '0',
      'X-Calmon-Pending-Approvals': String(
        serverState.approvals.filter((approval) => approval.status === 'pending').length
      ),
    });

    const redTeamHeaders = (): Record<string, string> => ({
      'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
      'X-Calmon-Pii-Shield': serverState.piiShieldEnabled ? '1' : '0',
      'X-Calmon-Ide-Files-Count': String(serverState.ideFiles.length),
    });

    const permissionsMatrixHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
      };
      const matrix = boundedHeaderSafeJsonOrNull(
        serverState.permissionsMatrix,
        MAX_PERMISSIONS_MATRIX_HEADER_BYTES
      );
      if (matrix) headers['X-Calmon-Permissions-Matrix'] = matrix;
      return headers;
    };

    const sentinelHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
        'X-Calmon-Kill-Switch': serverState.killSwitchActive ? '1' : '0',
        'X-Calmon-Pii-Shield': serverState.piiShieldEnabled ? '1' : '0',
      };
      const quarantined = boundedHeaderSafeJsonOrNull(
        serverState.quarantinedAgents,
        MAX_QUARANTINED_AGENTS_HEADER_BYTES
      );
      if (quarantined) headers['X-Calmon-Quarantined-Agents'] = quarantined;
      const incidents = boundedHeaderSafeJsonOrNull(
        serverState.sentinelIncidents,
        MAX_SENTINEL_INCIDENTS_HEADER_BYTES
      );
      if (incidents) headers['X-Calmon-Sentinel-Incidents'] = incidents;
      return headers;
    };

    // GETs sem corpo e o POST puro do red-team: repassa credencial, guard
    // CSRF/Origin, host original e o estado do Node.
    const proxySecurityRead =
      (method: 'GET' | 'POST', stateHeaders: () => Record<string, string>) =>
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const upstream = await fetch(`${axumBaseUrl}${req.path}`, {
            method,
            headers: {
              ...sessionForwardHeaders(req),
              ...(req.headers['x-csrf-token']
                ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
                : {}),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
              ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
              ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
              ...stateHeaders(),
            },
            signal: AbortSignal.timeout(AXUM_PROXY_TIMEOUT_MS),
          });
          if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
          const body = await upstream.text();
          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type');
          if (contentType) res.setHeader('Content-Type', contentType);
          res.send(body);
        } catch (err) {
          console.warn(
            `[axum-proxy] ${method} ${req.path} indisponível no Axum; usando Express:`,
            err instanceof Error ? err.message : err
          );
          next();
        }
      };

    app.get(
      '/api/v1/security/cyber-shield-status',
      proxySecurityRead('GET', cyberShieldHeaders)
    );
    app.get('/api/v1/security/policy-templates', proxySecurityRead('GET', () => ({})));
    app.post(
      '/api/v1/security/red-team/:projectId',
      proxySecurityRead('POST', redTeamHeaders)
    );
    app.get(
      '/api/v1/security/permissions-matrix',
      proxySecurityRead('GET', permissionsMatrixHeaders)
    );
    app.get('/api/v1/security/sentinel', proxySecurityRead('GET', sentinelHeaders));

    app.get('/api/v1/system/update-check', async (_req, res, next) => {
      try {
        const upstream = await fetch(`${axumBaseUrl}/api/v1/system/update-check`, {
          signal: AbortSignal.timeout(2000),
        });
        if (!upstream.ok) throw new Error(`axum_http_${upstream.status}`);
        res.json(await upstream.json());
      } catch (err) {
        console.warn(
          '[axum-proxy] GET /api/v1/system/update-check indisponível no Axum; usando Express:',
          err instanceof Error ? err.message : err
        );
        next();
      }
    });
    // O kill-switch segue no Node como fonte da verdade nesta fase: o valor é
    // repassado ao Axum pelo header interno X-Calmon-Kill-Switch.
    app.get('/api/v1/system/health', async (_req, res, next) => {
      try {
        const upstream = await fetch(`${axumBaseUrl}/api/v1/system/health`, {
          headers: { 'X-Calmon-Kill-Switch': serverState.killSwitchActive ? '1' : '0' },
          signal: AbortSignal.timeout(2000),
        });
        if (!upstream.ok) throw new Error(`axum_http_${upstream.status}`);
        res.json(await upstream.json());
      } catch (err) {
        console.warn(
          '[axum-proxy] GET /api/v1/system/health indisponível no Axum; usando Express:',
          err instanceof Error ? err.message : err
        );
        next();
      }
    });
    // --- IA e SSE (P0): encaminhamento sem buffer ---
    // As rotas de IA do Axum só existem com CALMON_RUST_ASSISTANT_LOOP ligada
    // (`AssistantRuntime::from_env`); sem a flag o Express atende como hoje.
    // O kill switch vai por header porque os handlers chamam `contain` antes
    // de abrir o SSE/inferência. `GET /system/server-logs/stream` é SSE sem IA
    // e o Axum a registra sempre, então não depende da flag.
    const aiContainmentHeaders = (): Record<string, string> => ({
      'X-Calmon-Kill-Switch': serverState.killSwitchActive ? '1' : '0',
    });
    const proxyAiJsonRoute = proxyBodyRoute('POST', {
      stateHeaders: aiContainmentHeaders,
      timeoutMs: AXUM_AI_PROXY_TIMEOUT_MS,
    });

    app.get('/api/v1/system/server-logs/stream', proxyStreamRoute('GET'));

    if (rustAssistantLoopEnabled) {
      // SSE: o corpo é repassado incrementalmente, sem esperar o fim.
      app.post('/api/v1/chat/stream', proxyStreamRoute('POST', aiContainmentHeaders));
      app.post(
        '/api/v1/assistant/command/stream',
        proxyStreamRoute('POST', aiContainmentHeaders)
      );
      app.post('/api/v1/agents/:role/stream', proxyStreamRoute('POST', aiContainmentHeaders));
      app.post('/api/v1/coding/run/stream', proxyStreamRoute('POST'));

      // Respostas JSON de IA: mesmo pipeline, com o teto maior de inferência.
      app.post('/api/v1/chat', proxyAiJsonRoute);
      app.post('/api/v1/chat/compare', proxyAiJsonRoute);
      app.post('/api/v1/chat/runs/:runId/resume', proxyAiJsonRoute);
      app.post('/api/v1/assistant/command', proxyAiJsonRoute);
      app.post('/api/v1/agents/:role/playground', proxyAiJsonRoute);
      app.post('/api/v1/agents/:role/task', proxyAiJsonRoute);
      app.post(
        '/api/v1/models/arena',
        proxyBodyRoute('POST', { timeoutMs: AXUM_AI_PROXY_TIMEOUT_MS })
      );
      app.post(
        '/api/v1/artifacts/inline-edit',
        proxyBodyRoute('POST', { timeoutMs: AXUM_AI_PROXY_TIMEOUT_MS })
      );
      app.post(
        '/api/v1/artifacts/generate',
        proxyBodyRoute('POST', { timeoutMs: AXUM_AI_PROXY_TIMEOUT_MS })
      );
      app.post(
        '/api/v1/office/roundtable',
        proxyBodyRoute('POST', { timeoutMs: AXUM_AI_PROXY_TIMEOUT_MS })
      );
    }
  }

  // Fase 5 (porta G9): CALMON_RUST_WRITES=skills delega as 6 rotas de escrita do
  // domínio skills ao Axum. Diferente do proxy de leitura, NÃO existe fallback
  // para o Express: duas vias escrevendo o mesmo domínio violariam o ADR-008.
  // Flag desligada (default) = nenhuma rota registrada aqui; o Express atende
  // como hoje, byte a byte.
  const rustWriteDomains = parseRustWriteDomains(process.env.CALMON_RUST_WRITES);
  if (rustWriteDomains.has('skills')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava no SQLite; a memória do Express é recarregada do snapshot
    // para que as leituras seguintes (GET /skills) reflitam a escrita.
    const refreshSkillsMemory = () => {
      if (!localStore) return;
      try {
        const saved = localStore.loadStateNamespace<unknown>('skills_list');
        if (Array.isArray(saved)) {
          serverState.skillsList = saved as typeof serverState.skillsList;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxySkillsWrite = async (req: Request, res: Response) => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) {
          if (req.path === '/api/v1/skills/ponytail') {
            try {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed === 'object') serverState.ponytailState = parsed;
            } catch {
              // Resposta não-JSON não altera a memória.
            }
          } else {
            refreshSkillsMemory();
          }
        }
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de skills indisponível.',
          error: 'Escritor Rust de skills indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 6 rotas de escrita de skills (as mesmas do skillsRouter).
    app.post('/api/v1/skills/:id/toggle', proxySkillsWrite);
    app.post('/api/v1/skills/:id/assign-agents', proxySkillsWrite);
    app.post('/api/v1/skills/ponytail', proxySkillsWrite);
    app.post('/api/v1/skills/create', proxySkillsWrite);
    app.post('/api/v1/skills/import-ecc', proxySkillsWrite);
    app.delete('/api/v1/skills/:id', proxySkillsWrite);
  }

  // Fase 5: CALMON_RUST_WRITES contendo `notebooks` delega as 7 rotas de
  // escrita do domínio ao Axum, também SEM fallback para o Express.
  if (rustWriteDomains.has('notebooks')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const forwardNotebookWrite = async (
      req: Request,
      res: Response,
      body: Buffer | undefined
    ): Promise<void> => {
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de notebooks indisponível.',
          error: 'Escritor Rust de notebooks indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // Só o que NÃO é escrita SQLite continua no Node, uma vez, no proxy:
    // - upload: extração do arquivo (exceljs, transcrição de áudio, PDF/DOCX);
    // - link: fetch externo + limpeza do HTML.
    // O Axum recebe o conteúdo final e executa o INSERT/UPDATE sob lease.
    const prepareNotebookWrite = async (
      req: Request
    ): Promise<{ body?: Buffer; early?: { status: number; json: unknown } }> => {
      const rawBody = await readRawBody(req);
      if (req.method !== 'POST') return { body: rawBody };
      let body: Record<string, unknown> = {};
      if (rawBody && rawBody.length) {
        try {
          body = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
        } catch {
          body = {};
        }
      }
      if (/\/sources\/upload$/.test(req.path)) {
        const filename = String(body.filename || 'arquivo.txt').trim();
        const b64 = String(body.base64 || '').trim();
        if (!b64) {
          return {
            early: { status: 400, json: { detail: 'Arquivo vazio.', code: 'NOTEBOOK_EMPTY_UPLOAD' } },
          };
        }
        try {
          const buffer = Buffer.from(b64, 'base64');
          const extracted = await extractTextFromUploadedFile(filename, buffer);
          return {
            body: Buffer.from(
              JSON.stringify({
                title: filename,
                source_type: extracted.sourceType,
                content: extracted.content,
              })
            ),
          };
        } catch (err) {
          return {
            early: {
              status: 400,
              json: {
                detail: err instanceof Error ? err.message : 'Falha ao processar arquivo.',
                code: 'NOTEBOOK_UPLOAD_FAILED',
              },
            },
          };
        }
      }
      if (/\/sources$/.test(req.path)) {
        let finalContent = String(body.content || '').trim();
        if (body.source_type === 'link' && /^https?:\/\//i.test(finalContent)) {
          if (!isSafePublicWebUrl(finalContent)) {
            return {
              early: {
                status: 400,
                json: {
                  detail: 'URL bloqueada pela política de segurança.',
                  code: 'UNSAFE_URL',
                },
              },
            };
          }
          try {
            const pageResp = await fetch(finalContent, { signal: AbortSignal.timeout(7000) });
            if (pageResp.ok) {
              const rawHtml = await pageResp.text();
              const extracted = extractReadableTextFromHtml(rawHtml);
              if (extracted) {
                finalContent = `Fonte Web: ${finalContent}\n\n${extracted.slice(0, 80_000)}`;
              }
            }
          } catch {
            // mantém a URL registrada caso o site bloqueie fetch
          }
        }
        return { body: Buffer.from(JSON.stringify({ ...body, content: finalContent })) };
      }
      return { body: rawBody };
    };

    const proxyNotebookWrite = async (req: Request, res: Response): Promise<void> => {
      const prepared = await prepareNotebookWrite(req);
      if (prepared.early) {
        res.status(prepared.early.status).json(prepared.early.json);
        return;
      }
      await forwardNotebookWrite(req, res, prepared.body);
    };

    // As 7 rotas de escrita de notebooks (as mesmas do notebooksRouter).
    app.post('/api/v1/notebooks/folders', proxyNotebookWrite);
    app.delete('/api/v1/notebooks/folders/:id', proxyNotebookWrite);
    app.post('/api/v1/notebooks/folders/:id/sources', proxyNotebookWrite);
    app.post('/api/v1/notebooks/folders/:id/sources/upload', proxyNotebookWrite);
    app.patch('/api/v1/notebooks/folders/:id/sources/:sourceId', proxyNotebookWrite);
    app.delete('/api/v1/notebooks/folders/:id/sources/:sourceId', proxyNotebookWrite);
    app.post('/api/v1/notebooks/folders/:id/deliverables', proxyNotebookWrite);
  }

  // Fase 5 (Lote F): CALMON_RUST_WRITES contendo `workflows` delega as 4 rotas
  // de CRUD do domínio ao Axum, também SEM fallback para o Express. As rotas de
  // IA/streaming (`POST /workflows/:id/run`, `POST /office/roundtable`) seguem
  // no Express e não são interceptadas aqui.
  if (rustWriteDomains.has('workflows')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava no SQLite; a memória do Express é recarregada do snapshot
    // para que as leituras seguintes (GET /workflows) reflitam a escrita.
    const refreshWorkflowsMemory = () => {
      if (!localStore) return;
      try {
        const saved = localStore.loadStateNamespace<unknown>('saved_workflows');
        if (Array.isArray(saved)) {
          serverState.savedWorkflows = saved as typeof serverState.savedWorkflows;
        }
        const runs = localStore.loadStateNamespace<unknown>('workflow_runs');
        if (Array.isArray(runs)) {
          serverState.workflowRuns = runs as typeof serverState.workflowRuns;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxyWorkflowWrite = async (req: Request, res: Response) => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshWorkflowsMemory();
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de workflows indisponível.',
          error: 'Escritor Rust de workflows indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 4 rotas de CRUD de workflows (as mesmas do workflowsRouter).
    app.post('/api/v1/workflows', proxyWorkflowWrite);
    app.put('/api/v1/workflows/:id', proxyWorkflowWrite);
    app.delete('/api/v1/workflows/:id', proxyWorkflowWrite);
    app.post('/api/v1/workflows/generate', proxyWorkflowWrite);
    // Execução dos nós: a IA roda no runtime do Axum e o fluxo/execuções são
    // gravados no snapshot sob o lease `workflows`; o proxy recarrega a memória.
    app.post('/api/v1/workflows/:id/run', proxyWorkflowWrite);
  }

  // Fase 5 (Lote E): CALMON_RUST_WRITES contendo `workspace` delega as 5
  // escritas de dados do domínio ao Axum, SEM fallback para o Express. As
  // rotas adiadas (IA/WebSocket/binários/disco: import, file, export-zip,
  // architecture, ide/propose, ide/apply, restore e symbols) não são
  // interceptadas aqui.
  if (rustWriteDomains.has('workspace')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava no SQLite; a memória do Express é recarregada dos quatro
    // namespaces de `persistWorkspace` para as leituras seguintes refletirem.
    const refreshWorkspaceMemory = () => {
      if (!localStore) return;
      try {
        const projects = localStore.loadStateNamespace<unknown>('workspace_projects');
        if (Array.isArray(projects)) {
          serverState.workspaceProjects = projects as typeof serverState.workspaceProjects;
        }
        const files = localStore.loadStateNamespace<unknown>('ide_files');
        if (Array.isArray(files)) serverState.ideFiles = files as typeof serverState.ideFiles;
        const checkpoints = localStore.loadStateNamespace<unknown>('ide_checkpoints');
        if (Array.isArray(checkpoints)) {
          serverState.ideCheckpoints = checkpoints as typeof serverState.ideCheckpoints;
        }
        const memories = localStore.loadStateNamespace<unknown>('project_memories');
        if (Array.isArray(memories)) {
          serverState.projectMemories.clear();
          for (const pair of memories) {
            if (!Array.isArray(pair) || pair.length < 2) continue;
            const [key, value] = pair;
            if (key && value) serverState.projectMemories.set(String(key), value);
          }
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxyWorkspaceWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      // Estado do Node que os handlers de IDE exigem (mesmos tetos do Axum).
      // Fora dessas rotas só `files/write` precisa do Vault Lock.
      const MAX_IDE_FILES_HEADER_BYTES = 12_288;
      const MAX_WORKSPACE_PROJECTS_HEADER_BYTES = 8_192;
      const asciiJson = (value: unknown): string =>
        JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
          `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
        );
      const boundedJsonOrNull = (value: unknown, limit: number): string | null => {
        const full = asciiJson(value);
        return Buffer.byteLength(full, 'utf8') <= limit ? full : null;
      };
      const workspaceWriteStateHeaders = (): Record<string, string> => {
        const isIdeRoute =
          /\/ide\/(propose|apply)$/.test(req.path) ||
          /\/ide\/checkpoints\/[^/]+\/restore$/.test(req.path);
        if (!isIdeRoute) {
          return /\/files\/write$/.test(req.path)
            ? { 'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0' }
            : {};
        }
        const headers: Record<string, string> = {
          'X-Calmon-Vault-Locked': serverState.vaultLocked ? '1' : '0',
        };
        const files = boundedJsonOrNull(serverState.ideFiles, MAX_IDE_FILES_HEADER_BYTES);
        if (files) headers['X-Calmon-Ide-Files'] = files;
        const projects = boundedJsonOrNull(
          serverState.workspaceProjects,
          MAX_WORKSPACE_PROJECTS_HEADER_BYTES
        );
        if (projects) headers['X-Calmon-Workspace-Projects'] = projects;
        return headers;
      };
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            // Vault Lock segue no Node como fonte da verdade nesta fase.
            ...workspaceWriteStateHeaders(),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshWorkspaceMemory();
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de workspace indisponível.',
          error: 'Escritor Rust de workspace indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 5 escritas de dados do domínio workspace.
    app.delete('/api/v1/workspace/projects/:id', proxyWorkspaceWrite);
    app.post('/api/v1/workspace/projects/:id/files/write', proxyWorkspaceWrite);
    app.post('/api/v1/workspace/projects/:id/memory', proxyWorkspaceWrite);
    app.post('/api/v1/workspace/projects/:id/rollback', proxyWorkspaceWrite);
    app.post('/api/v1/workspace/projects/:id/dockerize', proxyWorkspaceWrite);
    // Import de pasta e mutações da IDE: o Axum lê `ideFiles`/
    // `workspaceProjects`/Vault por header (montados acima) e grava sob o lease.
    app.post('/api/v1/workspace/import', proxyWorkspaceWrite);
    app.post('/api/v1/ide/propose', proxyWorkspaceWrite);
    app.post('/api/v1/ide/apply', proxyWorkspaceWrite);
    app.post('/api/v1/ide/checkpoints/:id/restore', proxyWorkspaceWrite);
  }

  // Fase 5 (Lote G): CALMON_RUST_WRITES contendo `knowledge` delega as 7
  // escritas de dados do domínio + o upload multipart/JSON (5/2 MB) e o
  // index-folder (disco + path guard) ao Axum, SEM fallback para o Express.
  // As rotas de estado em memória dos assistentes continuam no Express.
  if (rustWriteDomains.has('knowledge')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava no SQLite; a memória do Express é recarregada do snapshot
    // para as leituras seguintes refletirem a escrita.
    const refreshKnowledgeMemory = () => {
      if (!localStore) return;
      try {
        const saved = localStore.loadStateNamespace<unknown>('knowledge_docs');
        if (Array.isArray(saved)) {
          serverState.knowledgeDocs = saved as typeof serverState.knowledgeDocs;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const refreshBrainMemories = () => {
      if (!localStore) return;
      try {
        const saved = localStore.loadStateNamespace<unknown>('brain_memories');
        if (Array.isArray(saved)) {
          serverState.brainMemories = saved as typeof serverState.brainMemories;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    // Flags de segurança que o Node continua dono nesta fase: o Axum só grava
    // o snapshot com o `brainAutoDistill` novo.
    const securityFlagsHeaders = (): Record<string, string> => {
      const raw = JSON.stringify({
        networkIsolated: serverState.networkIsolated,
        killSwitchActive: serverState.killSwitchActive,
        vaultLocked: serverState.vaultLocked,
        piiShieldEnabled: serverState.piiShieldEnabled,
        quarantinedAgents: serverState.quarantinedAgents,
        onboardingCompleted: serverState.onboardingCompleted,
      }).replace(/[\u007f-\uffff]/g, (ch) =>
        `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
      );
      return Buffer.byteLength(raw, 'utf8') <= 4_096
        ? { 'X-Calmon-Security-Flags': raw }
        : {};
    };

    const proxyKnowledgeWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(/\/brain\/settings$/.test(req.path) ? securityFlagsHeaders() : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) {
          if (req.path.startsWith('/api/v1/knowledge/')) {
            refreshKnowledgeMemory();
          } else if (req.path === '/api/v1/brain/settings') {
            try {
              const parsed = JSON.parse(text);
              serverState.brainAutoDistill = Boolean(parsed?.auto_distill_enabled);
            } catch {
              // Resposta não-JSON não altera a memória.
            }
          } else {
            refreshBrainMemories();
            // O handler Express emitia eventos WS; o Axum não tem clientes,
            // então o proxy os reemite a partir da resposta já validada.
            try {
              const parsed = JSON.parse(text);
              const id = decodeURIComponent(req.path.split('/').pop() || '');
              if (req.method === 'POST' && req.path === '/api/v1/brain/memories') {
                broadcastRealtimeEvent('brain_memory_updated', {
                  action: 'created',
                  memory: parsed,
                });
              } else if (req.method === 'POST' && req.path === '/api/v1/brain/distill') {
                broadcastRealtimeEvent('brain_memory_updated', {
                  action: 'distilled',
                  memory: parsed,
                });
              } else if (req.method === 'PUT') {
                broadcastRealtimeEvent('brain_memory_updated', {
                  action: 'updated',
                  memory: parsed,
                });
              } else if (req.method === 'DELETE') {
                broadcastRealtimeEvent('brain_memory_updated', { action: 'deleted', id });
              }
            } catch {
              // Evento é best-effort: a escrita já foi confirmada.
            }
          }
        }
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de knowledge indisponível.',
          error: 'Escritor Rust de knowledge indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 7 escritas de dados do domínio knowledge + o subconjunto binário/
    // multipart migrado (upload 5 MB e index-folder no disco com path guard).
    app.post('/api/v1/knowledge/index-text', proxyKnowledgeWrite);
    app.post('/api/v1/knowledge/upload', proxyKnowledgeWrite);
    app.post('/api/v1/knowledge/index-folder', proxyKnowledgeWrite);
    app.delete('/api/v1/knowledge/documents/:name', proxyKnowledgeWrite);
    app.post('/api/v1/brain/memories', proxyKnowledgeWrite);
    app.post('/api/v1/brain/distill', proxyKnowledgeWrite);
    app.put('/api/v1/brain/memories/:id', proxyKnowledgeWrite);
    app.delete('/api/v1/brain/memories/:id', proxyKnowledgeWrite);
    app.put('/api/v1/brain/settings', proxyKnowledgeWrite);
  }

  // Fase 5 (Lote H): CALMON_RUST_WRITES contendo `packs` delega as 3 escritas
  // do Estúdio de Pacotes ao Axum, SEM fallback para o Express. As rotas de
  // provisionamento/versionamento (`/packs`, `/packs/updates`, `/packs/registry`,
  // install, uninstall e updates/apply) seguem no Express e não são
  // interceptadas: elas dependem do estado em memória do Node.
  if (rustWriteDomains.has('packs')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava no SQLite; a memória do Express é recarregada do snapshot
    // (o DELETE de pacote filtra `agents_list`) para as leituras seguintes.
    const refreshPacksMemory = () => {
      if (!localStore) return;
      try {
        const agents = localStore.loadStateNamespace<unknown>('agents_list');
        if (Array.isArray(agents)) {
          serverState.agentsList = agents as typeof serverState.agentsList;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxyPacksWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshPacksMemory();
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de packs indisponível.',
          error: 'Escritor Rust de packs indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 3 escritas de CRUD do Estúdio de Pacotes.
    app.post('/api/v1/admin/packs', proxyPacksWrite);
    app.put('/api/v1/admin/packs/:packId', proxyPacksWrite);
    app.delete('/api/v1/admin/packs/:packId', proxyPacksWrite);
    // Instalação de pacote do usuário (`/packs/:packId/install`): o Axum grava
    // `installed_packs` e provisiona sob o mesmo lease `packs`.
    app.post('/api/v1/packs/:packId/install', proxyPacksWrite);
  }

  // Fase 5 (Lote U): CALMON_RUST_WRITES contendo `integrations` delega as 4
  // escritas de estado do domínio ao Axum, SEM fallback para o Express. As 9
  // adiadas (GitHub/Figma/incorporate e OAuth) seguem no Express e não são
  // interceptadas: dependem de rede externa, IA, OAuth ou de multi-namespace.
  if (rustWriteDomains.has('integrations')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // O Axum grava `integration_connectors`/`context_sets` no SQLite; a memória
    // do Express é recarregada do snapshot (mesmas regras da hidratação:
    // conectores só quando não vazios, context sets sempre que for array).
    const refreshIntegrationsMemory = () => {
      if (!localStore) return;
      try {
        const connectors = localStore.loadStateNamespace<unknown>('integration_connectors');
        if (Array.isArray(connectors) && connectors.length > 0) {
          serverState.integrationConnectors =
            connectors as typeof serverState.integrationConnectors;
        }
        const contextSets = localStore.loadStateNamespace<unknown>('context_sets');
        if (Array.isArray(contextSets)) {
          serverState.contextSets = contextSets as typeof serverState.contextSets;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    // O segredo puro e a conectividade do Hugging Face vivem só na memória do
    // Express (o snapshot guarda o `masked_token`): depois de um 2xx o proxy
    // replica o que o handler Express teria feito.
    const mirrorConnectorMemory = (req: Request, body: Buffer | undefined) => {
      if (req.method !== 'PUT') return;
      const match = /^\/api\/v1\/integrations\/([^/]+)$/.exec(req.path);
      if (!match) return;
      const id = decodeURIComponent(match[1]);
      let parsed: any = {};
      try {
        parsed = body ? JSON.parse(body.toString('utf8')) : {};
      } catch {
        return;
      }
      if (typeof parsed?.connected === 'boolean' && id === 'huggingface') {
        serverState.providerConnectivity = {
          ...serverState.providerConnectivity,
          huggingface_connected: parsed.connected,
        };
      }
      if (typeof parsed?.token === 'string' && parsed.token.trim()) {
        serverState.integrationSecrets.set(id as any, parsed.token.trim());
      }
    };

    const proxyIntegrationsWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) {
          refreshIntegrationsMemory();
          mirrorConnectorMemory(req, body);
        }
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de integrations indisponível.',
          error: 'Escritor Rust de integrations indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 4 escritas migradas (conector + context sets).
    app.put('/api/v1/integrations/:id', proxyIntegrationsWrite);
    app.post('/api/v1/integrations/context-sets', proxyIntegrationsWrite);
    app.put('/api/v1/integrations/context-sets/:id/agents', proxyIntegrationsWrite);
    app.delete('/api/v1/integrations/context-sets/:id', proxyIntegrationsWrite);
  }

  // Fase 5 (Lote I): CALMON_RUST_WRITES contendo `maestro` delega as 3 escritas
  // do Cérebro Offline ao Axum, SEM fallback para o Express. `POST
  // /maestro/route` segue no Express (motor de roteamento do Maestro +
  // conectores externos) e não é interceptada. O engine do Express lê a fila e
  // a cache direto do SQLite a cada requisição, então não há memória a
  // recarregar depois de um 2xx.
  if (rustWriteDomains.has('maestro')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const proxyMaestroWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de maestro indisponível.',
          error: 'Escritor Rust de maestro indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 3 escritas do Cérebro Offline.
    app.post('/api/v1/offline-brain/cache', proxyMaestroWrite);
    app.post('/api/v1/offline-brain/queue', proxyMaestroWrite);
    app.post('/api/v1/offline-brain/sync', proxyMaestroWrite);
    // Núcleo offline do roteamento (cache semântica no SQLite); os conectores
    // externos continuam adiados no cabeçalho do domínio.
    app.post('/api/v1/maestro/route', proxyMaestroWrite);
  }

  // Fase 4 (Lote K) + reabertura "execução no SO" (ADR-017):
  // CALMON_RUST_WRITES contendo `remote-control` delega ao Axum as rotas do
  // domínio que executam no host (mídia, entrada, slides, captura de tela,
  // clipboard, status e wol) além de upload/notification. SEM fallback para o
  // Express nas escritas: duas vias executando o domínio violariam o ADR-008.
  // `system-action` (aprovações em serverState + WS) e ring/battery (WS)
  // seguem no Express. O cache de clipboard agora vive no Axum; por isso
  // status/clipboard só são proxiados quando a ponte de eventos existe (o
  // mesmo gate do Axum). Leituras mantêm fallback para o Express.
  if (rustWriteDomains.has('remote-control')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const forwardRemoteControl = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
        method: req.method,
        headers: {
          ...sessionForwardHeaders(req),
          ...(req.headers['x-csrf-token']
            ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
            : {}),
          ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
          ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
          ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
          ...(body
            ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
            : {}),
        },
        body: body as unknown as BodyInit,
        signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
      });
      const text = await upstream.text();
      res.status(upstream.status);
      const contentType = upstream.headers.get('content-type');
      if (contentType) res.setHeader('Content-Type', contentType);
      res.send(text);
    };

    const proxyRemoteControlWrite = async (req: Request, res: Response): Promise<void> => {
      try {
        await forwardRemoteControl(req, res);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de remote-control indisponível.',
          error: 'Escritor Rust de remote-control indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // Leituras têm fallback: o Axum indisponível não pode derrubar o status.
    const proxyRemoteControlRead = async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        await forwardRemoteControl(req, res);
      } catch (err) {
        console.warn(
          `[axum-proxy] ${req.method} ${req.path} indisponível no Axum; usando Express:`,
          err instanceof Error ? err.message : err
        );
        next();
      }
    };

    app.post('/api/v1/remote/wol', proxyRemoteControlWrite);
    app.post('/api/v1/remote/media', proxyRemoteControlWrite);
    app.post('/api/v1/remote/input', proxyRemoteControlWrite);
    app.post('/api/v1/remote/slides', proxyRemoteControlWrite);
    // Eventos WS sem estado persistente: o Axum emite pelo hub/ponte.
    app.post('/api/v1/remote/ring', proxyRemoteControlWrite);
    app.post('/api/v1/remote/battery', proxyRemoteControlWrite);
    app.get('/api/v1/remote/screen-peek', proxyRemoteControlRead);
    // Ação do host com allowlist, aprovação persistida no SQLite e auditoria
    // sob o mesmo lease; o evento WS sai pela ponte Axum → Express.
    app.post('/api/v1/remote/system-action', proxyRemoteControlWrite);
    // `notification`/`upload`/`clipboard`/`status` só são proxiados quando a
    // ponte de eventos está configurada (o Axum só registra essas rotas nesse
    // caso); sem token o Express atende e o cache de clipboard fica só nele.
    if (internalEventToken) {
      app.post('/api/v1/remote/notification', proxyRemoteControlWrite);
      app.post('/api/v1/remote/upload', proxyRemoteControlWrite);
      app.get('/api/v1/remote/clipboard', proxyRemoteControlRead);
      app.post('/api/v1/remote/clipboard', proxyRemoteControlWrite);
      app.get('/api/v1/remote/status', proxyRemoteControlRead);
    }
  }

  // Fase 5 (Lote L): CALMON_RUST_WRITES contendo `studios` delega ao Axum as 5
  // escritas do domínio que têm dono no SQLite, SEM fallback para o Express.
  // `POST /coding/run/stream`, `POST /apps/scaffold`, `DELETE /apps/:id` e as
  // leituras binárias de apps seguem no Express (IA/SSE, ZIP e memória do
  // processo). Após 2xx, a memória do Express é recarregada dos snapshots que o
  // Axum gravou (mock endpoints e approvals); as mensagens de código o store lê
  // direto do SQLite.
  if (rustWriteDomains.has('studios')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const refreshStudiosMemory = (pathname: string) => {
      if (!localStore) return;
      try {
        if (pathname.includes('/mock-server/endpoints')) {
          const saved = localStore.loadStateNamespace<unknown>('mock_endpoints');
          if (Array.isArray(saved)) {
            serverState.mockEndpoints = saved as typeof serverState.mockEndpoints;
          }
        } else if (pathname.includes('/coding/approvals/')) {
          const saved = localStore.loadStateNamespace<unknown>('approvals');
          if (Array.isArray(saved)) {
            serverState.approvals = saved as typeof serverState.approvals;
          }
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxyStudiosWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshStudiosMemory(req.path);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de studios indisponível.',
          error: 'Escritor Rust de studios indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.post('/api/v1/coding/sessions/:id/messages', proxyStudiosWrite);
    app.delete('/api/v1/coding/sessions/:id/messages', proxyStudiosWrite);
    app.post('/api/v1/coding/approvals/:id/decide', proxyStudiosWrite);
    app.post('/api/v1/mock-server/endpoints', proxyStudiosWrite);
    app.delete('/api/v1/mock-server/endpoints/:id', proxyStudiosWrite);
    app.post('/api/v1/backend-studio/sql/apply-draft', proxyStudiosWrite);
  }

  // Fase 5 (Lote M): CALMON_RUST_WRITES contendo `studio-extensions` delega ao
  // Axum as 15 escritas do domínio (pastas, projetos, prompts, versões de
  // artefato, cotas e preferências), SEM fallback para o Express. Todo o estado
  // é SQLite: não há memória do Node a recarregar após 2xx.
  if (rustWriteDomains.has('studio-extensions')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const proxyStudioExtensionsWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de studio-extensions indisponível.',
          error: 'Escritor Rust de studio-extensions indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.post('/api/v1/chat/folders', proxyStudioExtensionsWrite);
    app.patch('/api/v1/chat/folders/:id', proxyStudioExtensionsWrite);
    app.delete('/api/v1/chat/folders/:id', proxyStudioExtensionsWrite);
    app.post('/api/v1/studio-projects', proxyStudioExtensionsWrite);
    app.patch('/api/v1/studio-projects/:id', proxyStudioExtensionsWrite);
    app.delete('/api/v1/studio-projects/:id', proxyStudioExtensionsWrite);
    // Documento do projeto: grava o documento, os chunks locais e dispara o
    // reindex semântico no worker, tudo sob o lease `studio-extensions`.
    app.post('/api/v1/studio-projects/:id/documents', proxyStudioExtensionsWrite);
    app.delete('/api/v1/studio-projects/:id/documents/:docId', proxyStudioExtensionsWrite);
    app.post('/api/v1/prompts', proxyStudioExtensionsWrite);
    app.patch('/api/v1/prompts/:id', proxyStudioExtensionsWrite);
    app.delete('/api/v1/prompts/:id', proxyStudioExtensionsWrite);
    app.post('/api/v1/prompts/:id/use', proxyStudioExtensionsWrite);
    app.post('/api/v1/artifacts/:id/versions', proxyStudioExtensionsWrite);
    app.put('/api/v1/usage/quotas', proxyStudioExtensionsWrite);
    app.post('/api/v1/studios/preferences/visit', proxyStudioExtensionsWrite);
    app.post('/api/v1/studios/preferences/favorite', proxyStudioExtensionsWrite);
  }

  // Fase 5 (Lote N): CALMON_RUST_WRITES contendo `agents` delega ao Axum as 5
  // escritas migradas do domínio, SEM fallback para o Express. As rotas de IA,
  // streaming, ZIP, pacote/núcleo e CRUD do catálogo seguem no Express.
  if (rustWriteDomains.has('agents')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // Depois de 2xx, a memória do Express é recarregada dos namespaces que o
    // Axum acabou de gravar (as leituras seguintes continuam coerentes).
    const refreshAgentsMemory = () => {
      if (!localStore) return;
      try {
        const agents = localStore.loadStateNamespace<unknown>('agents_list');
        if (Array.isArray(agents)) {
          serverState.agentsList = agents as typeof serverState.agentsList;
        }
        const routes = localStore.loadStateNamespace<unknown>('agent_routes');
        if (Array.isArray(routes)) {
          serverState.agentRoutes = routes as typeof serverState.agentRoutes;
        }
        const memories = localStore.loadStateNamespace<unknown>('agent_memories');
        if (Array.isArray(memories)) {
          serverState.agentMemories.clear();
          for (const [key, value] of normalizePersistedAgentMemoryEntries(memories)) {
            serverState.agentMemories.set(key, value as Array<Record<string, unknown>>);
          }
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    const proxyAgentsWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      // Estado do Node só exigido pelo PUT de rota de modelo (modelo padrão).
      let hybridHeader: string | null = null;
      if (req.method === 'PUT' && /\/agent-routes\//.test(req.path)) {
        const raw = JSON.stringify(serverState.hybridConfig).replace(
          /[\u007f-\uffff]/g,
          (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
        );
        hybridHeader = Buffer.byteLength(raw, 'utf8') <= 2_048 ? raw : null;
      }
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            // O modelo padrão da rota de modelo vem de hybridConfig.
            ...(hybridHeader ? { 'X-Calmon-Hybrid-Config': hybridHeader } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshAgentsMemory();
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de agents indisponível.',
          error: 'Escritor Rust de agents indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.post('/api/v1/agents/:role/memories', proxyAgentsWrite);
    app.delete('/api/v1/agents/:role/memories/:memoryId', proxyAgentsWrite);
    app.put('/api/v1/agent-routes/:role', proxyAgentsWrite);
    app.delete('/api/v1/agent-routes/:role', proxyAgentsWrite);
    app.post('/api/v1/agents/apply-model-recommendations', proxyAgentsWrite);
    // Import do pacote (ZIP armazenado): sem lease `agents` o Axum responde
    // 503; com a flag o corpo binário é repassado intacto.
    app.post('/api/v1/agents/:role/package/import', proxyAgentsWrite);
  }

  // Fase 5 (Lote O): CALMON_RUST_WRITES contendo `chat` delega ao Axum as 4
  // escritas de sessão migradas, SEM fallback para o Express. As rotas de
  // IA/SSE/sandbox/binário, o motor de runs duráveis e as mutações de `tasks`
  // seguem no Express.
  if (rustWriteDomains.has('chat')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    // Depois de 2xx, a memória do Express espelha o que mudou no SQLite (o
    // handler Express só muta `title` no PATCH e remove a sessão no DELETE).
    const refreshChatMemory = (req: Request, responseText: string) => {
      const sessionId = String(req.params.id || '');
      if (req.method === 'DELETE') {
        serverState.chatSessions.delete(sessionId);
        return;
      }
      if (req.method === 'PATCH') {
        try {
          const parsed = JSON.parse(responseText) as { session?: { title?: string } };
          const memory = serverState.chatSessions.get(sessionId);
          if (memory && parsed.session?.title) memory.title = parsed.session.title;
        } catch {
          // Resposta já validada pelo Axum; memória desatualizada não desfaz a escrita.
        }
      }
    };

    const proxyChatWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshChatMemory(req, text);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de chat indisponível.',
          error: 'Escritor Rust de chat indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.patch('/api/v1/chat/sessions/:id', proxyChatWrite);
    app.delete('/api/v1/chat/sessions/:id', proxyChatWrite);
    app.post('/api/v1/chat/sessions/:id/fork', proxyChatWrite);
    app.post('/api/v1/chat/sessions/:id/branch', proxyChatWrite);
    // Feedback de inferência grava `telemetry_records` sob o lease `chat`.
    app.post('/api/v1/system/inference-feedback', proxyChatWrite);
  }

  // Fase 5 (Lote P): CALMON_RUST_WRITES contendo `security` delega as 3
  // escritas de estado/auditoria do domínio ao Axum, SEM fallback para o
  // Express. As 4 adiadas (scan-cves, sentinel/scan, playbook e vault/PIN)
  // não são interceptadas.
  if (rustWriteDomains.has('security')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;
    const MAX_SECURITY_FLAGS_HEADER_BYTES = 4_096;
    const MAX_PERMISSIONS_MATRIX_HEADER_BYTES = 12_288;

    // JSON em ASCII puro (não-ASCII vira \uXXXX) para ser um header HTTP válido.
    const asciiJson = (value: unknown): string =>
      JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
        `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
      );
    const boundedAsciiJsonOrNull = (value: unknown, limit: number): string | null => {
      const full = asciiJson(value);
      return Buffer.byteLength(full, 'utf8') <= limit ? full : null;
    };

    // O Axum grava no SQLite; a memória do Express é recarregada dos três
    // namespaces de `persistSecurity` para as leituras seguintes refletirem.
    const refreshSecurityMemory = () => {
      if (!localStore) return;
      try {
        const flags = localStore.loadStateNamespace<Record<string, unknown>>('security_flags');
        if (flags) {
          for (const key of [
            'networkIsolated',
            'killSwitchActive',
            'vaultLocked',
            'piiShieldEnabled',
            'onboardingCompleted',
            'brainAutoDistill',
          ] as const) {
            if (typeof flags[key] === 'boolean') {
              (serverState as unknown as Record<string, unknown>)[key] = flags[key];
            }
          }
          if (Array.isArray(flags.quarantinedAgents)) {
            serverState.quarantinedAgents = flags.quarantinedAgents as string[];
          }
        }
        const matrix = localStore.loadStateNamespace<unknown>('permissions_matrix');
        if (Array.isArray(matrix)) {
          serverState.permissionsMatrix = matrix as typeof serverState.permissionsMatrix;
        }
        const incidents = localStore.loadStateNamespace<unknown>('sentinel_incidents');
        if (Array.isArray(incidents)) {
          serverState.sentinelIncidents = incidents as typeof serverState.sentinelIncidents;
        }
      } catch {
        // Memória desatualizada não desfaz uma escrita já confirmada.
      }
    };

    // Objeto completo de flags (mesma ordem de `persistSecurity`): o Axum grava
    // o snapshot com uma única alteração, sem perder os outros campos.
    const securityFlagsHeaders = (): Record<string, string> => {
      const raw = asciiJson({
        networkIsolated: serverState.networkIsolated,
        killSwitchActive: serverState.killSwitchActive,
        vaultLocked: serverState.vaultLocked,
        piiShieldEnabled: serverState.piiShieldEnabled,
        quarantinedAgents: serverState.quarantinedAgents,
        onboardingCompleted: serverState.onboardingCompleted,
        brainAutoDistill: serverState.brainAutoDistill,
      });
      return Buffer.byteLength(raw, 'utf8') <= MAX_SECURITY_FLAGS_HEADER_BYTES
        ? { 'X-Calmon-Security-Flags': raw }
        : {};
    };

    const permissionsMatrixWriteHeaders = (): Record<string, string> => {
      const raw = boundedAsciiJsonOrNull(
        serverState.permissionsMatrix,
        MAX_PERMISSIONS_MATRIX_HEADER_BYTES
      );
      return raw ? { 'X-Calmon-Permissions-Matrix': raw } : {};
    };

    const proxySecurityWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(req.path === '/api/v1/security/network-isolation' ||
            req.path === '/api/v1/security/apply-policy' ||
            req.path === '/api/v1/security/sentinel/vault' ||
            req.path === '/api/v1/system/kill-switch' ||
            req.path === '/api/v1/system/onboarding/complete'
              ? securityFlagsHeaders()
              : {}),
            ...(/^\/api\/v1\/security\/permissions-matrix\//.test(req.path)
              ? permissionsMatrixWriteHeaders()
              : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshSecurityMemory();
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de security indisponível.',
          error: 'Escritor Rust de security indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.post('/api/v1/security/network-isolation', proxySecurityWrite);
    app.post('/api/v1/security/apply-policy', proxySecurityWrite);
    app.put('/api/v1/security/permissions-matrix/:agentRole', proxySecurityWrite);
    // Cofre da Sentinela (PIN/lockout) e as flags de segurança das rotas do
    // system: todas gravam `security_flags`/matriz sob o lease `security`.
    app.post('/api/v1/security/sentinel/vault', proxySecurityWrite);
    app.post('/api/v1/system/kill-switch', proxySecurityWrite);
    app.post('/api/v1/system/onboarding/complete', proxySecurityWrite);
  }

  // Fase 5 (Lote R): CALMON_RUST_WRITES contendo `voice` delega as 2 escritas do
  // domínio ao Axum, SEM fallback para o Express. As 13 rotas adiadas (IA/TTS/
  // STT, áudio, WS, estado efêmero do Node e ZIP) não são interceptadas.
  if (rustWriteDomains.has('voice')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;
    const MAX_PUSH_BRIDGE_CONFIG_HEADER_BYTES = 4_096;
    const MAX_RECENT_PUSH_NOTIFICATIONS_HEADER_BYTES = 8_192;
    const MAX_PAIRED_DEVICES_HEADER_BYTES = 8_192;
    // Mesmo teto do estado de voz lido pelo Axum no proxy de leitura.
    const MAX_VOICE_WRITE_STATE_HEADER_BYTES = 12_288;

    // JSON em ASCII puro (não-ASCII vira \uXXXX) para ser um header HTTP válido.
    const voiceAsciiJson = (value: unknown): string =>
      JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
        `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
      );
    const voiceBoundedJsonOrNull = (value: unknown, limit: number): string | null => {
      const full = voiceAsciiJson(value);
      return Buffer.byteLength(full, 'utf8') <= limit ? full : null;
    };

    const voiceWriteStateHeaders = (req: Request): Record<string, string> => {
      if (req.path === '/api/v1/push/config') {
        const config = voiceBoundedJsonOrNull(
          serverState.pushBridgeConfig,
          MAX_PUSH_BRIDGE_CONFIG_HEADER_BYTES
        );
        const recent = voiceBoundedJsonOrNull(
          serverState.recentPushNotifications,
          MAX_RECENT_PUSH_NOTIFICATIONS_HEADER_BYTES
        );
        const headers: Record<string, string> = {};
        if (config) headers['X-Calmon-Push-Bridge-Config'] = config;
        if (recent) headers['X-Calmon-Recent-Push-Notifications'] = recent;
        return headers;
      }
      if (req.path === '/api/v1/push/test') {
        const payload = voiceBoundedJsonOrNull(
          getPushConfigPayload(),
          MAX_VOICE_WRITE_STATE_HEADER_BYTES
        );
        return payload ? { 'X-Calmon-Push-Config': payload } : {};
      }
      if (req.path === '/api/v1/companion/pair' || req.path === '/api/v1/companion/heartbeat') {
        const headers: Record<string, string> = {};
        const companion = voiceBoundedJsonOrNull(
          getCompanionStatePayload(req),
          MAX_VOICE_WRITE_STATE_HEADER_BYTES
        );
        if (companion) headers['X-Calmon-Companion-State'] = companion;
        if (req.path === '/api/v1/companion/heartbeat') {
          const devices = voiceBoundedJsonOrNull(
            { devices: serverState.pairedDevicesList, pairing: serverState.activePairingSession },
            MAX_PAIRED_DEVICES_HEADER_BYTES
          );
          if (devices) headers['X-Calmon-Devices-State'] = devices;
          headers['X-Calmon-Vault-Locked'] = serverState.vaultLocked ? '1' : '0';
          headers['X-Calmon-Pending-Commands'] = String(
            serverState.remoteCommands.filter((command) => command.status === 'pending_approval')
              .length
          );
        }
        return headers;
      }
      if (req.path.startsWith('/api/v1/devices/')) {
        const devices = voiceBoundedJsonOrNull(
          serverState.pairedDevicesList,
          MAX_PAIRED_DEVICES_HEADER_BYTES
        );
        const pairing = voiceBoundedJsonOrNull(
          { devices: serverState.pairedDevicesList, pairing: serverState.activePairingSession },
          MAX_VOICE_WRITE_STATE_HEADER_BYTES
        );
        const headers: Record<string, string> = {};
        if (devices) headers['X-Calmon-Paired-Devices'] = devices;
        if (pairing) headers['X-Calmon-Devices-State'] = pairing;
        return headers;
      }
      return {};
    };

    // O Axum grava no SQLite; a memória do Express é recarregada depois do 2xx.
    const refreshVoiceMemory = (req: Request, text: string) => {
      const parse = (): Record<string, unknown> | null => {
        try {
          const parsed = JSON.parse(text);
          return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
          return null;
        }
      };
      if (req.path === '/api/v1/push/test') {
        const parsed = parse();
        const notification = parsed?.notification;
        if (notification && typeof notification === 'object') {
          serverState.recentPushNotifications.unshift(
            notification as (typeof serverState.recentPushNotifications)[number]
          );
        }
        return;
      }
      if (req.path === '/api/v1/companion/pair') {
        const parsed = parse();
        if (typeof parsed?.pairing_code === 'string') {
          serverState.currentPairingCode = parsed.pairing_code;
        }
        if (typeof parsed?.expires_at === 'string') {
          serverState.pairingExpiresAt = parsed.expires_at;
        }
        return;
      }
      if (req.path === '/api/v1/devices/pair/init') {
        const parsed = parse();
        if (parsed && typeof parsed.pairing_code === 'string') {
          serverState.activePairingSession =
            parsed as unknown as typeof serverState.activePairingSession;
        }
        return;
      }
      if (req.path === '/api/v1/devices/pair/confirm') {
        const parsed = parse();
        if (Array.isArray(parsed?.devices)) {
          serverState.pairedDevicesList =
            parsed.devices as typeof serverState.pairedDevicesList;
        }
        if (parsed?.pairing && typeof parsed.pairing === 'object') {
          serverState.activePairingSession =
            parsed.pairing as unknown as typeof serverState.activePairingSession;
        }
        return;
      }
      if (req.path === '/api/v1/push/config') {
        if (!localStore) return;
        try {
          const saved = localStore.loadStateNamespace<typeof serverState.pushBridgeConfig>(
            'push_bridge_config'
          );
          if (saved && typeof saved === 'object') {
            serverState.pushBridgeConfig = saved;
          }
        } catch {
          // Memória desatualizada não desfaz uma escrita já confirmada.
        }
        return;
      }
      if (req.path.startsWith('/api/v1/devices/')) {
        try {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed.devices)) {
            serverState.pairedDevicesList = parsed.devices;
          }
        } catch {
          // Resposta não-JSON não altera a memória.
        }
      }
    };

    const proxyVoiceWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...voiceWriteStateHeaders(req),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) refreshVoiceMemory(req, text);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de voice indisponível.',
          error: 'Escritor Rust de voice indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.put('/api/v1/push/config', proxyVoiceWrite);
    app.post('/api/v1/push/test', proxyVoiceWrite);
    app.post('/api/v1/companion/pair', proxyVoiceWrite);
    app.post('/api/v1/companion/heartbeat', proxyVoiceWrite);
    app.post('/api/v1/devices/pair/init', proxyVoiceWrite);
    app.post('/api/v1/devices/pair/confirm', proxyVoiceWrite);
    app.delete('/api/v1/devices/:id', proxyVoiceWrite);
  }

  // Fase 5 (Lote S): CALMON_RUST_WRITES contendo `assistant` delega as 10
  // escritas do domínio ao Axum, SEM fallback para o Express. Todo o estado
  // dessas rotas vive no SQLite (o Express relê o banco a cada requisição),
  // então não há memória a recarregar após o 2xx. As 19 adiadas (IA/SSE, xlsx,
  // rede, SO, cofre/PIN, estado do Node, companion e executor de automações)
  // não são interceptadas.
  if (rustWriteDomains.has('assistant')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const proxyAssistantWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de assistant indisponível.',
          error: 'Escritor Rust de assistant indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    app.delete('/api/v1/assistant/sessions/:sessionId', proxyAssistantWrite);
    app.put('/api/v1/assistant/governance', proxyAssistantWrite);
    app.delete('/api/v1/assistant/brain/memories', proxyAssistantWrite);
    app.post('/api/v1/assistant/brain/restore', proxyAssistantWrite);
    app.post('/api/v1/assistant/offline/queue', proxyAssistantWrite);
    app.post('/api/v1/assistant/offline/sync', proxyAssistantWrite);
    app.post('/api/v1/assistant/notifications/ack', proxyAssistantWrite);
    app.post('/api/v1/assistant/notifications/ack-all', proxyAssistantWrite);
    app.post('/api/v1/assistant/automations/outbox/:id/ack', proxyAssistantWrite);
    app.post('/api/v1/assistant/automations/decide', proxyAssistantWrite);
    // Execução manual de automação: só existe no Axum com o escritor
    // `assistant`; o estado dessas rotas vive no SQLite.
    app.post('/api/v1/assistant/automations/:id/run', proxyAssistantWrite);
  }

  // Fase 5 (Lote T): CALMON_RUST_WRITES contendo `brain` delega as 6 escritas
  // de configuração do Cérebro (identidade, perfis e registro MCP) ao Axum,
  // SEM fallback para o Express. As rotas que dependem do worker Python,
  // runtime MCP, agendador/canais em memória, ZIP/binário, sandbox ou cofre
  // seguem no Express e não são interceptadas.
  if (rustWriteDomains.has('brain')) {
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS = Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const proxyBrainWrite = async (req: Request, res: Response): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            // Webhook público de canais: o segredo do canal é a credencial.
            ...(req.headers['x-calmon-channel-secret']
              ? { 'x-calmon-channel-secret': String(req.headers['x-calmon-channel-secret']) }
              : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: 'Escritor Rust de brain indisponível.',
          error: 'Escritor Rust de brain indisponível.',
          code: 'writer_unavailable',
        });
      }
    };

    // As 6 escritas SQLite do domínio (as MCP exigem papel admin no Axum).
    app.patch('/api/v1/brain/identity', proxyBrainWrite);
    app.post('/api/v1/brain/profiles', proxyBrainWrite);
    app.delete('/api/v1/brain/profiles/:id', proxyBrainWrite);
    app.post('/api/v1/brain/mcp/servers', proxyBrainWrite);
    app.patch('/api/v1/brain/mcp/servers/:id/approval', proxyBrainWrite);
    app.delete('/api/v1/brain/mcp/servers/:id', proxyBrainWrite);
    // Demais escritas do lease `brain`: scheduler, canais, backup e o runtime
    // MCP (discover/invoke exigem admin no Axum).
    app.post('/api/v1/brain/scheduler/jobs', proxyBrainWrite);
    app.delete('/api/v1/brain/scheduler/jobs/:id', proxyBrainWrite);
    // Ciclo do agendador e execução manual gravam runs/datas sob o lease.
    app.post('/api/v1/brain/scheduler/tick', proxyBrainWrite);
    app.post('/api/v1/brain/scheduler/jobs/:id/run', proxyBrainWrite);
    // Daemon 24/7: com o escritor `brain` o Axum é o dono (o brainRouter do
    // Express não sobe o daemon dele), então status/toggle vêm do Axum.
    app.get('/api/v1/brain/scheduler/status', proxyBrainWrite);
    app.post('/api/v1/brain/scheduler/toggle', proxyBrainWrite);
    app.post('/api/v1/brain/channels/bindings', proxyBrainWrite);
    app.delete('/api/v1/brain/channels/bindings/:id', proxyBrainWrite);
    // Webhook público de entrada dos canais (autentica pelo segredo do canal).
    app.post('/api/v1/brain/channels/webhook/:provider', proxyBrainWrite);
    app.post('/api/v1/brain/backup', proxyBrainWrite);
    app.post('/api/v1/brain/mcp/servers/:id/discover', proxyBrainWrite);
    app.post('/api/v1/brain/mcp/servers/:id/invoke', proxyBrainWrite);
    // Rotas do system cujo escritor é o lease `brain`.
    app.post('/api/v1/system/backup', proxyBrainWrite);
    app.post('/api/v1/system/webhooks', proxyBrainWrite);
    app.post('/api/v1/hardware/performance-mode', proxyBrainWrite);
  }

  // Domínios brand-kits e presentations: quando CALMON_RUST_WRITES os liga, as
  // escritas são do Axum. O proxy fica ANTES do router Express e NÃO tem
  // fallback: duas vias escrevendo o mesmo namespace violariam o ADR-008.
  const registerAxumWriteProxy = (
    domain: string,
    routes: Array<{ method: 'post' | 'put' | 'patch' | 'delete'; path: string }>
  ) => {
    if (!rustWriteDomains.has(domain)) return;
    const axumWriterBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
    const AXUM_WRITER_TIMEOUT_MS =
      Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

    const proxyWrite = async (req: Request, res: Response) => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumWriterBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_WRITER_TIMEOUT_MS),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível; a escrita NÃO cai no Express:`,
          err instanceof Error ? err.message : err
        );
        res.status(503).json({
          detail: `Escritor Rust de ${domain} indisponível.`,
          error: `Escritor Rust de ${domain} indisponível.`,
          code: 'writer_unavailable',
        });
      }
    };

    for (const route of routes) {
      if (route.method === 'post') app.post(route.path, proxyWrite);
      else if (route.method === 'put') app.put(route.path, proxyWrite);
      else if (route.method === 'patch') app.patch(route.path, proxyWrite);
      else app.delete(route.path, proxyWrite);
    }
  };

  registerAxumWriteProxy('brand-kits', [
    { method: 'post', path: '/api/v1/brand-kits' },
    { method: 'put', path: '/api/v1/brand-kits/:id' },
    { method: 'delete', path: '/api/v1/brand-kits/:id' },
  ]);
  registerAxumWriteProxy('presentations', [
    { method: 'post', path: '/api/v1/presentations' },
    { method: 'put', path: '/api/v1/presentations/:id' },
    { method: 'delete', path: '/api/v1/presentations/:id' },
    { method: 'post', path: '/api/v1/presentations/:id/slides' },
    { method: 'patch', path: '/api/v1/presentations/:id/slides/:slideId' },
    { method: 'delete', path: '/api/v1/presentations/:id/slides/:slideId' },
    { method: 'post', path: '/api/v1/presentations/:id/ai-edit' },
  ]);

  // ==================== ESCRITAS DE AUTH E MODELS (P0) ====================
  // Com CALMON_RUST_WRITES=auth|models o Axum é o escritor desses domínios e
  // este proxy atende ANTES do router Express. Diferente das escritas de
  // skills/brain/etc., aqui o fallback é preservado: em 5xx, erro de rede ou
  // timeout o corpo bruto volta ao pipeline do Express (`req._body`) e o
  // handler original atende com o mesmo contrato do cliente.
  //
  // Rotas proxiadas:
  // - auth: POST /auth/password-login, /auth/login, /auth/bootstrap/exchange
  //   (só com token compartilhado), /auth/local, /auth/logout,
  //   /auth/change-password e /auth/users; PUT /auth/users/:username/password;
  //   PATCH /auth/users/:username/status; POST /user/profile e
  //   /learning/progress.
  // - models (escritas do lease): POST /models/hybrid-config;
  //   PUT|DELETE /settings/provider-keys/:provider;
  //   POST /settings/provider-keys/:provider/default; POST /models/vault;
  //   DELETE /models/vault/:keyId; POST /models/vault/:keyId/default.
  //
  // Ficam fora (o Express continua atendendo):
  // - /auth/register-personal: depende do `userProfiles` em memória do Node.
  // - /auth/local-security/{challenge,setup,unlock}: o desafio é memória do
  //   processo (challenge e unlock têm de viver no MESMO processo) e o setup
  //   grava `local_security`, que só o Express recarrega hoje.
  // - /auth/bootstrap/exchange sem `calmon_BOOTSTRAP_TOKEN` nos dois
  //   processos: cada processo gera o próprio token no boot e o Axum não
  //   conhece o token logado pelo Node.
  // - /models/hardware (PUT): grava o snapshot `hardware_profile`, que o Node
  //   NUNCA hidrata (hardwareProfiles/activeHardwareProfileId são memória);
  //   proxiar dessincronizaria o estado do Node.
  // - /models/hybrid-config/test e /settings/provider-keys/.../{test,health}:
  //   probes HTTP reais continuam no Express (o Axum responde 503 adiado).
  // - /auth/firebase-session e /mobile/pair já são proxiados no bloco de
  //   leituras (501 estático e token efêmero, sem cookie).
  //
  // Memória do Node recarregada após 2xx:
  // - auth: `users` (auth_users), `sessions` (auth_sessions), `userProfiles` e
  //   `learningProgress` (namespaces homônimos).
  // - models: `serverState.hybridConfig` a partir do JSON devolvido. O cofre
  //   não tem cache em memória: as chaves vivem no SQLite e o cookie selado
  //   devolvido pelo Axum é repassado ao cliente (Set-Cookie múltiplo).
  //
  // Set-Cookie: todos os cookies do upstream são repassados na ordem (sessão +
  // CSRF no auth; cofre selado no models). Em 5xx/timeout nada é repassado.
  const axumAuthModelsBaseUrl = `http://127.0.0.1:${process.env.CALMON_AXUM_PORT || '4310'}`;
  const AXUM_AUTH_MODELS_TIMEOUT_MS =
    Number(process.env.CALMON_AXUM_WRITER_TIMEOUT_MS) || 15_000;

  // O token de bootstrap gerado no boot é por processo. A grafia canônica do
  // projeto é `calmon_BOOTSTRAP_TOKEN` (lida pelo Node e pelo Axum); com ela
  // definida a lista é compartilhada e a troca pode ser proxiada.
  const sharedBootstrapToken = String(process.env.calmon_BOOTSTRAP_TOKEN || '').trim();

  // Recarrega do SQLite apenas o que os handlers de auth do Axum escrevem.
  const refreshAuthMemoryFromSqlite = (): void => {
    if (!localStore) return;
    const store = localStore;
    try {
      for (const row of store.listAuthUsers()) {
        const credentials = store.getAuthUserCredentials(row.username);
        const existing = users.get(row.username);
        users.set(row.username, {
          ...row,
          salt: credentials?.salt || row.salt || existing?.salt || '',
          password_hash:
            credentials?.password_hash || row.password_hash || existing?.password_hash || '',
        });
      }
    } catch {
      // Memória desatualizada não desfaz uma escrita já confirmada.
    }
    try {
      // Remove sessões apagadas pelo Axum (logout/troca de senha) antes de
      // adicionar as ativas: só o banco é a fonte durável.
      for (const sessionId of Array.from(sessions.keys())) {
        if (!store.getAuthSession(sessionId)) sessions.delete(sessionId);
      }
      for (const session of store.listActiveAuthSessions()) {
        sessions.set(session.session_id, session);
      }
    } catch {
      // Memória desatualizada não desfaz uma escrita já confirmada.
    }
    try {
      const profiles =
        store.loadStateNamespace<Array<[string, Record<string, string>]>>('user_profiles');
      if (Array.isArray(profiles)) {
        userProfiles.clear();
        for (const [username, profile] of profiles) {
          if (username && profile) userProfiles.set(username, profile);
        }
      }
    } catch {
      // Memória desatualizada não desfaz uma escrita já confirmada.
    }
    try {
      const progress =
        store.loadStateNamespace<
          Array<[string, { completed_modules: string[]; updated_at: string }]>
        >('learning_progress');
      if (Array.isArray(progress)) {
        learningProgress.clear();
        for (const [username, entry] of progress) {
          if (username && entry) learningProgress.set(username, entry);
        }
      }
    } catch {
      // Memória desatualizada não desfaz uma escrita já confirmada.
    }
  };

  // ASCII puro para header HTTP (mesmo formato dos outros blocos de proxy).
  const authModelsAsciiJson = (value: unknown): string =>
    JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
      `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
    );

  // `X-Calmon-Hybrid-Config` é o estado que o POST de hybrid-config lê; acima
  // do teto do Axum (2 KB) o header é OMITIDO (nunca truncado), o Axum responde
  // 503 e o Express atende.
  const hybridConfigWriteStateHeaders = (): Record<string, string> => {
    const json = authModelsAsciiJson(serverState.hybridConfig);
    if (Buffer.byteLength(json, 'utf8') > 2_048) return {};
    return { 'X-Calmon-Hybrid-Config': json };
  };

  // O POST devolve a config mutada; copia apenas os campos conhecidos do tipo
  // para não injetar chaves arbitrárias no serverState.
  const applyHybridConfigPayload = (text: string): void => {
    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      parsed = value as Record<string, unknown>;
    } catch {
      return;
    }
    serverState.hybridConfig = {
      ...serverState.hybridConfig,
      ...(typeof parsed.provider_name === 'string'
        ? { provider_name: parsed.provider_name }
        : {}),
      ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
      ...(typeof parsed.base_url === 'string' ? { base_url: parsed.base_url } : {}),
      ...(typeof parsed.default_model === 'string'
        ? { default_model: parsed.default_model }
        : {}),
      ...(typeof parsed.max_budget_usd === 'number'
        ? { max_budget_usd: parsed.max_budget_usd }
        : {}),
      ...(typeof parsed.current_spend_usd === 'number'
        ? { current_spend_usd: parsed.current_spend_usd }
        : {}),
      ...(typeof parsed.has_api_key === 'boolean'
        ? { has_api_key: parsed.has_api_key }
        : {}),
    };
  };

  // Cliente original: o Axum escuta em loopback e trata a conexão como proxy,
  // então XFF/XFP precisam ser os que o Express usaria (rate limit, gate de
  // loopback e cookies Secure iguais aos do handler original).
  const authModelsForwardedClientHeaders = (req: Request): Record<string, string> => {
    const headers: Record<string, string> = { 'x-forwarded-for': getClientIp(req) };
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').trim();
    if (forwardedProto) headers['x-forwarded-proto'] = forwardedProto;
    else if (req.secure) headers['x-forwarded-proto'] = 'https';
    return headers;
  };

  const proxyAuthModelsWrite =
    (options: {
      stateHeaders?: (req: Request) => Record<string, string>;
      afterSuccess?: (req: Request, bodyText: string) => void;
    } = {}) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const body = await readRawBody(req);
      try {
        const upstream = await fetch(`${axumAuthModelsBaseUrl}${req.path}`, {
          method: req.method,
          headers: {
            ...sessionForwardHeaders(req),
            ...authModelsForwardedClientHeaders(req),
            ...(req.headers['x-csrf-token']
              ? { 'x-csrf-token': String(req.headers['x-csrf-token']) }
              : {}),
            ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            ...(req.headers.referer ? { referer: String(req.headers.referer) } : {}),
            ...(req.headers.host ? { 'x-forwarded-host': String(req.headers.host) } : {}),
            ...(options.stateHeaders?.(req) || {}),
            ...(body
              ? { 'content-type': String(req.headers['content-type'] || 'application/json') }
              : {}),
          },
          body: body as unknown as BodyInit,
          signal: AbortSignal.timeout(AXUM_AUTH_MODELS_TIMEOUT_MS),
        });
        if (upstream.status >= 500) throw new Error(`axum_http_${upstream.status}`);
        const text = await upstream.text();
        res.status(upstream.status);
        // Múltiplos Set-Cookie (sessão+CSRF ou cofre selado) na ordem do Axum.
        const setCookies = upstream.headers.getSetCookie();
        if (setCookies.length > 0) res.setHeader('Set-Cookie', setCookies);
        const contentType = upstream.headers.get('content-type');
        if (contentType) res.setHeader('Content-Type', contentType);
        if (upstream.ok) {
          try {
            options.afterSuccess?.(req, text);
          } catch {
            // Sincronização best-effort: a escrita já foi confirmada.
          }
        }
        res.send(text);
      } catch (err) {
        console.warn(
          `[axum-writer] ${req.method} ${req.path} indisponível no Axum; usando Express:`,
          err instanceof Error ? err.message : err
        );
        // O corpo já foi consumido: devolve ao pipeline do Express, cujo
        // parser respeita req._body.
        if (body) {
          try {
            req.body = JSON.parse(body.toString('utf8'));
          } catch {
            res.status(400).json({
              error: 'Bad Request',
              detail: 'JSON inválido no corpo da requisição.',
              code: 'invalid_json',
              status: 400,
            });
            return;
          }
          (req as Request & { _body?: boolean })._body = true;
        }
        next();
      }
    };

  if (rustWriteDomains.has('auth')) {
    const proxyAuthWrite = proxyAuthModelsWrite({
      afterSuccess: () => refreshAuthMemoryFromSqlite(),
    });
    app.post('/api/v1/auth/password-login', proxyAuthWrite);
    app.post('/api/v1/auth/login', proxyAuthWrite);
    // Sem token compartilhado o Axum não conhece o token gerado no boot do Node.
    if (sharedBootstrapToken) app.post('/api/v1/auth/bootstrap/exchange', proxyAuthWrite);
    app.post('/api/v1/auth/local', proxyAuthWrite);
    app.post('/api/v1/auth/logout', proxyAuthWrite);
    app.post('/api/v1/auth/change-password', proxyAuthWrite);
    // Cadastro pessoal e o cofre local: o Axum é dono do snapshot
    // `local_security` e do perfil gravado; challenge e unlock precisam viver
    // no MESMO processo (o desafio é memória), então vão juntos para o Axum.
    app.post('/api/v1/auth/register-personal', proxyAuthWrite);
    app.get('/api/v1/auth/local-security/challenge', proxyAuthWrite);
    app.post('/api/v1/auth/local-security/setup', proxyAuthWrite);
    app.post('/api/v1/auth/local-security/unlock', proxyAuthWrite);
    app.post('/api/v1/auth/users', proxyAuthWrite);
    app.put('/api/v1/auth/users/:username/password', proxyAuthWrite);
    app.patch('/api/v1/auth/users/:username/status', proxyAuthWrite);
    app.post('/api/v1/user/profile', proxyAuthWrite);
    app.post('/api/v1/learning/progress', proxyAuthWrite);
  }

  if (rustWriteDomains.has('models')) {
    const proxyModelsWrite = proxyAuthModelsWrite({
      stateHeaders: (req) =>
        req.path === '/api/v1/models/hybrid-config' ? hybridConfigWriteStateHeaders() : {},
      afterSuccess: (req, text) => {
        // Só o POST de hybrid-config muda estado em memória do Node; as
        // escritas do cofre não têm cache (SQLite + cookie do cliente).
        if (req.method === 'POST' && req.path === '/api/v1/models/hybrid-config') {
          applyHybridConfigPayload(text);
        }
      },
    });
    app.post('/api/v1/models/hybrid-config', proxyModelsWrite);
    app.put('/api/v1/settings/provider-keys/:provider', proxyModelsWrite);
    app.delete('/api/v1/settings/provider-keys/:provider', proxyModelsWrite);
    app.post('/api/v1/settings/provider-keys/:provider/default', proxyModelsWrite);
    app.post('/api/v1/models/vault', proxyModelsWrite);
    app.delete('/api/v1/models/vault/:keyId', proxyModelsWrite);
    app.post('/api/v1/models/vault/:keyId/default', proxyModelsWrite);
  }

  app.use(
    '/api/v1',
    buildApiRouter({
      onStoreReady: (store) => {
        localStore = store;
        checkpointTimer = setInterval(() => store.checkpointPassive(), 5 * 60_000);
        checkpointTimer.unref?.();
        // Job diário de retenção (90d padrão ou SQLITE_RETENTION_DAYS) + optimize/truncate
        retentionTimer = setInterval(() => {
          try {
            store.runRetentionCleanup();
          } catch {
            // best-effort
          }
        }, 24 * 60 * 60_000);
        retentionTimer.unref?.();
      },
    })
  );

  if (process.env.CALMON_BACKEND_ONLY === '1') {
    // O frontend-server é executado à parte e encaminha /api e /ws para cá.
  } else if (process.env.NODE_ENV === 'production') {
    const distDir = process.env.STATIC_DIST_DIR
      ? path.resolve(process.env.STATIC_DIST_DIR)
      : path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (/\.[0-9a-f]{8,}\./.test(base) || /-[0-9a-zA-Z_-]{8,}\./.test(base)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );
    app.use((_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: path.resolve(process.cwd(), 'frontend-server'),
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Global Error Handler Middleware (Standardized JSON Error Envelope)
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    handleGlobalServerError(err, req, res, next);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const activeSockets = new Set<import('node:net').Socket>();
  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
  });

  wss.on('connection', (ws, request) => {
    realtimeClients.add(ws);
    try {
      ws.send(JSON.stringify({ type: 'connected', payload: { status: 'ready' } }));
    } catch {
      // ignore
    }
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string; payload?: any };
        // Modo Live em tempo real: sessão, texto, barge-in, mute e modo.
        if (typeof msg?.type === 'string' && msg.type.startsWith('live.')) {
          const sess = (ws as WebSocket & { calmonSession?: SessionRecord }).calmonSession;
          void handleLiveMessage(ws, msg, {
            userId: String((sess as unknown as { userId?: string })?.userId || sess?.username || 'anonymous'),
            ownerUserId: String(sess?.username || (sess as unknown as { userId?: string })?.userId || 'anonymous'),
            cookie: request.headers.cookie,
            store: localStore || undefined,
            fetchAssistant: async ({ prompt, sessionId, cookie, signal }) => {
              const addr = server.address();
              const port =
                typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3000;
              const resp = await fetch(`http://127.0.0.1:${port}/api/v1/assistant/command`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(cookie ? { cookie } : {}),
                  // Token explícito evita o guard de CSRF em chamadas internas.
                  ...(sess?.session_id ? { 'x-calmon-session': sess.session_id } : {}),
                },
                body: JSON.stringify({ prompt, sessionId }),
                signal,
              });
              if (!resp.ok) throw new Error(`assistant_http_${resp.status}`);
              return (await resp.json()) as Record<string, unknown>;
            },
          });
          return;
        }
        if (msg?.type === 'remote_input' && msg.payload) {
          const sess = (ws as WebSocket & { calmonSession?: SessionRecord }).calmonSession;
          if (!sess) return;
          // Controle remoto do host (mouse/teclado) é restrito a administradores,
          // igual à rota HTTP /remote/*. Sem isto, qualquer conta autenticada
          // (developer/auditor) poderia controlar a máquina.
          if (sess.role !== 'admin') {
            ws.send(JSON.stringify({ type: 'remote_error', error: 'Permissão administrativa necessária.' }));
            return;
          }
          void executeRemoteInput(msg.payload);
          return;
        }
        if (msg?.type === 'terminal_exec' && msg.payload) {
          const sess = (ws as WebSocket & { calmonSession?: SessionRecord }).calmonSession;
          if (!sess || sess.role !== 'admin') {
            ws.send(JSON.stringify({ type: 'terminal_error', error: 'Permissão administrativa necessária.' }));
            return;
          }
          const cmd = String(msg.payload.command || '').trim();
          const args = Array.isArray(msg.payload.args) ? msg.payload.args.map((a: unknown) => String(a)) : [];
          const check = validateSandboxCommand(cmd, args);
          if (check.ok === false) {
            ws.send(JSON.stringify({ type: 'terminal_error', error: check.reason || `Comando não permitido: ${cmd}` }));
            return;
          }
          const proc = spawn(check.binary, check.args, { cwd: process.cwd(), shell: false, windowsHide: true });
          proc.stdout.on('data', (d) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'terminal_stdout', chunk: redactSecrets(d.toString('utf8')) }));
            }
          });
          proc.stderr.on('data', (d) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'terminal_stderr', chunk: redactSecrets(d.toString('utf8')) }));
            }
          });
          proc.on('close', (code) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'terminal_exit', code }));
            }
          });
        }
      } catch {
        // ignore non-json frames
      }
    });
    ws.on('close', () => {
      realtimeClients.delete(ws);
    });
  });

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {
      socket.destroy();
    });

    try {
      const urlPath = (request.url || '').split('?')[0];
      if (urlPath === '/ws') {
        const upgradeCheck = verifyWebSocketUpgrade(request, {
          isProduction: process.env.NODE_ENV === 'production',
          sessionMap: sessions,
          userMap: users as unknown as Map<string, Record<string, unknown> & { username: string; role: string; is_active: boolean }>,
        });

        if (!upgradeCheck.authorized) {
          if (socket.writable) {
            socket.write(
              'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{"error":"Unauthorized WebSocket connection"}\r\n'
            );
          }
          socket.destroy();
          return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
          if (upgradeCheck.session) {
            (ws as WebSocket & { calmonSession?: SessionRecord }).calmonSession = upgradeCheck.session;
          }
          wss.emit('connection', ws, request);
        });
      } else {
        if (socket.writable) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        }
        socket.destroy();
      }
    } catch (err) {
      console.error('[calmon WebSocket Upgrade Error]:', err);
      try {
        if (socket.writable) {
          socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
        }
      } catch {
        // ignore write failure
      }
      socket.destroy();
    }
  });

  const parseCliOption = (flag: string): string | undefined => {
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === flag && argv[i + 1] && !argv[i + 1].startsWith('--')) {
        return argv[i + 1];
      }
      if (arg.startsWith(`${flag}=`)) {
        return arg.slice(flag.length + 1);
      }
    }
    return undefined;
  };

  const cliPortRaw = parseCliOption('--port');
  const cliPort = cliPortRaw !== undefined ? Number(cliPortRaw) : NaN;
  const publicPort = Number.isInteger(cliPort) && cliPort >= 0 && cliPort <= 65535 ? cliPort : PORT;

  // No frontdoor a porta pública pertence ao Axum; o Express fica só no
  // loopback interno, sem ser descoberto pelo frontend.
  const listenPort = frontdoorActive ? frontdoorInternalPort! : publicPort;

  const cliHost = parseCliOption('--host');
  const listenHost = frontdoorActive
    ? '127.0.0.1'
    : cliHost || process.env.HOST || (process.env.calmon_ALLOW_LAN === '1' ? '0.0.0.0' : '127.0.0.1');
  const actualPort = await new Promise<number>((resolve) => {
    server.listen(listenPort, listenHost, () => {
      const addr = server.address();
      const resolvedPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      console.log(
        frontdoorActive
          ? `Calmon Studio server listening on http://${listenHost}:${resolvedPort} (interno; porta pública ${publicPort} é do Axum frontdoor)`
          : `Calmon Studio server listening on http://${listenHost}:${resolvedPort}`
      );
      resolve(resolvedPort);
    });
  });

  const discoveryBeacon =
    process.env.NODE_ENV === 'test'
      ? null
      : startRemoteDiscoveryBeacon(frontdoorActive ? publicPort : actualPort);

  // Proatividade de verdade: um tick periódico avalia aprovações antigas e
  // incidentes abertos, sempre respeitando quiet hours/snooze/intervalo.
  const stopProactivityScheduler =
    process.env.NODE_ENV === 'test'
      ? () => undefined
      : startProactivityScheduler({
          intervalMs: Number(process.env.PROACTIVITY_TICK_MS) || 60_000,
        });

  // Scheduler de notificações do assistente pessoal
  const stopAssistantNotificationScheduler =
    process.env.NODE_ENV === 'test'
      ? () => undefined
      : startAssistantNotificationScheduler({
          db: localStore!.getDatabaseHandle(),
          intervalMs: Number(process.env.ASSISTANT_NOTIFICATION_INTERVAL_MS) || 60_000,
          checkMarketAlerts: true,
        });

  // Node + Python no mesmo comando: sobe o sidecar (ou reutiliza um já ativo).
  // Desative com CALMON_ENABLE_PYTHON_WORKER=0.
  const sidecarSupervisor =
    process.env.NODE_ENV === 'test'
      ? null
      : startPythonSidecarSupervisor({
        appRoot: process.env.CALMON_APP_ROOT || process.cwd(),
      });

  return {
    server,
    // Porta pública (a que o frontend descobre): no frontdoor é a do Axum.
    port: frontdoorActive ? publicPort : actualPort,
    // Porta efetiva do Express (interna no modo frontdoor).
    internalPort: actualPort,
    close: async () => {
      await new Promise<void>((resolve) => {
        if (isShuttingDown) {
          resolve();
          return;
        }
        // Fase 1: parar de aceitar novas conexões e sinalizar readiness 503.
        isShuttingDown = true;
        if (checkpointTimer) {
          clearInterval(checkpointTimer);
          checkpointTimer = null;
        }
        if (retentionTimer) {
          clearInterval(retentionTimer);
          retentionTimer = null;
        }
        stopProactivityScheduler();
        stopAssistantNotificationScheduler();
        discoveryBeacon?.close();
        wss.close();

        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(hardStopTimer);
          // Fase 3: checkpoint final e fechamento do SQLite.
          try {
            localStore?.close();
          } catch {
            // shutdown best-effort
          }
          resolve();
        };

        // Fase 2: aguardar streams ativos por até 10s antes de encerrar sockets.
        const hardStopTimer = setTimeout(() => {
          for (const socket of activeSockets) {
            try {
              socket.destroy();
            } catch {
              // ignora socket já fechado
            }
          }
          finish();
        }, 10_000);
        hardStopTimer.unref?.();

        server.close(finish);
        server.closeIdleConnections?.();
      });

      // Fase 4: encerra o sidecar Python e workers locais iniciados por este processo.
      disposePersistentPsWorker();
      await sidecarSupervisor?.stop();
    },
  };
}

// Inicia o servidor se executado diretamente
const isDirectRun = (): boolean => {
  if (process.env.NODE_ENV === 'test') return false;
  try {
    // No Windows o sidecar pode chegar com o prefixo verbatim (\\?\C:\...):
    // normalizamos antes de comparar com o caminho real do módulo.
    const entry = process.argv[1]
      ? path.resolve(process.argv[1]).replace(/^\\\\\?\\/, '')
      : '';
    const self = path.resolve(fileURLToPath(import.meta.url));
    if (!entry) return false;
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
};

if (isDirectRun()) {
  startServer()
    .then((handle) => {
      const shutdown = () => {
        setTimeout(() => process.exit(1), 12_000).unref();
        void handle.close().then(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start calmon AI Hub server:', err);
      process.exit(1);
    });
}
