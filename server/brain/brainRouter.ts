/**
 * Fase 8+ — Router Modular da API do Servidor "Cérebro" Poliglota (`/api/v1/brain/*`).
 *
 * Conecta:
 *   - `LocalSqliteBrainStore` (SQLite WAL + Perfis Isolados + Gateway MCP + Auditoria)
 *   - `SessionLaneQueue` (Escritor único + filas seriais por sessão)
 *   - `PythonWorkerBridge` (Worker Python 3.11 ao vivo para RAG híbrido FTS5+vetores e extração Hermes)
 */

import express, { type RequestHandler, type Router } from 'express';
import { requireRole } from '../security/serverHardening.ts';
import {
  buildDualModeBundleZip,
  probeBrainHealth,
  resolveDeploymentOptions,
} from './brainServer.ts';
import type { LocalSqliteBrainStore } from './sqliteBrainStore.ts';
import { SessionLaneQueue } from './sessionLaneQueue.ts';
import { createPythonWorkerBridge, type PythonWorkerBridge } from './pythonWorkerBridge.ts';
import {
  ALLOWED_MEMORY_FILENAMES,
  type McpToolDescriptor,
  type MemoryFilename,
  type MemoryScope,
} from './models.ts';
import type { calmonBrainPack } from '../../frontend-antigo/services/brain/brainArchitectureEngine.ts';
import { createHubRepositoryAdapter } from '../infra/databaseAdapter.ts';
import { createArtifactStorageAdapter } from '../infra/storageAdapter.ts';
import { createDurableQueueAdapter } from '../infra/queueAdapter.ts';
import { createPluggableSandboxRunner } from '../infra/sandboxRunner.ts';
import { createMcpRuntimeSupervisor } from '../infra/mcpSupervisor.ts';
import type { HubInfraRegistry } from '../infra/infraRegistry.ts';
import {
  ChannelGatewayService,
  isValidChannelProvider,
  PersistentSchedulerService,
  verifyChannelWebhookToken,
} from '../infra/channelsAndScheduler.ts';
import { runHybridInference } from '../providers/hybridAiEngine.ts';
import { executeSavedWorkflow, findSavedWorkflow } from '../workflows/workflowRunner.ts';
import { persistStateNamespace, serverState } from '../state/serverState.ts';

export interface BrainRouterDeps {
  store: LocalSqliteBrainStore;
  requireAuth: RequestHandler;
  isGeminiConfigured: () => boolean;
  getLiveCounts: () => {
    agents: number;
    skills: number;
    workflows: number;
    knowledge: number;
    sessions: number;
    paired_devices: number;
  };
  syncSnapshotBeforeExport: () => void;
  onPackImported?: (pack: calmonBrainPack) => void;
  onActiveBrainChanged?: (profile: { name: string; baseUrl: string }) => void;
  laneQueue?: SessionLaneQueue;
  pythonWorker?: PythonWorkerBridge;
  infra?: HubInfraRegistry;
}

