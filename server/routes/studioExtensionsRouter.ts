/**
 * Roteador das Extensões do Calmon Studio (Fases 2 & 4):
 * - Pastas de conversas (/chat/folders)
 * - Projetos do Estúdio com instruções fixas e documentos RAG (/studio-projects)
 * - Biblioteca de Prompts versionada com {{variáveis}} (/prompts)
 * - Histórico de versões e edição inline com IA do Canvas de Artefatos (/artifacts)
 *
 * Todas as rotas exigem autenticação e isolam estritamente por ownerUserId.
 */

import express, { Request, Response, Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  serverState,
  requireAuth,
  getActiveHardwareProfile,
  resolveExternalCredentialForRequest,
  UserAccount,
} from '../state/serverState.ts';
import { runHybridInference, isGeminiApiConfigured } from '../providers/hybridAiEngine.ts';
import { computeSimpleLineDiff } from '../studios/chatStudioLogic.ts';
import { redactSecrets } from '../security/redaction.ts';
import { extractProjectDocumentText } from '../brain/projectSemanticRag.ts';
import {
  PGVECTOR_MIGRATION_SQL,
  PGVECTOR_SCHEMA_VERSION,
  inspectPostgresReadiness,
} from '../brain/pgvectorSchema.ts';

export interface StudioExtensionsRouterDeps {
  store: LocalSqliteBrainStore;
}

function getOwner(req: Request): string {
  const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
  return user?.username || 'admin';
}

function isAdminUser(req: Request): boolean {
  const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
  return user?.role === 'admin';
}

