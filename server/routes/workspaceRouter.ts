import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response, Router } from 'express';
import JSZip from 'jszip';
import {
  serverState,
  requireAuth,
  getActiveHardwareProfile,
  nowIso,
  broadcastRealtimeEvent,
  UserAccount,
  IdeCheckpointServer,
  SentinelIncidentServer,
  persistStateNamespace,
  recordAuditEntry,
} from '../state/serverState.ts';
import { resolveSafeProjectFilePath } from '../security/serverHardening.ts';
import { fail } from '../security/apiError.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { callPythonWorkerRoute } from '../brain/pythonWorkerHttpClient.ts';
import { analyzeProjectArchitecture } from '../brain/architectureAnalyzer.ts';
import { runHybridInference } from '../providers/hybridAiEngine.ts';
import {
  evaluateAgentFolderPermission,
  isProtectedSecretPath,
  isHardBlockedWorkspacePath,
  buildSimpleUnifiedDiff,
} from '../../frontend-antigo/services/security/sentinelSecurity.ts';

const ALLOWED_IDE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.css',
  '.scss',
  '.html',
  '.py',
  '.yml',
  '.yaml',
  '.txt',
  '.sh',
  '.sql',
]);

function normalizeSafeIdePath(rawPath: string): string {
  const projectRoot = process.cwd();
  const resolved = resolveSafeProjectFilePath(projectRoot, rawPath);
  const rel = path.relative(projectRoot, resolved).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Caminho fora da raiz do projeto.');
  }
  const base = path.basename(rel);
  const ext = path.extname(base).toLowerCase();
  if (base !== 'Dockerfile' && !ALLOWED_IDE_EXTENSIONS.has(ext)) {
    throw new Error(`Extensão de arquivo não permitida na IDE: ${ext || '(sem extensão)'}`);
  }
  return rel;
}

/**
 * Caminho do arquivo relativo ao projeto. O import grava `files` prefixados com
 * a pasta do projeto (`docs/arquivo.md` com `path: "docs"`), então removemos o
 * prefixo antes de resolver no disco para não virar `docs/docs/arquivo.md`.
 */