export function createBrainRouter(deps: BrainRouterDeps): Router {
  const router = express.Router();
  const { store, requireAuth } = deps;
  const laneQueue = deps.laneQueue || new SessionLaneQueue();
  laneQueue.setPersistCallback((job) => store.recordLaneJob(job));
  const pythonWorker = deps.pythonWorker || createPythonWorkerBridge();

  // Adaptadores Plugáveis das Fases 3 & 4 (Zero-Setup Local → Escala Produção por Ambiente)
  const dbAdapter = deps.infra?.dbAdapter || createHubRepositoryAdapter(store);
  const storageAdapter = deps.infra?.storageAdapter || createArtifactStorageAdapter(store.dataDir);
  const durableQueue = deps.infra?.durableQueue || createDurableQueueAdapter(store);
  const sandboxRunner = deps.infra?.sandboxRunner || createPluggableSandboxRunner(store, store.dataDir);
  const mcpSupervisor = deps.infra?.mcpSupervisor || createMcpRuntimeSupervisor(store);
  const schedulerService = new PersistentSchedulerService(store, {
    jobExecutor: async (job) => {
      if (job.target_type === 'workflow') {
        const workflow = findSavedWorkflow(job.target_ref);
        if (!workflow) {
          return {
            output: `Fluxo "${job.target_ref}" não encontrado para a rotina "${job.name}".`,
            modelUsed: 'workflow_runner',
            status: 'failed',
          };
        }
        const run = await executeSavedWorkflow(workflow, {
          store,
          user: { username: job.user_id },
        });
        return {
          output: run.summary,
          modelUsed: 'workflow_runner',
          status: run.status === 'error' ? 'failed' : 'completed',
        };
      }
      if (job.target_type === 'mcp_tool') {
        const [maybeServerId, maybeTool] = job.target_ref.includes(':')
          ? job.target_ref.split(':', 2)
          : ['', job.target_ref];
        const servers = store.listMcpServers().filter((s) => s.is_approved);
        const targetServer = maybeServerId
          ? servers.find((s) => s.id === maybeServerId)
          : servers.find((s) => s.tools.some((t) => t.name === maybeTool));
        if (!targetServer) {
          return {
            output: `Nenhum servidor MCP aprovado encontrado para a ferramenta "${job.target_ref}".`,
            modelUsed: 'mcp_supervisor',
            status: 'failed',
          };
        }
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = JSON.parse(job.payload_json || '{}') as Record<string, unknown>;
        } catch {
          parsedPayload = {};
        }
        const res = await mcpSupervisor.invokeTool(targetServer, maybeTool, parsedPayload);
        return { output: res.summary, modelUsed: `mcp:${targetServer.name}`, status: 'completed' };
      }

      if (deps.isGeminiConfigured()) {
        try {
          const inference = await runHybridInference({
            prompt: job.target_ref,
            systemInstruction: `Você é o Agendador Autônomo 24/7 do Calmon Studio executando a rotina "${job.name}" (${job.cron_expr}). Responda de forma objetiva, acionável e em português.`,
            geminiConnected: true,
            routingPolicy: 'auto_hybrid',
          });
          return {
            output: inference.text || `Rotina "${job.name}" concluída.`,
            modelUsed: inference.modelUsed,
            status: 'completed',
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'provedor indisponível';
          return {
            output: `Rotina "${job.name}" executada com registro local (provedor indisponível: ${msg}).`,
            modelUsed: 'scheduler_local_fallback',
            status: 'completed',
          };
        }
      }

      return {
        output: `Rotina "${job.name}" concluída em modo local (configure GEMINI_API_KEY ou Ollama para síntese IA automática).`,
        modelUsed: 'scheduler_engine',
        status: 'completed',
      };
    },
  });
  // O daemon 24/7 pertence ao processo que atende as rotas do agendador. Com o
  // Axum dono das escritas do Cérebro (proxy ou frontdoor), ele sobe o daemon
  // dele no boot e este processo não pode executar as mesmas rotinas vencidas.
  const axumOwnsScheduler =
    process.env.CALMON_AXUM_FRONTDOOR === '1' ||
    String(process.env.CALMON_RUST_WRITES || '')
      .toLowerCase()
      .split(',')
      .map((domain) => domain.trim())
      .includes('brain');
  if (!axumOwnsScheduler) {
    schedulerService.startDaemon(30_000);
  }

  const channelGateway = new ChannelGatewayService(store, {
    agentExecutor: async ({ binding, senderName, text }) => {
      if (deps.isGeminiConfigured()) {
        const inference = await runHybridInference({
          prompt: text,
          systemInstruction: `Você é o especialista @${binding.agent_role} do Calmon Studio respondendo a ${senderName} via ${binding.provider.toUpperCase()} no workspace "${binding.workspace_slug}". Seja claro, seguro e conciso em português.`,
          geminiConnected: true,
          routingPolicy: 'auto_hybrid',
        });
        return {
          reply: inference.text,
          modelUsed: inference.modelUsed,
        };
      }
      return {
        reply: `[calmon @${binding.agent_role}] Mensagem de ${senderName} registrada no workspace "${binding.workspace_slug}". Configure um provedor de IA para respostas automáticas completas.`,
        modelUsed: 'channel_local_fallback',
      };
    },
  });

  const getUserIdFromReq = (req: express.Request): string => {
    const user = (req as express.Request & { calmonUser?: { username?: string } }).calmonUser;
    return user?.username || 'admin';
  };

  // ==================== HEALTH & INFO ====================
  router.get('/health', (_req, res) => {
    const active = store.getActiveBrainProfile();
    const dbHealth = store.getDatabaseHealth();
    const activeWs = store.getActiveWorkspace();
    res.json({
      status: dbHealth.ok ? 'online' : 'degraded',
      brain_mode: active?.mode || 'local_sqlite',
      database_engine:
        active?.databaseEngine || `SQLite ${dbHealth.journalMode.toUpperCase()} + FTS5 + Vetores`,
      journal_mode: dbHealth.journalMode,
      sqlite_integrity: dbHealth.integrity,
      db_size_bytes: dbHealth.dbSizeBytes,
      active_workspace: activeWs.slug,
      gemini_configured: deps.isGeminiConfigured(),
      uptime_seconds: store.getUptimeSeconds(),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/info', requireAuth, async (_req, res) => {
    const identity = store.getIdentity();
    const active = store.getActiveBrainProfile();
    const dbHealth = store.getDatabaseHealth();
    const backups = store.listBackups();
    const activeWs = store.getActiveWorkspace();
    const wsStats = store.getActiveWorkspaceStore().getIndexStats();
    const isDocker = active?.mode === 'docker_postgres';
    const dbDiag = await dbAdapter.getDiagnostics(false);
    const storageDiag = storageAdapter.getDiagnostics();
    const queueDiag = durableQueue.getDiagnostics();
    const sandboxDiag = sandboxRunner.getDiagnostics();

    res.json({
      brain_id: active?.id || identity.id,
      name: active?.name || identity.name,
      version: '3.9.0-polyglot',
      schema_version: identity.schema_version,
      mode: active?.mode || identity.mode,
      database_engine:
        active?.databaseEngine ||
        (isDocker ? 'PostgreSQL 16 + pgvector + Redis' : `SQLite ${dbHealth.journalMode.toUpperCase()} + FTS5 + Vetores`),
      storage_path: isDocker
        ? 'Volume Docker (calmon_pg_data + calmon_brain_storage)'
        : store.dbPath,
      db_size_bytes: dbHealth.dbSizeBytes,
      journal_mode: dbHealth.journalMode,
      backups_count: backups.length,
      active_workspace_slug: activeWs.slug,
      active_workspace_name: activeWs.name,
      hybrid_index: wsStats,
      mdns_service: identity.mdns_service,
      active_profile_id: active?.id || 'brain_local_primary',
      uptime_seconds: store.getUptimeSeconds(),
      services: {
        database: dbHealth.ok ? 'online' : 'offline',
        gemini_cloud: deps.isGeminiConfigured() ? 'configured' : 'standby',
        ollama_local: process.env.OLLAMA_HOST ? 'detected' : 'optional',
        redis_queue: queueDiag.redis_configured || isDocker ? 'online' : 'local_scheduler',
      },
      infrastructure: {
        database: dbDiag,
        queue: queueDiag,
        storage: storageDiag,
        sandbox: sandboxDiag,
        scheduled_jobs_count: store.listScheduledJobs().length,
        channel_bindings_count: store.listChannelBindings().length,
      },
      counts: deps.getLiveCounts(),
    });
  });

  router.patch('/identity', requireAuth, (req, res) => {
    try {
      const updated = store.updateIdentity({
        name: req.body?.name,
        assistant_name: req.body?.assistant_name,
      });
      res.json({ identity: updated });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível atualizar a identidade do Cérebro.' });
    }
  });

  router.get('/schema', requireAuth, (_req, res) => {
    const identity = store.getIdentity();
    const dbHealth = store.getDatabaseHealth();
    res.json({
      mode: 'local_sqlite',
      schema_version: identity.schema_version,
      storage_path: store.dbPath,
      journal_mode: dbHealth.journalMode,
      db_size_bytes: dbHealth.dbSizeBytes,
      tables: store.getTableStats(),
    });
  });

  // ==================== MULTI-BRAIN PROFILES ====================
  router.get('/profiles', requireAuth, (_req, res) => {
    res.json(store.listBrainProfiles());
  });

  router.post('/profiles', requireAuth, (req, res) => {
    try {
      const result = store.addBrainProfile({
        name: String(req.body?.name || ''),
        baseUrl: String(req.body?.baseUrl || ''),
        mode: req.body?.mode || 'docker_postgres',
        description: req.body?.description,
      });
      res.status(201).json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível cadastrar este Cérebro.' });
    }
  });

  router.post('/profiles/:id/activate', requireAuth, (req, res) => {
    try {
      const id = String(req.params.id || '');
      const result = store.setActiveBrainProfile(id);
      deps.onActiveBrainChanged?.({
        name: result.active.name,
        baseUrl: result.active.baseUrl,
      });
      res.json(result);
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Cérebro não encontrado.' });
    }
  });

  router.post('/profiles/:id/ping', requireAuth, async (req, res) => {
    try {
      const id = String(req.params.id || '');
      const listed = store.listBrainProfiles();
      const target = listed.profiles.find((p) => p.id === id);
      if (!target) {
        res.status(404).json({ error: 'Cérebro não encontrado.' });
        return;
      }
      const probed = await probeBrainHealth(target.baseUrl, target.isLocalCurrent);
      const updated = store.updateBrainProfileHealth(id, probed.status, probed.latencyMs, probed.checkedAt);
      res.json({
        profile: updated.profile,
        profiles: updated.profiles,
        detail: probed.detail,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao testar conexão com o Cérebro.' });
    }
  });

  router.delete('/profiles/:id', requireAuth, (req, res) => {
    try {
      const id = String(req.params.id || '');
      const result = store.deleteBrainProfile(id);
      res.json(result);
    } catch (err: any) {
      const status = String(err?.message || '').includes('não encontrado') ? 404 : 400;
      res.status(status).json({ error: err?.message || 'Não foi possível remover este Cérebro.' });
    }
  });

  // ==================== PERFIS ISOLADOS (HERMES / OPENCLAW) ====================
  router.get('/workspaces', requireAuth, (_req, res) => {
    const listed = store.listWorkspaces();
    const activeStats = store.getActiveWorkspaceStore().getIndexStats();
    res.json({
      ...listed,
      active_stats: activeStats,
    });
  });

  router.post('/workspaces', requireAuth, async (req, res) => {
    try {
      const active = store.getActiveWorkspace();
      const { result } = await laneQueue.enqueue({
        sessionId: 'workspace-admin',
        workspaceSlug: active.slug,
        jobType: 'workspace.create',
        task: () =>
          store.createWorkspace({
            name: String(req.body?.name || ''),
            description: req.body?.description ? String(req.body.description) : undefined,
            slug: req.body?.slug ? String(req.body.slug) : undefined,
          }),
        summarize: (r) => `Perfil isolado "${r.created.name}" (${r.created.slug}) criado com SQLite WAL próprio`,
      });
      res.status(201).json({
        ...result,
        active_stats: store.getActiveWorkspaceStore().getIndexStats(),
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível criar o perfil isolado.' });
    }
  });

  router.post('/workspaces/:slug/activate', requireAuth, async (req, res) => {
    try {
      const slug = String(req.params.slug || '');
      const { result } = await laneQueue.enqueue({
        sessionId: 'workspace-admin',
        workspaceSlug: slug,
        jobType: 'workspace.activate',
        task: () => store.activateWorkspace(slug),
        summarize: (r) => `Perfil isolado alternado para "${r.active.name}" (${r.active.slug})`,
      });
      res.json({
        ...result,
        active_stats: store.getActiveWorkspaceStore().getIndexStats(),
      });
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Perfil isolado não encontrado.' });
    }
  });

  // ==================== MEMÓRIA MARKDOWN + BUSCA HÍBRIDA (FTS5 + VETORES) ====================
  router.get('/memory/markdown', requireAuth, (_req, res) => {
    const active = store.getActiveWorkspace();
    const wsStore = store.getActiveWorkspaceStore();
    res.json({
      workspace: active,
      files: wsStore.getMarkdownFiles(),
      index_stats: wsStore.getIndexStats(),
    });
  });

  router.put('/memory/markdown/:filename', requireAuth, async (req, res) => {
    try {
      const rawName = String(req.params.filename || '') as MemoryFilename;
      if (!ALLOWED_MEMORY_FILENAMES.includes(rawName)) {
        res.status(400).json({ error: 'Arquivo inválido. Permitidos: SOUL.md, MEMORY.md ou USER.md.' });
        return;
      }
      const content = String(req.body?.content ?? '');
      const active = store.getActiveWorkspace();
      const sessionId = String(req.body?.session_id || `memory:${active.slug}`);

      // Chunking e vetorização executados ao vivo pelo Worker Python 3.11
      const vectorized = await pythonWorker.chunkAndVectorize({
        text: content,
        source_ref: rawName,
      });

      const { job, result } = await laneQueue.enqueue({
        sessionId,
        workspaceSlug: active.slug,
        jobType: 'memory.markdown_save_reindex',
        task: () => {
          const wsStore = store.getActiveWorkspaceStore();
          const saved = wsStore.saveMarkdownFile(rawName, content);
          const chunksInserted = wsStore.replaceChunksForSource(
            'markdown',
            rawName,
            vectorized.chunks.map((ch) => ({
              heading: ch.heading,
              content: ch.content,
              content_hash: ch.content_hash,
              token_estimate: ch.token_estimate,
              vector: ch.vector,
              model: `python-hash-${vectorized.dimensions}d`,
            }))
          );
          return {
            file: saved,
            chunks_indexed: chunksInserted,
            index_stats: wsStore.getIndexStats(),
          };
        },
        summarize: (r) => `${rawName} salvo e reindexado (${r.chunks_indexed} chunks FTS5 + vetores)`,
      });

      res.json({
        ...result,
        python_elapsed_ms: vectorized.elapsed_ms,
        lane_job: job,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao salvar e reindexar arquivo Markdown.' });
    }
  });

  router.get('/memory/entries', requireAuth, (req, res) => {
    const rawScope = String(req.query?.scope || '');
    const scope: MemoryScope | undefined =
      rawScope === 'memory' || rawScope === 'user' ? rawScope : undefined;
    const wsStore = store.getActiveWorkspaceStore();
    res.json({
      workspace_slug: wsStore.slug,
      entries: wsStore.listMemoryEntries(scope),
      index_stats: wsStore.getIndexStats(),
    });
  });

  router.post('/memory/entries', requireAuth, async (req, res) => {
    try {
      const scope: MemoryScope = req.body?.scope === 'user' ? 'user' : 'memory';
      const title = String(req.body?.title || '').trim();
      const content = String(req.body?.content || '').trim();
      const tags = Array.isArray(req.body?.tags)
        ? req.body.tags.map(String)
        : String(req.body?.tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);

      const active = store.getActiveWorkspace();
      const vecResp = await pythonWorker.chunkAndVectorize({
        text: `${title}\n${content}`,
        source_ref: `entry:${scope}`,
      });
      const vector = vecResp.chunks[0]?.vector || [];

      const { job, result } = await laneQueue.enqueue({
        sessionId: `memory:${active.slug}`,
        workspaceSlug: active.slug,
        jobType: 'memory.entry_add',
        task: () => {
          const wsStore = store.getActiveWorkspaceStore();
          const created = wsStore.addMemoryEntry({
            scope,
            title,
            content,
            source: String(req.body?.source || 'manual'),
            tags,
            confidence: Number(req.body?.confidence ?? 0.94),
            vector,
            model: `python-hash-${vecResp.dimensions}d`,
          });
          return {
            created,
            entries: wsStore.listMemoryEntries(),
            index_stats: wsStore.getIndexStats(),
          };
        },
        summarize: (r) => `Fato [${scope}] "${r.created.title}" gravado e indexado`,
      });

      res.status(201).json({ ...result, lane_job: job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível salvar fato na memória.' });
    }
  });

  router.delete('/memory/entries/:id', requireAuth, async (req, res) => {
    try {
      const id = String(req.params.id || '');
      const active = store.getActiveWorkspace();
      const { result } = await laneQueue.enqueue({
        sessionId: `memory:${active.slug}`,
        workspaceSlug: active.slug,
        jobType: 'memory.entry_delete',
        task: () => {
          const wsStore = store.getActiveWorkspaceStore();
          const deleted = wsStore.deleteMemoryEntry(id);
          if (!deleted) throw new Error('Fato não encontrado na memória do perfil ativo.');
          return {
            entries: wsStore.listMemoryEntries(),
            index_stats: wsStore.getIndexStats(),
          };
        },
        summarize: () => `Fato ${id} removido do perfil ${active.slug}`,
      });
      res.json(result);
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Fato não encontrado.' });
    }
  });

  router.post('/memory/search', requireAuth, async (req, res) => {
    try {
      const query = String(req.body?.query || '').trim();
      if (!query) {
        res.status(400).json({ error: 'Digite um termo ou pergunta para a busca híbrida.' });
        return;
      }
      const limit = Math.max(1, Math.min(20, Number(req.body?.limit || 8)));
      const bm25Weight = Math.max(0, Math.min(1, Number(req.body?.bm25_weight ?? 0.5)));
      const vectorWeight = Math.max(0, Math.min(1, Number(req.body?.vector_weight ?? 0.5)));

      const wsStore = store.getActiveWorkspaceStore();
      const searchRes = await pythonWorker.hybridSearch({
        db_path: wsStore.dbPath,
        workspace_slug: wsStore.slug,
        query,
        limit,
        bm25_weight: bm25Weight,
        vector_weight: vectorWeight,
      });

      res.json({
        workspace_slug: wsStore.slug,
        query,
        weights: { bm25: bm25Weight, vector: vectorWeight },
        ...searchRes,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Falha ao executar busca híbrida no Worker Python.' });
    }
  });

  // ==================== WORKER PYTHON 3.11 & FILAS SERIAIS ====================
  router.get('/python/status', requireAuth, async (_req, res) => {
    try {
      const wsStore = store.getActiveWorkspaceStore();
      const [ping, analysis] = await Promise.all([
        pythonWorker.ping(),
        pythonWorker.analyzeWorkspace({ db_path: wsStore.dbPath, workspace_slug: wsStore.slug }),
      ]);
      res.json({
        worker: ping,
        workspace_slug: wsStore.slug,
        analysis,
        lanes: laneQueue.getSnapshot(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Worker Python 3.11 indisponível no momento.' });
    }
  });

  router.post('/python/reindex', requireAuth, async (req, res) => {
    try {
      const active = store.getActiveWorkspace();
      const wsStore = store.getActiveWorkspaceStore();
      const mdFiles = wsStore.getMarkdownFiles();
      const entries = wsStore.listMemoryEntries();
      const sessionId = String(req.body?.session_id || `python:${active.slug}`);

      const preparedMd = await Promise.all(
        mdFiles.map(async (f) => ({
          filename: f.filename,
          vec: await pythonWorker.chunkAndVectorize({ text: f.content, source_ref: f.filename }),
        }))
      );
      const preparedEntries = await Promise.all(
        entries.map(async (e) => ({
          entry: e,
          vec: await pythonWorker.chunkAndVectorize({
            text: `${e.title}\n${e.content}`,
            source_ref: `entry:${e.id}`,
          }),
        }))
      );

      const { job, result } = await laneQueue.enqueue({
        sessionId,
        workspaceSlug: active.slug,
        jobType: 'python.hybrid_reindex',
        task: () => {
          let totalChunks = 0;
          for (const item of preparedMd) {
            totalChunks += wsStore.replaceChunksForSource(
              'markdown',
              item.filename,
              item.vec.chunks.map((ch) => ({
                heading: ch.heading,
                content: ch.content,
                content_hash: ch.content_hash,
                token_estimate: ch.token_estimate,
                vector: ch.vector,
                model: `python-hash-${item.vec.dimensions}d`,
              }))
            );
          }
          for (const item of preparedEntries) {
            totalChunks += wsStore.replaceChunksForSource(
              'memory_entry',
              `entry:${item.entry.id}`,
              item.vec.chunks.map((ch) => ({
                heading: `[${item.entry.scope}] ${item.entry.title}`,
                content: item.entry.content,
                content_hash: ch.content_hash,
                token_estimate: ch.token_estimate,
                vector: ch.vector,
                model: `python-hash-${item.vec.dimensions}d`,
              }))
            );
          }
          return {
            chunks_reindexed: totalChunks,
            markdown_files: mdFiles.length,
            entries_reindexed: entries.length,
            index_stats: wsStore.getIndexStats(),
          };
        },
        summarize: (r) => `Reindexação Python concluída: ${r.chunks_reindexed} chunks (${r.markdown_files} Markdown + ${r.entries_reindexed} fatos)`,
      });

      res.json({ ...result, lane_job: job });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Falha ao reindexar workspace no Worker Python.' });
    }
  });

  router.post('/python/extract-facts', requireAuth, async (req, res) => {
    try {
      const text = String(req.body?.text || '').trim();
      const persist = req.body?.persist !== false;
      if (text.length < 15) {
        res.status(400).json({ error: 'Forneça um trecho de conversa ou nota (mínimo 15 caracteres) para extração.' });
        return;
      }

      const extracted = await pythonWorker.extractFacts(text);
      const active = store.getActiveWorkspace();

      if (!persist || extracted.facts.length === 0) {
        res.json({
          facts: extracted.facts,
          persisted_count: 0,
          python_elapsed_ms: extracted.elapsed_ms,
        });
        return;
      }

      const vectorizedFacts = await Promise.all(
        extracted.facts.map(async (f) => ({
          fact: f,
          vec: await pythonWorker.chunkAndVectorize({
            text: `${f.title}\n${f.content}`,
            source_ref: `hermes:${f.scope}`,
          }),
        }))
      );

      const { job, result } = await laneQueue.enqueue({
        sessionId: `hermes:${active.slug}`,
        workspaceSlug: active.slug,
        jobType: 'python.extract_facts',
        task: () => {
          const wsStore = store.getActiveWorkspaceStore();
          const saved = vectorizedFacts.map(({ fact, vec }) =>
            wsStore.addMemoryEntry({
              scope: fact.scope,
              title: fact.title,
              content: fact.content,
              source: 'python-hermes-extractor',
              tags: fact.tags,
              confidence: fact.confidence,
              vector: vec.chunks[0]?.vector || [],
              model: `python-hash-${vec.dimensions}d`,
            })
          );
          return {
            saved,
            index_stats: wsStore.getIndexStats(),
          };
        },
        summarize: (r) => `Worker Python extraiu e salvou ${r.saved.length} fato(s) Hermes (memory/user)`,
      });

      res.json({
        facts: extracted.facts,
        persisted_count: result.saved.length,
        saved_entries: result.saved,
        index_stats: result.index_stats,
        python_elapsed_ms: extracted.elapsed_ms,
        lane_job: job,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Falha ao extrair fatos no Worker Python.' });
    }
  });

  router.get('/lanes', requireAuth, (req, res) => {
    const limit = Number(req.query?.limit || 25);
    res.json({
      snapshot: laneQueue.getSnapshot(),
      jobs: store.listLaneJobs(limit),
    });
  });

  // ==================== GATEWAY MCP NATIVO ====================
  router.get('/mcp/servers', requireAuth, (_req, res) => {
    res.json({
      servers: store.listMcpServers(),
      logs: store.listMcpToolLogs(25),
    });
  });

  router.post('/mcp/servers', requireAuth, requireRole('admin'), (req, res) => {
    try {
      const created = store.addMcpServer({
        name: String(req.body?.name || ''),
        transport: req.body?.transport === 'http' ? 'http' : 'stdio',
        endpoint: String(req.body?.endpoint || ''),
        description: req.body?.description ? String(req.body.description) : undefined,
      });
      res.status(201).json({
        created,
        servers: store.listMcpServers(),
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível registrar este servidor MCP.' });
    }
  });

  router.patch('/mcp/servers/:id/approval', requireAuth, requireRole('admin'), (req, res) => {
    try {
      const id = String(req.params.id || '');
      const isApproved = Boolean(req.body?.is_approved);
      const updated = store.toggleMcpServerApproval(id, isApproved);
      res.json({
        server: updated,
        servers: store.listMcpServers(),
      });
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Servidor MCP não encontrado.' });
    }
  });

  router.post('/mcp/servers/:id/discover', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const id = String(req.params.id || '');
      const server = store.listMcpServers().find((s) => s.id === id);
      if (!server) {
        res.status(404).json({ error: 'Servidor MCP não encontrado.' });
        return;
      }

      if (server.is_builtin) {
        const updated = store.updateMcpServerDiscovery(id, 'online', server.tools);
        res.json({
          server: updated,
          servers: store.listMcpServers(),
          detail: `${updated.tools.length} ferramentas nativas prontas para execução.`,
        });
        return;
      }

      const discovery = await mcpSupervisor.discoverTools(server);
      const persistStatus = discovery.status === 'online' ? 'online' : 'standby';
      const updated = store.updateMcpServerDiscovery(id, persistStatus, discovery.tools);
      res.json({
        server: updated,
        servers: store.listMcpServers(),
        detail: discovery.detail,
        protocol: 'JSON-RPC 2.0',
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao descobrir ferramentas do servidor MCP.' });
    }
  });

  router.post('/mcp/servers/:id/invoke', requireAuth, requireRole('admin'), async (req, res) => {
    const id = String(req.params.id || '');
    const toolName = String(req.body?.tool_name || '').trim();
    const argsObj =
      req.body?.arguments && typeof req.body.arguments === 'object' ? req.body.arguments : {};
    const startedMs = Date.now();

    const server = store.listMcpServers().find((s) => s.id === id);
    if (!server) {
      res.status(404).json({ error: 'Servidor MCP não encontrado.' });
      return;
    }
    if (!server.is_approved) {
      const log = store.recordMcpToolLog({
        server_id: server.id,
        server_name: server.name,
        tool_name: toolName || 'unknown',
        arguments_json: JSON.stringify(argsObj),
        status: 'blocked',
        output_summary: 'Execução bloqueada: aprove este servidor MCP antes de invocar ferramentas.',
        duration_ms: Math.max(1, Date.now() - startedMs),
        actor: 'admin',
      });
      res.status(403).json({
        error: 'Este servidor MCP ainda não foi aprovado. Ative a aprovação antes de executar.',
        log,
      });
      return;
    }

    try {
      let output: unknown;
      let summary = '';
      const wsStore = store.getActiveWorkspaceStore();

      if (toolName === 'memory.search_hybrid') {
        const q = String((argsObj as any).query || 'sqlite wal').trim();
        const searchRes = await pythonWorker.hybridSearch({
          db_path: wsStore.dbPath,
          workspace_slug: wsStore.slug,
          query: q,
          limit: 5,
        });
        output = searchRes;
        summary = `${searchRes.hits.length} resultado(s) híbridos para "${q}" em ${searchRes.elapsed_ms} ms`;
      } else if (toolName === 'memory.list_facts') {
        const sc = (argsObj as any).scope === 'user' ? 'user' : (argsObj as any).scope === 'memory' ? 'memory' : undefined;
        const entries = wsStore.listMemoryEntries(sc);
        output = { workspace: wsStore.slug, count: entries.length, entries: entries.slice(0, 10) };
        summary = `${entries.length} fato(s) retornados do perfil "${wsStore.slug}"`;
      } else if (toolName === 'workspace.health_report') {
        const dbHealth = store.getDatabaseHealth();
        const wsStats = wsStore.getIndexStats();
        output = { db: dbHealth, workspace: wsStats, lanes: laneQueue.getSnapshot() };
        summary = `SQLite ${dbHealth.journalMode.toUpperCase()} (${dbHealth.integrity}) · ${wsStats.chunks} chunks indexados`;
      } else if (toolName === 'workspace.snapshot_backup') {
        const { result } = await laneQueue.enqueue({
          sessionId: `mcp:${server.id}`,
          workspaceSlug: wsStore.slug,
          jobType: 'mcp.workspace_backup',
          task: () => store.createSqliteBackupAsync(),
          summarize: (b) => `Backup MCP "${b.filename}" gerado (${(b.size_bytes / 1024).toFixed(1)} KB)`,
        });
        output = result;
        summary = `Snapshot "${result.filename}" gerado (${(result.size_bytes / 1024).toFixed(1)} KB)`;
      } else if (!server.is_builtin) {
        const rpcRes = await mcpSupervisor.invokeTool(
          server,
          toolName,
          argsObj as Record<string, unknown>
        );
        output = rpcRes.output;
        summary = rpcRes.summary;
      } else {
        output = {
          server: server.name,
          tool: toolName,
          status: 'acknowledged',
          note: 'Ferramenta nativa registrada e auditada pelo Gateway MCP.',
        };
        summary = `Ferramenta "${toolName}" despachada via ${server.transport.toUpperCase()}`;
      }

      const log = store.recordMcpToolLog({
        server_id: server.id,
        server_name: server.name,
        tool_name: toolName,
        arguments_json: JSON.stringify(argsObj),
        status: 'success',
        output_summary: summary,
        duration_ms: Math.max(1, Date.now() - startedMs),
        actor: 'admin',
      });

      res.json({
        output,
        summary,
        log,
        logs: store.listMcpToolLogs(25),
      });
    } catch (err: any) {
      const log = store.recordMcpToolLog({
        server_id: server.id,
        server_name: server.name,
        tool_name: toolName || 'unknown',
        arguments_json: JSON.stringify(argsObj),
        status: 'error',
        output_summary: String(err?.message || 'Erro ao executar ferramenta MCP'),
        duration_ms: Math.max(1, Date.now() - startedMs),
        actor: 'admin',
      });
      res.status(400).json({ error: err?.message || 'Falha ao invocar ferramenta MCP.', log });
    }
  });

  router.delete('/mcp/servers/:id', requireAuth, requireRole('admin'), (req, res) => {
    try {
      const id = String(req.params.id || '');
      store.deleteMcpServer(id);
      res.json({ servers: store.listMcpServers(), logs: store.listMcpToolLogs(25) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível remover servidor MCP.' });
    }
  });

  // ==================== EXPORT, IMPORT, BACKUPS & BUNDLE ====================
  router.post('/export', requireAuth, (_req, res) => {
    try {
      deps.syncSnapshotBeforeExport();
      const pack = store.exportcalmonPack();
      res.json(pack);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Falha ao exportar pacote .calmon-pack.' });
    }
  });

  router.post('/import', requireAuth, async (req, res) => {
    try {
      const active = store.getActiveWorkspace();
      const { result } = await laneQueue.enqueue({
        sessionId: 'pack-migration',
        workspaceSlug: active.slug,
        jobType: 'brain.pack_import',
        task: () => {
          deps.syncSnapshotBeforeExport();
          const importedRes = store.importcalmonPack(req.body);
          deps.onPackImported?.(importedRes.pack);
          return importedRes;
        },
        summarize: (r) => `Pacote "${r.pack.sourceBrain.name}" importado (+${r.imported.agents} agentes, +${r.imported.skills} skills)`,
      });
      res.json({
        imported: result.imported,
        message: `Migração de "${result.pack.sourceBrain.name}" gravada no SQLite local: +${result.imported.agents} agentes, +${result.imported.skills} habilidades, +${result.imported.workflows} fluxos e +${result.imported.knowledge} documentos.`,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao importar pacote .calmon-pack.' });
    }
  });

  router.get('/backups', requireAuth, (_req, res) => {
    res.json({
      backups_dir: store.backupsDir,
      backups: store.listBackups(),
    });
  });

  router.post('/backup', requireAuth, async (_req, res) => {
    try {
      const active = store.getActiveWorkspace();
      const { result: created } = await laneQueue.enqueue({
        sessionId: 'sqlite-backup',
        workspaceSlug: active.slug,
        jobType: 'sqlite.vacuum_backup',
        task: async () => {
          deps.syncSnapshotBeforeExport();
          return store.createSqliteBackupAsync();
        },
        summarize: (b) => `Backup "${b.filename}" criado (${(b.size_bytes / 1024).toFixed(1)} KB)`,
      });
      res.status(201).json({
        backup: created,
        backups: store.listBackups(),
        message: `Backup SQLite "${created.filename}" criado (${(created.size_bytes / 1024).toFixed(1)} KB).`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Não foi possível gerar o backup do banco SQLite.' });
    }
  });

  router.post('/bundle/preview', requireAuth, async (req, res) => {
    try {
      const options = resolveDeploymentOptions(req.body || {});
      const { files, zipBuffer, filename } = await buildDualModeBundleZip(options);
      res.json({
        options,
        files,
        zip_size_bytes: zipBuffer.length,
        filename,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível gerar os arquivos do servidor.' });
    }
  });

  router.post('/bundle.zip', requireAuth, async (req, res) => {
    try {
      const options = resolveDeploymentOptions(req.body || {});
      const { zipBuffer, filename } = await buildDualModeBundleZip(options);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(zipBuffer);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao compactar o servidor Poliglota.' });
    }
  });

  // ==================== INFRAESTRUTURA PLUGÁVEL, SANDBOX, MCP RUNTIME, AGENDADOR & CANAIS 24/7 ====================

  router.get('/infra/diagnostics', requireAuth, async (req, res) => {
    const probe = req.query.probe === 'true';
    const [database, queue, storage, sandbox, mcpRuntime] = await Promise.all([
      dbAdapter.getDiagnostics(probe),
      durableQueue.getDiagnosticsAsync(probe),
      storageAdapter.getDiagnosticsAsync
        ? storageAdapter.getDiagnosticsAsync(probe)
        : Promise.resolve(storageAdapter.getDiagnostics()),
      sandboxRunner.getDiagnosticsAsync(probe),
      mcpSupervisor.listSupervisedStatus(probe),
    ]);
    res.json({
      database,
      queue,
      storage,
      sandbox,
      mcp_runtime: mcpRuntime,
      scheduler_daemon: schedulerService.getDaemonStatus(),
      channel_outbound: channelGateway.getOutboundReadiness(),
      pgvector_schema_ddl: dbAdapter.getPgVectorSchemaDdl(),
    });
  });

  router.post('/infra/postgres/migrate', requireAuth, async (_req, res) => {
    try {
      const result = await dbAdapter.ensureSchema();
      res.status(result.ok ? 200 : 503).json(result);
    } catch (err: any) {
      res.status(500).json({ ok: false, detail: err?.message || 'Falha ao aplicar schema PostgreSQL.' });
    }
  });

  router.get('/sandbox/sessions', requireAuth, (req, res) => {
    const userId = getUserIdFromReq(req);
    res.json({
      diagnostics: sandboxRunner.getDiagnostics(),
      sessions: store.listSandboxSessions(userId, 30),
    });
  });

  // Execução no Sandbox é capacidade de alto risco (no driver `local_confined`
  // roda no host): restrita a administradores para que o auto-registro público
  // não vire uma cadeia não autenticada de execução de comandos.
  router.post('/sandbox/exec', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const userId = getUserIdFromReq(req);
      const command = String(req.body?.command || '').trim();
      const args = Array.isArray(req.body?.args) ? req.body.args.map(String) : [];
      const timeoutMs = req.body?.timeout_ms ? Number(req.body.timeout_ms) : undefined;
      const runId = req.body?.run_id ? String(req.body.run_id) : null;
      const result = await sandboxRunner.execute({ userId, runId, command, args, timeoutMs });
      res.status(result.allowed ? 200 : 403).json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Falha ao executar comando no Sandbox.' });
    }
  });

  router.get('/mcp/runtime', requireAuth, async (req, res) => {
    const probe = req.query.probe === 'true';
    const runtime = await mcpSupervisor.listSupervisedStatus(probe);
    res.json({ runtime });
  });

  router.get('/scheduler/status', requireAuth, (_req, res) => {
    res.json({ daemon: schedulerService.getDaemonStatus() });
  });

  router.post('/scheduler/tick', requireAuth, async (_req, res) => {
    try {
      const result = await schedulerService.tickDueJobs();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Falha ao executar ciclo do agendador.' });
    }
  });

  router.post('/scheduler/toggle', requireAuth, (req, res) => {
    const enabled = req.body?.enabled !== false;
    const daemon = enabled ? schedulerService.startDaemon(30_000) : schedulerService.stopDaemon();
    res.json({ daemon });
  });

  router.get('/scheduler/jobs', requireAuth, (req, res) => {
    const userId = getUserIdFromReq(req);
    res.json({
      jobs: schedulerService.listJobs(userId),
      daemon: schedulerService.getDaemonStatus(),
    });
  });

  router.post('/scheduler/jobs', requireAuth, (req, res) => {
    try {
      const userId = getUserIdFromReq(req);
      const job = schedulerService.createOrUpdateJob({
        id: req.body?.id ? String(req.body.id) : undefined,
        user_id: userId,
        name: String(req.body?.name || ''),
        cron_expr: String(req.body?.cron_expr || ''),
        target_type: (req.body?.target_type || 'agent_prompt') as 'agent_prompt' | 'workflow' | 'mcp_tool',
        target_ref: String(req.body?.target_ref || ''),
        payload: req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {},
        enabled: req.body?.enabled !== false,
      });
      res.status(201).json({ job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível salvar o agendamento.' });
    }
  });

  router.post('/scheduler/jobs/:id/run', requireAuth, async (req, res) => {
    try {
      const userId = getUserIdFromReq(req);
      const result = await schedulerService.triggerJobNow(String(req.params.id), userId);
      res.json(result);
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Agendamento não encontrado.' });
    }
  });

  router.delete('/scheduler/jobs/:id', requireAuth, (req, res) => {
    const userId = getUserIdFromReq(req);
    const job = store.listScheduledJobs(userId).find((item) => item.id === req.params.id);
    const deleted = schedulerService.deleteJob(String(req.params.id), userId);
    // Rotina de fluxo removida no Agendador: desliga o agendamento do fluxo.
    if (deleted && job?.target_type === 'workflow') {
      const workflow = serverState.savedWorkflows.find((wf: any) => wf.id === job.target_ref);
      if (workflow?.schedule_enabled) {
        workflow.schedule_enabled = false;
        workflow.updated_at = new Date().toISOString();
        persistStateNamespace(store, 'saved_workflows', serverState.savedWorkflows);
      }
    }
    res.json({ deleted });
  });

  router.get('/channels/bindings', requireAuth, (req, res) => {
    const userId = getUserIdFromReq(req);
    res.json({
      bindings: channelGateway.listBindings(userId),
      outbound: channelGateway.getOutboundReadiness(),
    });
  });

  router.post('/channels/bindings', requireAuth, (req, res) => {
    try {
      const userId = getUserIdFromReq(req);
      const binding = channelGateway.upsertBinding({
        id: req.body?.id ? String(req.body.id) : undefined,
        user_id: userId,
        provider: String(req.body?.provider || ''),
        label: String(req.body?.label || ''),
        external_chat_id: String(req.body?.external_chat_id || ''),
        agent_role: req.body?.agent_role ? String(req.body.agent_role) : 'calmon_master',
        workspace_slug: req.body?.workspace_slug ? String(req.body.workspace_slug) : 'default',
        enabled: req.body?.enabled !== false,
      });
      res.status(201).json({ binding });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Não foi possível salvar o vínculo do canal.' });
    }
  });

  router.post('/channels/bindings/:id/test-reply', requireAuth, async (req, res) => {
    try {
      const userId = getUserIdFromReq(req);
      const sampleText = typeof req.body?.text === 'string' ? req.body.text.slice(0, 500) : undefined;
      const result = await channelGateway.testOutboundDelivery(String(req.params.id), userId, sampleText);
      res.json(result);
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Vínculo de canal não encontrado.' });
    }
  });

  router.delete('/channels/bindings/:id', requireAuth, (req, res) => {
    const userId = getUserIdFromReq(req);
    const deleted = channelGateway.deleteBinding(String(req.params.id), userId);
    res.json({ deleted });
  });

  router.post('/channels/webhook/:provider', async (req, res) => {
    const providerRaw = String(req.params.provider || '').trim().toLowerCase();
    if (!isValidChannelProvider(providerRaw)) {
      res.status(400).json({ error: 'Canal inválido.' });
      return;
    }
    const secretEnvKey = `CHANNEL_${providerRaw.toUpperCase()}_WEBHOOK_SECRET`;
    const providedToken = String(req.headers['x-calmon-channel-secret'] || '');
    if (!verifyChannelWebhookToken(providedToken, process.env[secretEnvKey])) {
      res.status(401).json({ error: `Assinatura de webhook ausente ou inválida (${secretEnvKey}).` });
      return;
    }
    try {
      const routed = await channelGateway.routeInboundMessage({
        provider: providerRaw,
        externalChatId: String(req.body?.external_chat_id || req.body?.chat_id || ''),
        senderName: String(req.body?.sender_name || 'Externo').slice(0, 80),
        text: String(req.body?.text || '').slice(0, 4000),
      });
      res.json({
        status: 'routed',
        run_id: routed.runId,
        user_id: routed.binding.user_id,
        delivery: routed.delivery,
      });
    } catch (err: any) {
      res.status(404).json({ error: err?.message || 'Vínculo não encontrado.' });
    }
  });

  return router;
}