export function createStudioExtensionsRouter(deps: StudioExtensionsRouterDeps): Router {
  const router = express.Router();
  const { store } = deps;
  const repo = store.studioExtRepo;

  // ==================== PASTAS DE CONVERSAS ====================

  router.get('/chat/folders', requireAuth, (req: Request, res: Response) => {
    const folders = repo.listFolders(getOwner(req));
    res.json({ folders });
  });

  router.post('/chat/folders', requireAuth, (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ detail: 'Informe o nome da pasta.' });
      return;
    }
    const color = typeof req.body?.color === 'string' ? req.body.color : undefined;
    const folder = repo.createFolder(getOwner(req), { name, color });
    res.status(201).json({ folder });
  });

  router.patch('/chat/folders/:id', requireAuth, (req: Request, res: Response) => {
    const updated = repo.updateFolder(getOwner(req), String(req.params.id || ''), {
      name: req.body?.name !== undefined ? String(req.body.name) : undefined,
      color: req.body?.color !== undefined ? String(req.body.color) : undefined,
      position: typeof req.body?.position === 'number' ? req.body.position : undefined,
    });
    if (!updated) {
      res.status(404).json({ detail: 'Pasta não encontrada.' });
      return;
    }
    res.json({ folder: updated });
  });

  router.delete('/chat/folders/:id', requireAuth, (req: Request, res: Response) => {
    const deleted = repo.deleteFolder(getOwner(req), String(req.params.id || ''));
    if (!deleted) {
      res.status(404).json({ detail: 'Pasta não encontrada.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ==================== PROJETOS DO ESTÚDIO (INSTRUÇÕES + RAG) ====================

  router.get('/studio-projects', requireAuth, (req: Request, res: Response) => {
    const projects = repo.listProjects(getOwner(req));
    res.json({ projects });
  });

  router.get('/studio-projects/:id', requireAuth, (req: Request, res: Response) => {
    const project = repo.getProject(getOwner(req), String(req.params.id || ''), true);
    if (!project) {
      res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
      return;
    }
    res.json({ project });
  });

  router.post('/studio-projects', requireAuth, (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ detail: 'Informe o nome do projeto.' });
      return;
    }
    const project = repo.createProject(getOwner(req), {
      name,
      description: req.body?.description ? String(req.body.description) : '',
      system_instructions: req.body?.system_instructions ? String(req.body.system_instructions) : '',
      default_model: req.body?.default_model ? String(req.body.default_model) : '',
      default_agent_role: req.body?.default_agent_role ? String(req.body.default_agent_role) : 'calmon_master',
      color: req.body?.color ? String(req.body.color) : '#3b82f6',
    });
    res.status(201).json({ project });
  });

  router.patch('/studio-projects/:id', requireAuth, (req: Request, res: Response) => {
    const project = repo.updateProject(getOwner(req), String(req.params.id || ''), {
      name: req.body?.name !== undefined ? String(req.body.name) : undefined,
      description: req.body?.description !== undefined ? String(req.body.description) : undefined,
      system_instructions:
        req.body?.system_instructions !== undefined ? String(req.body.system_instructions) : undefined,
      default_model: req.body?.default_model !== undefined ? String(req.body.default_model) : undefined,
      default_agent_role:
        req.body?.default_agent_role !== undefined ? String(req.body.default_agent_role) : undefined,
      color: req.body?.color !== undefined ? String(req.body.color) : undefined,
    });
    if (!project) {
      res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
      return;
    }
    res.json({ project });
  });

  router.delete('/studio-projects/:id', requireAuth, (req: Request, res: Response) => {
    const deleted = repo.deleteProject(getOwner(req), String(req.params.id || ''));
    if (!deleted) {
      res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/studio-projects/:id/documents', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const projectId = String(req.params.id || '');
    const title = String(req.body?.title || '').trim();
    const content = String(req.body?.content || '').trim();
    if (!title || !content) {
      res.status(400).json({ detail: 'Informe título e conteúdo do documento.' });
      return;
    }
    const doc = repo.addProjectDocument(ownerUserId, projectId, {
      title,
      content,
      source_type: req.body?.source_type ? String(req.body.source_type) : 'markdown',
    });
    if (!doc) {
      res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
      return;
    }

    let chunksIndexed = doc.chunk_count || 0;
    let embeddingModel = doc.embedding_model || 'local-hybrid-256';
    const activeHw = getActiveHardwareProfile();
    if (isGeminiApiConfigured() || serverState.providerConnectivity.ollama_connected) {
      try {
        const sem = await repo.reindexProjectDocumentSemantic(ownerUserId, projectId, doc.id, content, {
          geminiApiKey: process.env.GEMINI_API_KEY,
          ollamaBaseUrl: activeHw.ollama_url,
          ollamaConnected: serverState.providerConnectivity.ollama_connected,
        });
        chunksIndexed = sem.chunks_indexed;
        embeddingModel = sem.embedding_model;
      } catch {
        // Mantém indexação vetorial local já gravada sincronamente
      }
    }

    res.status(201).json({
      document: { ...doc, chunk_count: chunksIndexed, embedding_model: embeddingModel },
      chunks_indexed: chunksIndexed,
      embedding_model: embeddingModel,
    });
  });

  // Pilar 1: Upload direto de PDF, DOCX ou texto com extração segura e indexação vetorial semântica
  router.post('/studio-projects/:id/documents/upload', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const projectId = String(req.params.id || '');
    const existingProject = repo.getProject(ownerUserId, projectId, false);
    if (!existingProject) {
      res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
      return;
    }

    const filename = String(req.body?.filename || '').trim();
    const mimeType = req.body?.mime_type ? String(req.body.mime_type) : undefined;
    const dataBase64 = String(req.body?.data_base64 || '').trim();
    if (!filename || !dataBase64) {
      res.status(400).json({ detail: 'Informe filename e data_base64 do arquivo enviado.' });
      return;
    }

    try {
      const extracted = await extractProjectDocumentText({
        filename,
        mimeType,
        dataBase64,
        geminiApiKey: isGeminiApiConfigured() ? process.env.GEMINI_API_KEY : undefined,
      });

      const doc = repo.addProjectDocument(ownerUserId, projectId, {
        title: extracted.title,
        content: extracted.content,
        source_type: extracted.sourceType,
      });
      if (!doc) {
        res.status(404).json({ detail: 'Projeto do Estúdio não encontrado.' });
        return;
      }

      const activeHw = getActiveHardwareProfile();
      let chunksIndexed = doc.chunk_count || 0;
      let embeddingModel = doc.embedding_model || 'local-hybrid-256';
      if (isGeminiApiConfigured() || serverState.providerConnectivity.ollama_connected) {
        try {
          const sem = await repo.reindexProjectDocumentSemantic(
            ownerUserId,
            projectId,
            doc.id,
            extracted.content,
            {
              geminiApiKey: process.env.GEMINI_API_KEY,
              ollamaBaseUrl: activeHw.ollama_url,
              ollamaConnected: serverState.providerConnectivity.ollama_connected,
            }
          );
          chunksIndexed = sem.chunks_indexed;
          embeddingModel = sem.embedding_model;
        } catch {
          // Mantém indexação vetorial local
        }
      }

      res.status(201).json({
        document: { ...doc, chunk_count: chunksIndexed, embedding_model: embeddingModel },
        chunks_indexed: chunksIndexed,
        embedding_model: embeddingModel,
        extractor: extracted.extractor,
      });
    } catch (err) {
      res.status(400).json({
        detail: redactSecrets(err instanceof Error ? err.message : 'Falha ao extrair texto do documento.'),
      });
    }
  });

  router.delete('/studio-projects/:id/documents/:docId', requireAuth, (req: Request, res: Response) => {
    const deleted = repo.deleteProjectDocument(
      getOwner(req),
      String(req.params.id || ''),
      String(req.params.docId || '')
    );
    if (!deleted) {
      res.status(404).json({ detail: 'Documento não encontrado.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ==================== BIBLIOTECA DE PROMPTS VERSIONADA ====================

  router.get('/prompts', requireAuth, (req: Request, res: Response) => {
    const prompts = repo.listPrompts(getOwner(req));
    res.json({ prompts });
  });

  router.post('/prompts', requireAuth, (req: Request, res: Response) => {
    const title = String(req.body?.title || '').trim();
    const content = String(req.body?.content || '').trim();
    if (!title || !content) {
      res.status(400).json({ detail: 'Informe título e conteúdo do prompt.' });
      return;
    }
    const prompt = repo.createPrompt(getOwner(req), {
      title,
      category: req.body?.category ? String(req.body.category) : 'Geral',
      description: req.body?.description ? String(req.body.description) : '',
      content,
      tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : [],
      change_note: req.body?.change_note ? String(req.body.change_note) : undefined,
    });
    res.status(201).json({ prompt });
  });

  router.patch('/prompts/:id', requireAuth, (req: Request, res: Response) => {
    const prompt = repo.updatePrompt(getOwner(req), String(req.params.id || ''), {
      title: req.body?.title !== undefined ? String(req.body.title) : undefined,
      category: req.body?.category !== undefined ? String(req.body.category) : undefined,
      description: req.body?.description !== undefined ? String(req.body.description) : undefined,
      content: req.body?.content !== undefined ? String(req.body.content) : undefined,
      tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
      change_note: req.body?.change_note !== undefined ? String(req.body.change_note) : undefined,
    });
    if (!prompt) {
      res.status(404).json({ detail: 'Prompt não encontrado.' });
      return;
    }
    res.json({ prompt });
  });

  router.delete('/prompts/:id', requireAuth, (req: Request, res: Response) => {
    const deleted = repo.deletePrompt(getOwner(req), String(req.params.id || ''));
    if (!deleted) {
      res.status(404).json({ detail: 'Prompt não encontrado.' });
      return;
    }
    res.json({ deleted: true });
  });

  router.get('/prompts/:id/versions', requireAuth, (req: Request, res: Response) => {
    const versions = repo.listPromptVersions(getOwner(req), String(req.params.id || ''));
    res.json({ versions });
  });

  router.post('/prompts/:id/use', requireAuth, (req: Request, res: Response) => {
    const ok = repo.incrementPromptUsage(getOwner(req), String(req.params.id || ''));
    res.json({ updated: ok });
  });

  // ==================== CANVAS DE ARTEFATOS: VERSÕES & EDIÇÃO INLINE COM IA ====================

  router.get('/artifacts/:id/versions', requireAuth, (req: Request, res: Response) => {
    const versions = repo.listArtifactVersions(getOwner(req), String(req.params.id || ''));
    res.json({ versions });
  });

  router.post('/artifacts/:id/versions', requireAuth, (req: Request, res: Response) => {
    const content = String(req.body?.content ?? '');
    if (!content.trim()) {
      res.status(400).json({ detail: 'Conteúdo do artefato não pode estar vazio.' });
      return;
    }
    const version = repo.saveArtifactVersion(getOwner(req), String(req.params.id || ''), {
      session_id: req.body?.session_id ? String(req.body.session_id) : '',
      title: req.body?.title ? String(req.body.title) : 'Artefato',
      kind: req.body?.kind ? String(req.body.kind) : 'code',
      language: req.body?.language ? String(req.body.language) : 'text',
      content,
      edit_note: req.body?.edit_note ? String(req.body.edit_note) : 'Edição manual',
    });
    res.status(201).json({ version });
  });

  router.post('/artifacts/inline-edit', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const artifactId = String(req.body?.artifact_id || `art_${Date.now()}`).slice(0, 128);
    const fullContent = String(req.body?.full_content || '');
    const selectionText = String(req.body?.selection_text || '').trim();
    const action = String(req.body?.action || 'refactor').trim().toLowerCase();
    const customInstruction = String(req.body?.custom_instruction || '').trim().slice(0, 600);
    const title = String(req.body?.title || 'Artefato').slice(0, 140);
    const kind = String(req.body?.kind || 'code').slice(0, 32);
    const language = String(req.body?.language || 'text').slice(0, 32);
    const sessionId = String(req.body?.session_id || '').slice(0, 128);
    const requestedModel = req.body?.model ? String(req.body.model) : serverState.hybridConfig.default_model;

    if (!fullContent.trim()) {
      res.status(400).json({ detail: 'Conteúdo do artefato está vazio.' });
      return;
    }

    const actionGuides: Record<string, string> = {
      shorten: 'Encurte e torne mais direto sem perder clareza nem funcionalidade.',
      refactor: 'Refatore para maior legibilidade, segurança e boas práticas, preservando o contrato.',
      explain: 'Adicione comentários concisos ou explicações claras diretamente onde agregam valor.',
      fix: 'Corrija possíveis bugs, erros de sintaxe, casos de borda ou inconsistências.',
      custom: customInstruction || 'Aprimore o trecho selecionado conforme solicitado.',
    };
    const instruction = actionGuides[action] || actionGuides.refactor;

    const targetExcerpt = selectionText || fullContent;
    const editPrompt = selectionText
      ? `Aplique a ação "${instruction}" APENAS no trecho selecionado abaixo (linguagem/formato: ${language}).\nRetorne SOMENTE o trecho reescrito pronto para substituir a seleção, sem cercas markdown externas nem explicações extras.\n\nTRECHO SELECIONADO:\n${targetExcerpt}`
      : `Aplique a ação "${instruction}" no conteúdo completo abaixo (linguagem/formato: ${language}).\nRetorne SOMENTE o conteúdo atualizado pronto para uso, sem cercas markdown externas nem explicações extras.\n\nCONTEÚDO:\n${fullContent}`;

    const activeHw = getActiveHardwareProfile();
    const extCred = resolveExternalCredentialForRequest(req, store, ownerUserId, requestedModel);

    try {
      const inference = await runHybridInference({
        prompt: editPrompt,
        systemInstruction:
          'Você é o editor inline do Canvas do Calmon Studio. Retorne exclusivamente o código ou texto transformado, limpo e pronto para substituição direta.',
        requestedModel,
        routingPolicy: 'auto_hybrid',
        ollamaBaseUrl: activeHw.ollama_url,
        ollamaConnected: serverState.providerConnectivity.ollama_connected,
        geminiConnected: serverState.providerConnectivity.gemini_connected,
        enableWebSearch: false,
        externalProvider: extCred,
      });

      const cleanedOutput = inference.text
        .replace(/^```[a-zA-Z0-9_-]*\n/, '')
        .replace(/\n```$/, '')
        .trim();

      const updatedContent =
        selectionText && fullContent.includes(selectionText)
          ? fullContent.replace(selectionText, cleanedOutput)
          : cleanedOutput || fullContent;

      // Salva versão anterior se ainda não existir nenhuma no banco
      const existingVersions = repo.listArtifactVersions(ownerUserId, artifactId);
      if (existingVersions.length === 0) {
        repo.saveArtifactVersion(ownerUserId, artifactId, {
          session_id: sessionId,
          title,
          kind,
          language,
          content: fullContent,
          edit_note: 'Versão original',
        });
      }

      const newVersion = repo.saveArtifactVersion(ownerUserId, artifactId, {
        session_id: sessionId,
        title,
        kind,
        language,
        content: updatedContent,
        edit_note: `Ajuste IA (${action}) · ${inference.modelUsed}`,
      });

      const diff = computeSimpleLineDiff(fullContent, updatedContent);
      res.json({
        version: newVersion,
        updated_content: updatedContent,
        model_used: inference.modelUsed,
        diff,
      });
    } catch (err) {
      res.status(502).json({
        detail: redactSecrets(err instanceof Error ? err.message : 'Não foi possível aplicar edição inline com IA.'),
      });
    }
  });

  // ==================== PILAR 2: DIAGNÓSTICO AO VIVO DE PROVEDORES ====================

  router.post('/system/provider-diagnostics', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const activeHw = getActiveHardwareProfile();

    type DiagnosticStatus = 'ok' | 'degraded' | 'offline' | 'unconfigured';
    interface DiagnosticRow {
      id: string;
      name: string;
      kind: 'cloud' | 'local' | 'vault';
      status: DiagnosticStatus;
      model: string;
      latency_ms: number | null;
      detail: string;
    }

    const checkGemini = async (): Promise<DiagnosticRow> => {
      const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
      if (!isGeminiApiConfigured() || !apiKey) {
        return {
          id: 'gemini',
          name: 'Google Gemini (Servidor)',
          kind: 'cloud',
          status: 'unconfigured',
          model: 'gemini-3.1-flash-lite',
          latency_ms: null,
          detail: 'Chave GEMINI_API_KEY não configurada no servidor.',
        };
      }
      const started = Date.now();
      try {
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Tempo limite (6s) ao validar Gemini.')), 6000)
        );
        const pingPromise = ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents: 'Responda apenas: OK',
          config: { maxOutputTokens: 4, temperature: 0 },
        });
        const pingRes = await Promise.race([pingPromise, timeoutPromise]);
        const elapsed = Date.now() - started;
        const okText = String(pingRes.text || '').trim();
        return {
          id: 'gemini',
          name: 'Google Gemini (Servidor)',
          kind: 'cloud',
          status: 'ok',
          model: 'gemini-3.1-flash-lite',
          latency_ms: elapsed,
          detail: okText ? `Respondendo normalmente (${elapsed} ms).` : `Conexão autenticada (${elapsed} ms).`,
        };
      } catch (err) {
        const elapsed = Date.now() - started;
        const rawMsg = redactSecrets(err instanceof Error ? err.message : 'Falha ao consultar Gemini.');
        let friendly = rawMsg;
        if (/API key not valid|UNAUTHENTICATED|401|403|PERMISSION_DENIED/i.test(rawMsg)) {
          friendly = 'Chave GEMINI_API_KEY inválida ou sem permissão no servidor. Verifique a variável de ambiente.';
        } else if (/RESOURCE_EXHAUSTED|429|quota/i.test(rawMsg)) {
          friendly = 'Cota da API Gemini temporariamente esgotada (HTTP 429).';
        } else if (/Tempo limite/i.test(rawMsg)) {
          friendly = 'Tempo limite (6s) excedido ao conectar ao Google Gemini.';
        } else if (rawMsg.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(rawMsg) as { error?: { message?: string } };
            if (parsed?.error?.message) friendly = redactSecrets(parsed.error.message);
          } catch {
            // mantém mensagem já higienizada
          }
        }
        return {
          id: 'gemini',
          name: 'Google Gemini (Servidor)',
          kind: 'cloud',
          status: 'degraded',
          model: 'gemini-3.1-flash-lite',
          latency_ms: elapsed,
          detail: friendly.slice(0, 180),
        };
      }
    };

    const checkOllama = async (): Promise<DiagnosticRow> => {
      const base = String(activeHw.ollama_url || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const started = Date.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const resp = await fetch(`${base}/api/tags`, { signal: controller.signal });
        clearTimeout(timer);
        const elapsed = Date.now() - started;
        if (!resp.ok) {
          return {
            id: 'ollama',
            name: 'Ollama Local',
            kind: 'local',
            status: 'degraded',
            model: 'local',
            latency_ms: elapsed,
            detail: `Servidor respondeu HTTP ${resp.status}.`,
          };
        }
        const json = (await resp.json()) as { models?: Array<{ name?: string }> };
        const names = Array.isArray(json.models) ? json.models.map((m) => String(m.name || '')).filter(Boolean) : [];
        return {
          id: 'ollama',
          name: 'Ollama Local',
          kind: 'local',
          status: 'ok',
          model: names[0] || 'nenhum modelo baixado',
          latency_ms: elapsed,
          detail:
            names.length > 0
              ? `${names.length} modelo(s) disponível(is) localmente.`
              : 'Conectado, mas sem modelos instalados ainda.',
        };
      } catch {
        return {
          id: 'ollama',
          name: 'Ollama Local',
          kind: 'local',
          status: 'offline',
          model: 'local',
          latency_ms: null,
          detail: 'Serviço Ollama não detectado neste host (opcional).',
        };
      }
    };

    const [geminiRow, ollamaRow] = await Promise.all([checkGemini(), checkOllama()]);

    const vaultRows: DiagnosticRow[] = store.listProviderVaultKeys(ownerUserId).map((entry) => {
      const status: DiagnosticStatus = !entry.is_active
        ? 'offline'
        : entry.last_test_status === 'error'
          ? 'degraded'
          : 'ok';
      const detailParts = [
        entry.masked_key ? `Chave ${entry.masked_key}` : 'Chave protegida no cofre',
        entry.last_test_message ? redactSecrets(entry.last_test_message).slice(0, 100) : entry.is_active ? 'Ativo no cofre' : 'Desativado',
      ];
      return {
        id: `vault_${entry.key_id}`,
        name: `${entry.label || entry.provider} (Cofre)`,
        kind: 'vault',
        status,
        model: entry.default_model || entry.enabled_models[0] || entry.provider,
        latency_ms: entry.last_latency_ms,
        detail: detailParts.join(' · '),
      };
    });

    res.json({
      checked_at: new Date().toISOString(),
      active_default_model: serverState.hybridConfig.default_model || 'gemini-4-hydrogen',
      providers: [geminiRow, ollamaRow, ...vaultRows],
    });
  });

  // ==================== PILAR 3: COTAS POR USUÁRIO & PRONTIDÃO PGVECTOR ====================

  router.get('/usage/quotas', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const snapshot = repo.checkUserQuota(ownerUserId);
    res.json({
      ...snapshot,
      postgres: inspectPostgresReadiness(),
      team_quotas: isAdminUser(req) ? repo.listAllUserQuotas() : undefined,
    });
  });

  router.put('/usage/quotas', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwner(req);
    const requestedTarget = typeof req.body?.target_user_id === 'string' ? req.body.target_user_id.trim() : '';
    const targetUserId = requestedTarget && isAdminUser(req) ? requestedTarget : ownerUserId;

    repo.upsertUserQuota(targetUserId, {
      daily_request_limit: req.body?.daily_request_limit,
      monthly_cost_limit_usd: req.body?.monthly_cost_limit_usd,
      max_tokens_per_request: req.body?.max_tokens_per_request,
      enforcement_mode: req.body?.enforcement_mode,
    });

    const snapshot = repo.checkUserQuota(targetUserId);
    res.json({
      ...snapshot,
      postgres: inspectPostgresReadiness(),
      team_quotas: isAdminUser(req) ? repo.listAllUserQuotas() : undefined,
    });
  });

  router.get('/usage/pgvector-schema', requireAuth, (_req: Request, res: Response) => {
    res.json({
      version: PGVECTOR_SCHEMA_VERSION,
      sql: PGVECTOR_MIGRATION_SQL,
      readiness: inspectPostgresReadiness(),
    });
  });

  // ==================== PILAR 4: FOCO & FAVORITOS DO HUB DE ESTÚDIOS ====================

  router.get('/studios/preferences', requireAuth, (req: Request, res: Response) => {
    res.json({
      preferences: repo.listStudioPreferences(getOwner(req)),
    });
  });

  router.post('/studios/preferences/visit', requireAuth, (req: Request, res: Response) => {
    const moduleId = String(req.body?.module_id || '').trim();
    if (!moduleId) {
      res.status(400).json({ detail: 'Informe module_id.' });
      return;
    }
    const preference = repo.recordStudioModuleVisit(getOwner(req), moduleId);
    res.json({ preference });
  });

  router.post('/studios/preferences/favorite', requireAuth, (req: Request, res: Response) => {
    const moduleId = String(req.body?.module_id || '').trim();
    if (!moduleId) {
      res.status(400).json({ detail: 'Informe module_id.' });
      return;
    }
    const explicitValue = typeof req.body?.is_favorite === 'boolean' ? req.body.is_favorite : undefined;
    const preference = repo.toggleStudioModuleFavorite(getOwner(req), moduleId, explicitValue);
    res.json({ preference });
  });

  return router;
}