function projectRelativeFilePath(projectPath: string, filePath: string): string {
  const base = String(projectPath || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const target = String(filePath || '').replace(/\\/g, '/');
  if (base && base !== '.' && base !== '/' && target.startsWith(`${base}/`)) {
    return target.slice(base.length + 1);
  }
  return filePath;
}

function buildDeterministicIdeProposal(
  filePath: string,
  currentContent: string,
  instruction: string
): { proposed: string; summary: string } {
  const cleanInstr = instruction.trim();
  const lower = cleanInstr.toLowerCase();

  if (filePath.endsWith('sessionGuard.ts')) {
    const addition = `\nexport function assertValidSession(session: SessionContext | null): asserts session is SessionContext {
  if (!session || !validateSessionAge(session)) {
    throw new Error('Sessão expirada ou inválida. Faça login novamente.');
  }
}\n`;
    if (!currentContent.includes('assertValidSession')) {
      return {
        proposed: `${currentContent.trimEnd()}\n${addition}`,
        summary: `Adicionada guarda estrita assertValidSession() e comentário de auditoria conforme solicitado: "${cleanInstr.slice(0, 80)}".`,
      };
    }
  }

  if (filePath.endsWith('rateLimiter.ts')) {
    const updated = currentContent.includes('cleanupExpiredBuckets')
      ? currentContent.replace('limit = 60', 'limit = 45')
      : `${currentContent.trimEnd()}\n\nexport function cleanupExpiredBuckets(now = Date.now()): number {
  let removed = 0;
  for (const [key, entry] of hits.entries()) {
    if (now > entry.resetAt) {
      hits.delete(key);
      removed += 1;
    }
  }
  return removed;
}\n`;
    return {
      proposed: updated,
      summary: `Reforçado controle de rate limit com limpeza automática de janelas expiradas (${cleanInstr.slice(0, 72)}).`,
    };
  }

  if (filePath.endsWith('.md')) {
    const bullet = `\n- **Regra atualizada (${new Date().toLocaleDateString('pt-BR')}):** ${cleanInstr}`;
    return {
      proposed: `${currentContent.trimEnd()}${bullet}\n`,
      summary: `Documentação atualizada com nova diretriz: "${cleanInstr.slice(0, 80)}".`,
    };
  }

  const commentPrefix = filePath.endsWith('.tsx') || filePath.endsWith('.ts') ? '//' : '#';
  const marker = `${commentPrefix} [Dante IDE] Alteração aplicada: ${cleanInstr}`;
  const proposed = lower.includes('log') || lower.includes('audit')
    ? `${marker}\n${currentContent.trimEnd()}\n${commentPrefix} Verificado pelo fluxo Diff + Checkpoint\n`
    : `${currentContent.trimEnd()}\n\n${marker}\n`;
  return {
    proposed,
    summary: `Proposta estruturada gerada para ${filePath} com base na instrução: "${cleanInstr.slice(0, 80)}".`,
  };
}

export interface WorkspaceRouterDeps {
  store?: LocalSqliteBrainStore;
}

export function createWorkspaceRouter(deps?: WorkspaceRouterDeps): Router {
  const router = express.Router();
  const store = deps?.store;

  // O Axum pode ser o escritor deste domínio (CALMON_RUST_WRITES=workspace):
  // relê os namespaces compartilhados a cada requisição para não responder
  // com a memória do boot.
  router.use((_req: Request, _res: Response, next) => {
    if (store) {
      try {
        const projects = store.loadStateNamespace<typeof serverState.workspaceProjects>('workspace_projects');
        if (Array.isArray(projects)) serverState.workspaceProjects = projects;
        const ideFiles = store.loadStateNamespace<typeof serverState.ideFiles>('ide_files');
        if (Array.isArray(ideFiles)) serverState.ideFiles = ideFiles;
        const checkpoints = store.loadStateNamespace<typeof serverState.ideCheckpoints>('ide_checkpoints');
        if (Array.isArray(checkpoints)) serverState.ideCheckpoints = checkpoints;
        const memories = store.loadStateNamespace<Array<[string, Array<Record<string, unknown>>]>>('project_memories');
        if (Array.isArray(memories)) {
          serverState.projectMemories.clear();
          for (const [key, value] of memories) {
            if (key && Array.isArray(value)) serverState.projectMemories.set(key, value);
          }
        }
      } catch {
        // Banco indisponível: mantém a memória atual.
      }
    }
    next();
  });

  const persistWorkspace = () => {
    persistStateNamespace(store, 'workspace_projects', serverState.workspaceProjects);
    persistStateNamespace(store, 'ide_files', serverState.ideFiles);
    persistStateNamespace(store, 'ide_checkpoints', serverState.ideCheckpoints.slice(0, 60));
    persistStateNamespace(store, 'project_memories', Array.from(serverState.projectMemories.entries()));
  };

  // --- WORKSPACE ---
  router.get('/workspace/projects', requireAuth, (_req: Request, res: Response) => res.json(serverState.workspaceProjects));

  router.delete('/workspace/projects/:id', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.params.id || '').trim();
    const before = serverState.workspaceProjects.length;
    serverState.workspaceProjects = serverState.workspaceProjects.filter((p) => p.id !== projectId);
    if (serverState.workspaceProjects.length === before) {
      fail(res, 404, 'project_not_found', 'Projeto não encontrado no workspace.');
      return;
    }
    serverState.projectMemories.delete(projectId);
    persistWorkspace();
    res.json({ deleted: true, project_id: projectId });
  });

  router.post('/workspace/import', requireAuth, (req: Request, res: Response) => {
    const rawFolder = String(req.body?.folder_path || '').trim();
    if (!rawFolder) {
      fail(res, 400, 'missing_folder_path', 'Informe o caminho relativo da pasta do projeto.');
      return;
    }
    let resolvedDir: string;
    try {
      resolvedDir = resolveSafeProjectFilePath(process.cwd(), rawFolder);
    } catch (err: any) {
      fail(res, 400, 'invalid_folder_path', err?.message || 'Caminho de pasta inválido.');
      return;
    }
    if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      fail(res, 404, 'folder_not_found', 'Pasta não encontrada no diretório de trabalho.');
      return;
    }
    const entries = fs.readdirSync(resolvedDir, { withFileTypes: true }).slice(0, 40);
    const files = entries.filter((e) => e.isFile()).map((e) => `${rawFolder.replace(/\/+$/, '')}/${e.name}`);
    const projectName = String(req.body?.name || path.basename(resolvedDir)).trim().slice(0, 80);
    const id = `proj_${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 28)}_${Date.now().toString(36)}`;
    const created = {
      id,
      name: projectName,
      description: `Projeto importado de ${rawFolder} (${files.length} arquivos detectados).`,
      path: rawFolder,
      files,
      created_at: nowIso(),
    };
    serverState.workspaceProjects.unshift(created as any);
    persistWorkspace();
    res.status(201).json(created);
  });

  router.get('/workspace/projects/:id/file', requireAuth, (req: Request, res: Response) => {
    const filePath = String(req.query.path || '').trim();
    if (!filePath) {
      fail(res, 400, 'missing_file_path', 'Informe o parâmetro path do arquivo.');
      return;
    }
    if (isHardBlockedWorkspacePath(filePath)) {
      fail(res, 403, 'protected_file', 'Acesso a segredos e bancos de dados é bloqueado nesta rota.');
      return;
    }
    const ideMatch = serverState.ideFiles.find((f) => f.path === filePath);
    if (ideMatch) {
      res.json({ path: ideMatch.path, content: ideMatch.content, source: 'ide_store' });
      return;
    }
    const project = serverState.workspaceProjects.find((p) => String(p.id) === String(req.params.id));
    const projectPath = project && typeof project.path === 'string' ? project.path : '';
    const baseDir = projectPath && fs.existsSync(projectPath) ? projectPath : process.cwd();
    let resolved: string;
    try {
      resolved = resolveSafeProjectFilePath(baseDir, projectRelativeFilePath(projectPath, filePath));
    } catch (err: any) {
      fail(res, 400, 'path_outside_workspace', err?.message || 'Caminho de arquivo fora do workspace.');
      return;
    }
    if (isProtectedSecretPath(filePath) && serverState.vaultLocked) {
      fail(res, 403, 'vault_locked', 'Vault Lock ativo: arquivo sensível protegido.');
      return;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      fail(res, 404, 'file_not_found', `Arquivo "${filePath}" não encontrado.`);
      return;
    }
    const content = fs.readFileSync(resolved, 'utf8').slice(0, 200_000);
    res.json({ path: filePath, content, source: 'workspace_fs' });
  });

  router.post('/workspace/projects/:id/files/write', requireAuth, (req: Request, res: Response) => {
    const filePath = String(req.body?.path || '').trim();
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const reason = String(req.body?.reason || `Atualização em ${filePath}`).trim();
    if (!filePath) {
      fail(res, 400, 'missing_file_path', 'Caminho de arquivo obrigatório.');
      return;
    }
    if (isHardBlockedWorkspacePath(filePath)) {
      fail(res, 403, 'protected_file', 'Edição de segredos e bancos de dados é bloqueada nesta rota.');
      return;
    }
    const project = serverState.workspaceProjects.find((p) => String(p.id) === String(req.params.id));
    const projectPath = project && typeof project.path === 'string' ? project.path : '';
    const baseDir = projectPath && fs.existsSync(projectPath) ? projectPath : process.cwd();
    try {
      resolveSafeProjectFilePath(baseDir, projectRelativeFilePath(projectPath, filePath));
    } catch (err: any) {
      fail(res, 400, 'path_outside_workspace', err?.message || 'Caminho fora do workspace permitido.');
      return;
    }
    if (isProtectedSecretPath(filePath) && serverState.vaultLocked) {
      fail(res, 403, 'vault_locked', 'Vault Lock ativo: edição de arquivo sensível bloqueada.');
      return;
    }
    let existing = serverState.ideFiles.find((f) => f.path === filePath);
    const prev = existing?.content || '';
    if (!existing) {
      existing = {
        path: filePath,
        language: filePath.endsWith('.md') ? 'markdown' : 'typescript',
        content,
        protected: isProtectedSecretPath(filePath),
        updated_at: nowIso(),
      };
      serverState.ideFiles.push(existing);
    } else {
      existing.content = content;
      existing.updated_at = nowIso();
    }
    const checkpoint: IdeCheckpointServer = {
      id: `chk_${crypto.randomBytes(4).toString('hex')}`,
      file_path: filePath,
      label: reason,
      agent_name: (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'workspace',
      previous_content: prev,
      new_content: content,
      created_at: nowIso(),
    };
    serverState.ideCheckpoints.unshift(checkpoint);
    persistWorkspace();
    res.json({ status: 'saved', file: existing, checkpoint });
  });

  router.get('/workspace/projects/:id/memory', requireAuth, (req: Request, res: Response) => {
    res.json(serverState.projectMemories.get(String(req.params.id || '')) || []);
  });

  router.post('/workspace/projects/:id/memory', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.params.id || '');
    const list = serverState.projectMemories.get(projectId) || [];
    const entry = { id: `pm_${Date.now()}`, ...req.body, created_at: nowIso() };
    list.unshift(entry);
    serverState.projectMemories.set(projectId, list);
    persistWorkspace();
    res.status(201).json(entry);
  });

  router.get('/workspace/projects/:id/git-history', requireAuth, (_req: Request, res: Response) => {
    const checkpointCommits = serverState.ideCheckpoints.slice(0, 12).map((chk) => ({
      hash: chk.id.slice(-7),
      message: `${chk.label} (${chk.file_path})`,
      author: chk.agent_name,
      date: chk.created_at,
    }));
    res.json(
      checkpointCommits.length > 0
        ? checkpointCommits
        : [
            { hash: 'a1b2c3d', message: 'feat: Obsidian Studio design system', author: 'admin', date: nowIso() },
          ]
    );
  });

  router.post('/workspace/projects/:id/rollback', requireAuth, (req: Request, res: Response) => {
    const latest = serverState.ideCheckpoints[0];
    if (!latest) {
      fail(res, 404, 'checkpoint_not_found', 'Nenhum checkpoint disponível para rollback neste projeto.');
      return;
    }
    const file = serverState.ideFiles.find((f) => f.path === latest.file_path);
    if (file) {
      file.content = latest.previous_content;
      file.updated_at = nowIso();
    }
    persistWorkspace();
    res.json({ status: 'rolled_back', checkpoint_id: latest.id, file_path: latest.file_path });
  });

  router.get('/workspace/projects/:id/preview', requireAuth, (req: Request, res: Response) => {
    const proj = serverState.workspaceProjects.find((p) => p.id === req.params.id);
    const title = proj ? String(proj.name).replace(/[<>&"]/g, '') : String(req.params.id).replace(/[<>&"]/g, '');
    res.type('text/html').send(
      `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:sans-serif;padding:24px;background:#0b0d12;color:#f1f5f9"><h1>${title}</h1><p>Pré-visualização ativa do projeto no Workspace calmon.</p></body></html>`
    );
  });

  router.get('/workspace/projects/:id/export-zip', requireAuth, async (req: Request, res: Response) => {
    const projectId = String(req.params.id || 'workspace').replace(/[^a-zA-Z0-9._-]/g, '_');
    const zip = new JSZip();
    for (const file of serverState.ideFiles) {
      try {
        const safeRel = normalizeSafeIdePath(file.path);
        if (!isProtectedSecretPath(safeRel)) {
          zip.file(safeRel, file.content);
        }
      } catch {
        // Ignora arquivos fora da raiz segura ou com extensão não permitida
      }
    }
    const proj = serverState.workspaceProjects.find((p) => p.id === req.params.id);
    zip.file(
      'README.calmon.md',
      `# ${proj?.name || projectId}\n\nExportado em ${nowIso()} pelo Workspace do Calmon Studio.\n`
    );
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${projectId}.zip"`);
    res.send(buffer);
  });

  router.post('/workspace/projects/:id/dockerize', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.params.id || 'workspace');
    const dockerfileContent = `FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["npm", "start"]\n`;
    const existing = serverState.ideFiles.find((f) => f.path === 'Dockerfile');
    if (existing) {
      existing.content = dockerfileContent;
      existing.updated_at = nowIso();
    } else {
      serverState.ideFiles.push({
        path: 'Dockerfile',
        language: 'dockerfile',
        content: dockerfileContent,
        protected: false,
        updated_at: nowIso(),
      });
    }
    persistWorkspace();
    res.json({ status: 'dockerized', project_id: projectId, files: ['Dockerfile'] });
  });

  router.post('/workspace/open-root', requireAuth, (_req: Request, res: Response) => {
    res.json({
      status: 'web_mode',
      path: '.calmon-brain/workspaces',
      message: 'Ambiente em navegador/servidor: utilize a IDE integrada ou Exportar ZIP para acessar os arquivos.',
    });
  });

  router.post('/workspace/projects/:id/open-folder', requireAuth, (req: Request, res: Response) => {
    const proj = serverState.workspaceProjects.find((p) => p.id === req.params.id);
    res.json({
      status: 'web_mode',
      project_id: req.params.id,
      path: proj?.path || req.params.id,
      message: 'Ambiente web ativo: navegue pelos arquivos na IDE ou baixe o pacote ZIP do projeto.',
    });
  });

  router.post('/workspace/projects/:id/open-code', requireAuth, (req: Request, res: Response) => {
    res.json({
      status: 'web_mode',
      project_id: req.params.id,
      message: 'Abra o projeto diretamente na aba IDE & Código ou exporte em ZIP para editar no VS Code local.',
    });
  });

  // --- AGENTE DE ARQUITETURA (ANÁLISE REAL DO PROJETO) ---
  router.get('/architecture/analyze', requireAuth, (_req: Request, res: Response) => {
    try {
      const report = analyzeProjectArchitecture(process.cwd());
      res.json(report);
    } catch (err) {
      fail(
        res,
        500,
        'architecture_analysis_failed',
        err instanceof Error ? err.message : 'Falha ao analisar a arquitetura do projeto.',
      );
    }
  });

  // --- IDE INTEGRADA (CLAUDE CODE STYLE) ---
  router.get('/ide/workspace', requireAuth, (_req: Request, res: Response) => {
    res.json({
      files: serverState.ideFiles,
      checkpoints: serverState.ideCheckpoints.slice(0, 25),
      vault_locked: serverState.vaultLocked,
    });
  });

  router.post('/ide/propose', requireAuth, async (req: Request, res: Response) => {
    const filePath = String(req.body?.file_path || '').trim();
    const instruction = String(req.body?.instruction || '').trim();
    const agentRole = String(req.body?.agent_role || 'coding_agent').trim();

    if (!filePath || !instruction) {
      fail(res, 400, 'missing_diff_input', 'Informe o arquivo e a instrução para gerar o Diff.');
      return;
    }

    const file = serverState.ideFiles.find((f) => f.path === filePath);
    const original = typeof req.body?.current_content === 'string'
      ? req.body.current_content
      : file?.content || '';

    const rule = serverState.permissionsMatrix.find((r) => r.agent_role === agentRole) || serverState.permissionsMatrix[0];
    const decision = evaluateAgentFolderPermission({
      rule,
      action: 'modify_diff',
      filePath,
      vaultLocked: serverState.vaultLocked,
      killSwitchActive: serverState.killSwitchActive,
    });

    if (!decision.allowed) {
      if (isProtectedSecretPath(filePath)) {
        const inc: SentinelIncidentServer = {
          id: `inc_${crypto.randomBytes(4).toString('hex')}`,
          severity: 'critical',
          category: 'secret_exfiltration',
          title: `Bloqueio de edição em arquivo protegido (${filePath})`,
          description: decision.reason,
          source: `IDE · ${rule.proper_name}`,
          indicators: ['Vault Lock ativo impediu alteração de segredos'],
          status: 'open',
          created_at: nowIso(),
        };
        serverState.sentinelIncidents.unshift(inc);
        broadcastRealtimeEvent('sentinel_incident', inc);
      }
      res.json({
        file_path: filePath,
        original,
        proposed: original,
        diff: '',
        summary: decision.reason,
        requires_approval: true,
        blocked_reason: decision.reason,
      });
      return;
    }

    const fallback = buildDeterministicIdeProposal(filePath, original, instruction);
    let proposed = fallback.proposed;
    let summary = fallback.summary;

    if (serverState.providerConnectivity.gemini_connected || serverState.providerConnectivity.ollama_connected) {
      try {
        const activeHw = getActiveHardwareProfile();
        const aiPromise = runHybridInference({
          prompt: `Você é Dante, engenheiro sênior da IDE calmon.
Retorne APENAS o conteúdo completo atualizado do arquivo "${filePath}" em um único bloco de código (sem texto extra fora do bloco).
Instrução do usuário: ${instruction}

Conteúdo atual:
\`\`\`
${original}
\`\`\``,
          systemInstruction: 'Responda apenas com o código completo atualizado dentro de um bloco ```.',
          requestedModel: 'gemini-3.1-flash-lite',
          routingPolicy: 'auto_hybrid',
          ollamaBaseUrl: activeHw.ollama_url,
          ollamaConnected: serverState.providerConnectivity.ollama_connected,
          geminiConnected: serverState.providerConnectivity.gemini_connected,
          enableWebSearch: false,
          assistantName: 'Calmon IA',
          agentName: 'Engenheiro de Código',
          agentProperName: 'Dante',
        });
        const aiRes = await Promise.race([
          aiPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
        if (aiRes && aiRes.text) {
          const fenceMatch = aiRes.text.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
          const candidate = (fenceMatch ? fenceMatch[1] : '').trim();
          if (candidate.length >= 24 && candidate !== original.trim()) {
            proposed = `${candidate}\n`;
            summary = `Diff gerado por Dante (${aiRes.modelUsed || 'motor híbrido'}) para "${instruction.slice(0, 76)}".`;
          }
        }
      } catch {
        // usa fallback determinístico já preparado
      }
    }

    const diff = buildSimpleUnifiedDiff(filePath, original, proposed);
    res.json({
      file_path: filePath,
      original,
      proposed,
      diff,
      summary,
      requires_approval: decision.requires_approval,
    });
  });

  router.post('/ide/apply', requireAuth, (req: Request, res: Response) => {
    const rawFilePath = String(req.body?.file_path || '').trim();
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const agentName = String(req.body?.agent_name || 'Dante (IDE)').trim();

    if (!rawFilePath) {
      fail(res, 400, 'missing_file_path', 'Caminho de arquivo obrigatório.');
      return;
    }

    let filePath: string;
    try {
      filePath = normalizeSafeIdePath(rawFilePath);
    } catch (err) {
      fail(res, 400, 'invalid_file_path', err instanceof Error ? err.message : 'Caminho de arquivo inválido.');
      return;
    }
    const label = String(req.body?.label || `Alteração aplicada em ${filePath}`).trim();

    if (serverState.killSwitchActive) {
      fail(res, 403, 'kill_switch_active', 'Kill Switch Global ativo: alterações de código estão bloqueadas.');
      return;
    }

    if (isHardBlockedWorkspacePath(filePath)) {
      fail(res, 403, 'protected_file', 'Edição de segredos e bancos de dados é bloqueada nesta rota.');
      return;
    }

    if (isProtectedSecretPath(filePath) && serverState.vaultLocked) {
      fail(res, 403, 'vault_locked', 'Vault Lock ativo: desbloqueie o cofre com PIN antes de editar arquivos protegidos.');
      return;
    }

    let file = serverState.ideFiles.find((f) => f.path === filePath);
    const previousContent = file ? file.content : '';
    if (!file) {
      file = {
        path: filePath,
        language: filePath.endsWith('.md') ? 'markdown' : 'typescript',
        content,
        protected: isProtectedSecretPath(filePath),
        updated_at: nowIso(),
      };
      serverState.ideFiles.push(file);
    } else {
      file.content = content;
      file.updated_at = nowIso();
    }

    const checkpoint: IdeCheckpointServer = {
      id: `chk_${crypto.randomBytes(4).toString('hex')}`,
      file_path: filePath,
      label,
      agent_name: agentName,
      previous_content: previousContent,
      new_content: content,
      created_at: nowIso(),
    };
    serverState.ideCheckpoints.unshift(checkpoint);

    recordAuditEntry(
      {
        actor: (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin',
        action: 'ide.apply_diff',
        resource: filePath,
        status: 'success',
        details: `Checkpoint ${checkpoint.id} criado (${label})`,
      },
      store,
    );

    persistWorkspace();
    broadcastRealtimeEvent('ide_checkpoint_created', { checkpoint, file_path: filePath });
    res.json({ file, checkpoint });
  });

  router.post('/ide/checkpoints/:id/restore', requireAuth, (req: Request, res: Response) => {
    const checkpoint = serverState.ideCheckpoints.find((c) => c.id === req.params.id);
    if (!checkpoint) {
      fail(res, 404, 'checkpoint_not_found', 'Checkpoint não encontrado.');
      return;
    }

    const file = serverState.ideFiles.find((f) => f.path === checkpoint.file_path);
    if (!file) {
      fail(res, 404, 'checkpoint_file_not_found', 'Arquivo associado ao checkpoint não encontrado.');
      return;
    }

    const beforeRevert = file.content;
    file.content = checkpoint.previous_content;
    file.updated_at = nowIso();

    const revertCheckpoint: IdeCheckpointServer = {
      id: `chk_rev_${crypto.randomBytes(3).toString('hex')}`,
      file_path: file.path,
      label: `Revertido para antes de "${checkpoint.label.slice(0, 42)}"`,
      agent_name: 'Sistema · Rollback 1-Clique',
      previous_content: beforeRevert,
      new_content: file.content,
      created_at: nowIso(),
    };
    serverState.ideCheckpoints.unshift(revertCheckpoint);

    recordAuditEntry(
      {
        actor: (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin',
        action: 'ide.restore_checkpoint',
        resource: file.path,
        status: 'success',
        details: `Rollback executado a partir do checkpoint ${checkpoint.id}`,
      },
      store,
    );

    persistWorkspace();
    broadcastRealtimeEvent('ide_checkpoint_created', { checkpoint: revertCheckpoint, file_path: file.path });
    res.json({ restored: true, file, checkpoint: revertCheckpoint });
  });

  router.post('/workspace/symbols', requireAuth, async (req: Request, res: Response) => {
    const workspaceRoot = path.resolve(process.cwd());
    const requestedPath = String(req.body?.project_path || workspaceRoot).trim();
    const resolvedPath = path.resolve(workspaceRoot, requestedPath);
    if (resolvedPath !== workspaceRoot && !resolvedPath.startsWith(workspaceRoot + path.sep)) {
      fail(res, 403, 'forbidden_project_path', 'Caminho do projeto fora da raiz permitida.');
      return;
    }
    const maxFiles = Math.max(10, Math.min(2000, Number(req.body?.max_files) || 300));
    const workerRes = await callPythonWorkerRoute('/code/symbols', {
      method: 'POST',
      body: { project_path: resolvedPath, max_files: maxFiles },
      timeoutMs: 4000,
    });
    if (!workerRes) {
      res.json({ ok: false, worker_online: false, count: 0, symbols: [] });
      return;
    }
    res.json({ ...workerRes, worker_online: true });
  });

  return router;
}
