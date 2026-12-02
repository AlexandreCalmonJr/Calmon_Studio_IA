/**
 * Repositório SQLite WAL para extensões do Calmon Studio (Fases 2 & 4):
 * - chat_folders (pastas de conversas por usuário)
 * - studio_projects + studio_project_documents (Projetos com instruções fixas e RAG isolado)
 * - prompt_templates + prompt_versions (Biblioteca de Prompts versionada com {{variáveis}})
 * - artifact_versions (Histórico de versões editáveis do Canvas de Artefatos)
 *
 * Todas as consultas são 100% parametrizadas e isoladas por owner_user_id.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import { nowIso, safeJsonParse } from './repoUtils.ts';
import {
  buildProjectRagContext,
  extractPromptVariables,
  type ProjectCitation,
} from '../../studios/chatStudioLogic.ts';
import {
  chunkDocumentForRag,
  computeLocalHashEmbedding,
  computeSemanticEmbedding,
  rankProjectChunksHybrid,
  type StoredProjectChunk,
} from '../projectSemanticRag.ts';
import {
  DEFAULT_USER_QUOTA,
  evaluateUserQuotaStatus,
  sanitizeQuotaPatch,
  type UserQuotaConfig,
  type UserQuotaEvaluation,
  type UserQuotaUsageSnapshot,
} from '../../security/teamQuotas.ts';

export interface ChatFolderModel {
  id: string;
  owner_user_id: string;
  name: string;
  color: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface StudioProjectDocumentModel {
  id: string;
  project_id: string;
  owner_user_id: string;
  title: string;
  source_type: string;
  content: string;
  size_bytes: number;
  chunk_count?: number;
  embedding_model?: string;
  created_at: string;
}

export interface StudioModulePreferenceModel {
  module_id: string;
  open_count: number;
  is_favorite: boolean;
  last_opened_at: string;
}

export interface StudioProjectModel {
  id: string;
  owner_user_id: string;
  name: string;
  description: string;
  system_instructions: string;
  default_model: string;
  default_agent_role: string;
  color: string;
  document_count?: number;
  documents?: StudioProjectDocumentModel[];
  created_at: string;
  updated_at: string;
}

export interface PromptVersionModel {
  id: string;
  prompt_id: string;
  version_number: number;
  content: string;
  variables: string[];
  change_note: string;
  created_at: string;
}

export interface PromptTemplateModel {
  id: string;
  owner_user_id: string;
  title: string;
  category: string;
  description: string;
  content: string;
  variables: string[];
  tags: string[];
  version: number;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

export interface ArtifactVersionModel {
  id: string;
  artifact_id: string;
  owner_user_id: string;
  session_id: string;
  version_number: number;
  title: string;
  kind: string;
  language: string;
  content: string;
  edit_note: string;
  created_at: string;
}

const DEFAULT_STARTER_PROMPTS: Array<{
  title: string;
  category: string;
  description: string;
  content: string;
  tags: string[];
}> = [
  {
    title: 'Revisão de Arquitetura & Riscos',
    category: 'Engenharia',
    description: 'Analisa decisões arquiteturais, gargalos e trade-offs de um componente.',
    content:
      'Revise a arquitetura de {{componente}} considerando o objetivo "{{objetivo}}". Liste riscos críticos, gargalos de escala e um plano enxuto de mitigação em até 5 passos.',
    tags: ['arquitetura', 'review'],
  },
  {
    title: 'Refatoração Limpa (YAGNI)',
    category: 'Código',
    description: 'Simplifica código preservando comportamento e cobertura de testes.',
    content:
      'Refatore o código de {{arquivo}} com foco em legibilidade e simplicidade (YAGNI). Restrições: {{restricoes}}. Retorne o código atualizado e explique brevemente o que foi removido.',
    tags: ['refatoracao', 'codigo'],
  },
  {
    title: 'Resumo Executivo de Reunião/Documento',
    category: 'Produtividade',
    description: 'Transforma notas brutas em decisões, responsáveis e próximos passos.',
    content:
      'Resuma o material abaixo sobre {{assunto}} em: 1) Decisões tomadas, 2) Ações com responsável e prazo, 3) Pontos em aberto.\n\nMaterial:\n{{conteudo}}',
    tags: ['resumo', 'executivo'],
  },
];

export class StudioExtensionsRepository {
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly isClosed: () => boolean;

  constructor(db: DatabaseSync, isClosed: () => boolean) {
    this.stmt = createStatementCache(db);
    this.isClosed = isClosed;
  }

  // ==================== PASTAS DE CONVERSAS (chat_folders) ====================

  public listFolders(ownerUserId: string): ChatFolderModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    return this.stmt(
      `SELECT id, owner_user_id, name, color, position, created_at, updated_at
       FROM chat_folders
       WHERE owner_user_id = ?
       ORDER BY position ASC, created_at ASC`
    ).all(owner) as unknown as ChatFolderModel[];
  }

  public createFolder(
    ownerUserId: string,
    input: { name: string; color?: string }
  ): ChatFolderModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const name = String(input.name || '').trim().slice(0, 64) || 'Nova Pasta';
    const color = String(input.color || '#3b82f6').trim().slice(0, 24);
    const now = nowIso();
    const id = `fld_${crypto.randomBytes(6).toString('hex')}`;
    const maxRow = this.stmt(
      'SELECT COALESCE(MAX(position), -1) AS max_pos FROM chat_folders WHERE owner_user_id = ?'
    ).get(owner) as { max_pos: number } | undefined;
    const position = Number(maxRow?.max_pos ?? -1) + 1;

    this.stmt(
      `INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, owner, name, color, position, now, now);

    return { id, owner_user_id: owner, name, color, position, created_at: now, updated_at: now };
  }

  public updateFolder(
    ownerUserId: string,
    folderId: string,
    patch: { name?: string; color?: string; position?: number }
  ): ChatFolderModel | null {
    if (this.isClosed()) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const existing = this.stmt(
      'SELECT * FROM chat_folders WHERE id = ? AND owner_user_id = ?'
    ).get(String(folderId), owner) as unknown as ChatFolderModel | undefined;
    if (!existing) return null;

    const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 64) || existing.name : existing.name;
    const color = patch.color !== undefined ? String(patch.color).trim().slice(0, 24) || existing.color : existing.color;
    const position =
      typeof patch.position === 'number' && Number.isFinite(patch.position)
        ? Math.max(0, Math.floor(patch.position))
        : existing.position;
    const now = nowIso();

    this.stmt(
      `UPDATE chat_folders
       SET name = ?, color = ?, position = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(name, color, position, now, existing.id, owner);

    return { ...existing, name, color, position, updated_at: now };
  }

  public deleteFolder(ownerUserId: string, folderId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    // Desvincula sessões da pasta antes de apagar
    this.stmt(
      'UPDATE chat_sessions SET folder_id = NULL WHERE folder_id = ? AND user_id = ?'
    ).run(String(folderId), owner);
    const res = this.stmt(
      'DELETE FROM chat_folders WHERE id = ? AND owner_user_id = ?'
    ).run(String(folderId), owner);
    return Number(res.changes || 0) > 0;
  }

  // ==================== PROJETOS DO ESTÚDIO (studio_projects + RAG) ====================

  public listProjects(ownerUserId: string): StudioProjectModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const rows = this.stmt(
      `SELECT p.*,
        (SELECT COUNT(*) FROM studio_project_documents d WHERE d.project_id = p.id) AS document_count
       FROM studio_projects p
       WHERE p.owner_user_id = ?
       ORDER BY p.updated_at DESC`
    ).all(owner) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      owner_user_id: String(row.owner_user_id),
      name: String(row.name),
      description: String(row.description || ''),
      system_instructions: String(row.system_instructions || ''),
      default_model: String(row.default_model || ''),
      default_agent_role: String(row.default_agent_role || 'jarvis_master'),
      color: String(row.color || '#3b82f6'),
      document_count: Number(row.document_count || 0),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    }));
  }

  public getProject(
    ownerUserId: string,
    projectId: string,
    includeDocuments = true
  ): StudioProjectModel | null {
    if (this.isClosed()) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const row = this.stmt(
      'SELECT * FROM studio_projects WHERE id = ? AND owner_user_id = ?'
    ).get(String(projectId), owner) as Record<string, unknown> | undefined;
    if (!row) return null;

    const docs = includeDocuments ? this.listProjectDocuments(owner, String(row.id)) : undefined;
    return {
      id: String(row.id),
      owner_user_id: String(row.owner_user_id),
      name: String(row.name),
      description: String(row.description || ''),
      system_instructions: String(row.system_instructions || ''),
      default_model: String(row.default_model || ''),
      default_agent_role: String(row.default_agent_role || 'jarvis_master'),
      color: String(row.color || '#3b82f6'),
      document_count: docs ? docs.length : undefined,
      documents: docs,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  public createProject(
    ownerUserId: string,
    input: {
      name: string;
      description?: string;
      system_instructions?: string;
      default_model?: string;
      default_agent_role?: string;
      color?: string;
    }
  ): StudioProjectModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const id = `prj_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const name = String(input.name || '').trim().slice(0, 80) || 'Novo Projeto';
    const description = String(input.description || '').trim().slice(0, 400);
    const systemInstructions = String(input.system_instructions || '').slice(0, 12000);
    const defaultModel = String(input.default_model || '').trim().slice(0, 120);
    const defaultAgentRole = String(input.default_agent_role || 'jarvis_master').trim().slice(0, 64);
    const color = String(input.color || '#3b82f6').trim().slice(0, 24);

    this.stmt(
      `INSERT INTO studio_projects
        (id, owner_user_id, name, description, system_instructions, default_model, default_agent_role, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, owner, name, description, systemInstructions, defaultModel, defaultAgentRole, color, now, now);

    return {
      id,
      owner_user_id: owner,
      name,
      description,
      system_instructions: systemInstructions,
      default_model: defaultModel,
      default_agent_role: defaultAgentRole,
      color,
      document_count: 0,
      documents: [],
      created_at: now,
      updated_at: now,
    };
  }

  public updateProject(
    ownerUserId: string,
    projectId: string,
    patch: {
      name?: string;
      description?: string;
      system_instructions?: string;
      default_model?: string;
      default_agent_role?: string;
      color?: string;
    }
  ): StudioProjectModel | null {
    const existing = this.getProject(ownerUserId, projectId, true);
    if (!existing) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const now = nowIso();

    const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 80) || existing.name : existing.name;
    const description =
      patch.description !== undefined ? String(patch.description).trim().slice(0, 400) : existing.description;
    const systemInstructions =
      patch.system_instructions !== undefined
        ? String(patch.system_instructions).slice(0, 12000)
        : existing.system_instructions;
    const defaultModel =
      patch.default_model !== undefined ? String(patch.default_model).trim().slice(0, 120) : existing.default_model;
    const defaultAgentRole =
      patch.default_agent_role !== undefined
        ? String(patch.default_agent_role).trim().slice(0, 64) || 'jarvis_master'
        : existing.default_agent_role;
    const color = patch.color !== undefined ? String(patch.color).trim().slice(0, 24) || existing.color : existing.color;

    this.stmt(
      `UPDATE studio_projects
       SET name = ?, description = ?, system_instructions = ?, default_model = ?, default_agent_role = ?, color = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(name, description, systemInstructions, defaultModel, defaultAgentRole, color, now, existing.id, owner);

    return {
      ...existing,
      name,
      description,
      system_instructions: systemInstructions,
      default_model: defaultModel,
      default_agent_role: defaultAgentRole,
      color,
      updated_at: now,
    };
  }

  public deleteProject(ownerUserId: string, projectId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    this.stmt(
      'UPDATE chat_sessions SET project_id = NULL WHERE project_id = ? AND user_id = ?'
    ).run(String(projectId), owner);
    const res = this.stmt(
      'DELETE FROM studio_projects WHERE id = ? AND owner_user_id = ?'
    ).run(String(projectId), owner);
    return Number(res.changes || 0) > 0;
  }

  public listProjectDocuments(ownerUserId: string, projectId: string): StudioProjectDocumentModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const rows = this.stmt(
      `SELECT d.id, d.project_id, d.owner_user_id, d.title, d.source_type, d.content, d.size_bytes, d.created_at,
        (SELECT COUNT(*) FROM studio_project_chunks c WHERE c.doc_id = d.id) AS chunk_count,
        (SELECT c2.embedding_model FROM studio_project_chunks c2 WHERE c2.doc_id = d.id LIMIT 1) AS embedding_model
       FROM studio_project_documents d
       WHERE d.project_id = ? AND d.owner_user_id = ?
       ORDER BY d.created_at DESC`
    ).all(String(projectId), owner) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      project_id: String(r.project_id),
      owner_user_id: String(r.owner_user_id),
      title: String(r.title),
      source_type: String(r.source_type || 'markdown'),
      content: String(r.content || ''),
      size_bytes: Number(r.size_bytes || 0),
      chunk_count: Number(r.chunk_count || 0),
      embedding_model: r.embedding_model ? String(r.embedding_model) : undefined,
      created_at: String(r.created_at),
    }));
  }

  public addProjectDocument(
    ownerUserId: string,
    projectId: string,
    input: { title: string; content: string; source_type?: string }
  ): StudioProjectDocumentModel | null {
    const project = this.getProject(ownerUserId, projectId, false);
    if (!project) return null;

    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const id = `pdoc_${crypto.randomBytes(6).toString('hex')}`;
    const title = String(input.title || 'Documento').trim().slice(0, 140) || 'Documento';
    const sourceType = String(input.source_type || 'markdown').trim().slice(0, 32);
    const content = String(input.content || '').slice(0, 200_000);
    const sizeBytes = Buffer.byteLength(content, 'utf8');
    const now = nowIso();

    this.stmt(
      `INSERT INTO studio_project_documents
        (id, project_id, owner_user_id, title, source_type, content, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, project.id, owner, title, sourceType, content, sizeBytes, now);

    this.stmt('UPDATE studio_projects SET updated_at = ? WHERE id = ? AND owner_user_id = ?').run(
      now,
      project.id,
      owner
    );

    // Indexa chunks vetoriais locais imediatamente de forma síncrona (rápido e 100% offline-first)
    const indexedCount = this.indexProjectDocumentChunksSync(owner, project.id, id, content);

    return {
      id,
      project_id: project.id,
      owner_user_id: owner,
      title,
      source_type: sourceType,
      content,
      size_bytes: sizeBytes,
      chunk_count: indexedCount,
      embedding_model: 'local-hybrid-256',
      created_at: now,
    };
  }

  public indexProjectDocumentChunksSync(
    ownerUserId: string,
    projectId: string,
    docId: string,
    content: string
  ): number {
    if (this.isClosed()) return 0;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const chunks = chunkDocumentForRag(content);
    const now = nowIso();

    this.stmt('DELETE FROM studio_project_chunks WHERE doc_id = ? AND owner_user_id = ?').run(docId, owner);
    const insertChunk = this.stmt(
      `INSERT INTO studio_project_chunks
        (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (let i = 0; i < chunks.length; i += 1) {
      const vec = computeLocalHashEmbedding(chunks[i]);
      insertChunk.run(
        `pchk_${crypto.randomBytes(6).toString('hex')}`,
        docId,
        projectId,
        owner,
        i,
        chunks[i],
        JSON.stringify(vec),
        'local-hybrid-256',
        now
      );
    }
    return chunks.length;
  }

  public async reindexProjectDocumentSemantic(
    ownerUserId: string,
    projectId: string,
    docId: string,
    content: string,
    embedOptions: { geminiApiKey?: string; ollamaBaseUrl?: string; ollamaConnected?: boolean } = {}
  ): Promise<{ chunks_indexed: number; embedding_model: string }> {
    if (this.isClosed()) return { chunks_indexed: 0, embedding_model: 'none' };
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const chunks = chunkDocumentForRag(content);
    if (chunks.length === 0) return { chunks_indexed: 0, embedding_model: 'none' };

    const now = nowIso();
    const embeddedChunks: Array<{ content: string; vector: number[]; model: string }> = [];
    // Limita chamadas de embedding remoto a até 24 chunks por documento para baixa latência
    const maxRemoteChunks = 24;
    for (let i = 0; i < chunks.length; i += 1) {
      if (i < maxRemoteChunks && (embedOptions.geminiApiKey || embedOptions.ollamaConnected)) {
        const emb = await computeSemanticEmbedding(chunks[i], embedOptions);
        embeddedChunks.push({ content: chunks[i], vector: emb.vector, model: emb.model });
      } else {
        embeddedChunks.push({
          content: chunks[i],
          vector: computeLocalHashEmbedding(chunks[i]),
          model: 'local-hybrid-256',
        });
      }
    }

    this.stmt('DELETE FROM studio_project_chunks WHERE doc_id = ? AND owner_user_id = ?').run(docId, owner);
    const insertChunk = this.stmt(
      `INSERT INTO studio_project_chunks
        (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (let i = 0; i < embeddedChunks.length; i += 1) {
      const item = embeddedChunks[i];
      insertChunk.run(
        `pchk_${crypto.randomBytes(6).toString('hex')}`,
        docId,
        projectId,
        owner,
        i,
        item.content,
        JSON.stringify(item.vector),
        item.model,
        now
      );
    }

    return {
      chunks_indexed: embeddedChunks.length,
      embedding_model: embeddedChunks[0]?.model || 'local-hybrid-256',
    };
  }

  public listProjectChunks(ownerUserId: string, projectId: string): StoredProjectChunk[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const rows = this.stmt(
      `SELECT c.id, c.doc_id, d.title AS doc_title, d.source_type, c.chunk_index, c.content, c.embedding_json, c.embedding_model
       FROM studio_project_chunks c
       INNER JOIN studio_project_documents d ON d.id = c.doc_id
       WHERE c.project_id = ? AND c.owner_user_id = ?
       ORDER BY c.doc_id, c.chunk_index ASC
       LIMIT 600`
    ).all(String(projectId), owner) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      doc_id: String(r.doc_id),
      doc_title: String(r.doc_title || 'Documento'),
      source_type: String(r.source_type || 'document'),
      chunk_index: Number(r.chunk_index || 0),
      content: String(r.content || ''),
      embedding: safeJsonParse<number[]>(String(r.embedding_json || '[]'), []),
      embedding_model: String(r.embedding_model || 'local-hybrid-256'),
    }));
  }

  public deleteProjectDocument(ownerUserId: string, projectId: string, docId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const res = this.stmt(
      'DELETE FROM studio_project_documents WHERE id = ? AND project_id = ? AND owner_user_id = ?'
    ).run(String(docId), String(projectId), owner);
    return Number(res.changes || 0) > 0;
  }

  public searchProjectRag(
    ownerUserId: string,
    projectId: string,
    query: string,
    maxCitations = 4
  ): { contextBlock: string; citations: ProjectCitation[]; project: StudioProjectModel | null; embeddingMode?: string } {
    const project = this.getProject(ownerUserId, projectId, true);
    if (!project) return { contextBlock: '', citations: [], project: null };
    const docs = project.documents || [];
    if (docs.length === 0) return { contextBlock: '', citations: [], project };

    // Garante chunks indexados para documentos legados
    let chunks = this.listProjectChunks(ownerUserId, project.id);
    if (chunks.length === 0) {
      for (const doc of docs) {
        this.indexProjectDocumentChunksSync(ownerUserId, project.id, doc.id, doc.content);
      }
      chunks = this.listProjectChunks(ownerUserId, project.id);
    }

    if (chunks.length > 0) {
      const qVec = computeLocalHashEmbedding(query);
      const hybrid = rankProjectChunksHybrid(chunks, query, qVec, maxCitations);
      return {
        contextBlock: hybrid.contextBlock,
        citations: hybrid.citations,
        project,
        embeddingMode: hybrid.embeddingMode,
      };
    }

    const { contextBlock, citations } = buildProjectRagContext(docs, query, maxCitations);
    return { contextBlock, citations, project, embeddingMode: 'lexical' };
  }

  public async searchProjectRagSemantic(
    ownerUserId: string,
    projectId: string,
    query: string,
    embedOptions: { geminiApiKey?: string; ollamaBaseUrl?: string; ollamaConnected?: boolean } = {},
    maxCitations = 4
  ): Promise<{ contextBlock: string; citations: ProjectCitation[]; project: StudioProjectModel | null; embeddingMode: string }> {
    const project = this.getProject(ownerUserId, projectId, true);
    if (!project) return { contextBlock: '', citations: [], project: null, embeddingMode: 'none' };
    const docs = project.documents || [];
    if (docs.length === 0) return { contextBlock: '', citations: [], project, embeddingMode: 'none' };

    let chunks = this.listProjectChunks(ownerUserId, project.id);
    if (chunks.length === 0) {
      for (const doc of docs) {
        this.indexProjectDocumentChunksSync(ownerUserId, project.id, doc.id, doc.content);
      }
      chunks = this.listProjectChunks(ownerUserId, project.id);
    }

    const usesRemoteEmbeddings = chunks.some((c) => c.embedding_model !== 'local-hybrid-256');
    const queryEmb = usesRemoteEmbeddings
      ? (await computeSemanticEmbedding(query, embedOptions)).vector
      : computeLocalHashEmbedding(query);

    const hybrid = rankProjectChunksHybrid(chunks, query, queryEmb, maxCitations);
    return {
      contextBlock: hybrid.contextBlock,
      citations: hybrid.citations,
      project,
      embeddingMode: hybrid.embeddingMode,
    };
  }

  // ==================== BIBLIOTECA DE PROMPTS VERSIONADA ====================

  public ensureStarterPromptsForUser(ownerUserId: string): void {
    if (this.isClosed()) return;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const countRow = this.stmt(
      'SELECT COUNT(*) AS cnt FROM prompt_templates WHERE owner_user_id = ?'
    ).get(owner) as { cnt: number } | undefined;
    if (Number(countRow?.cnt || 0) > 0) return;

    for (const starter of DEFAULT_STARTER_PROMPTS) {
      this.createPrompt(owner, starter);
    }
  }

  public listPrompts(ownerUserId: string): PromptTemplateModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    this.ensureStarterPromptsForUser(owner);
    const rows = this.stmt(
      `SELECT * FROM prompt_templates
       WHERE owner_user_id = ?
       ORDER BY usage_count DESC, updated_at DESC`
    ).all(owner) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      owner_user_id: String(row.owner_user_id),
      title: String(row.title),
      category: String(row.category || 'Geral'),
      description: String(row.description || ''),
      content: String(row.content || ''),
      variables: safeJsonParse<string[]>(String(row.variables_json || '[]'), []),
      tags: safeJsonParse<string[]>(String(row.tags_json || '[]'), []),
      version: Number(row.version || 1),
      usage_count: Number(row.usage_count || 0),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    }));
  }

  public createPrompt(
    ownerUserId: string,
    input: {
      title: string;
      category?: string;
      description?: string;
      content: string;
      tags?: string[];
      change_note?: string;
    }
  ): PromptTemplateModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const id = `prm_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const title = String(input.title || 'Prompt sem título').trim().slice(0, 100);
    const category = String(input.category || 'Geral').trim().slice(0, 48);
    const description = String(input.description || '').trim().slice(0, 300);
    const content = String(input.content || '').slice(0, 20_000);
    const variables = extractPromptVariables(content);
    const tags = Array.isArray(input.tags)
      ? input.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 8)
      : [];

    this.stmt(
      `INSERT INTO prompt_templates
        (id, owner_user_id, title, category, description, content, variables_json, tags_json, version, usage_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
    ).run(
      id,
      owner,
      title,
      category,
      description,
      content,
      JSON.stringify(variables),
      JSON.stringify(tags),
      now,
      now
    );

    this.stmt(
      `INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?)`
    ).run(
      `prmv_${crypto.randomBytes(6).toString('hex')}`,
      id,
      content,
      JSON.stringify(variables),
      String(input.change_note || 'Versão inicial').slice(0, 160),
      now
    );

    return {
      id,
      owner_user_id: owner,
      title,
      category,
      description,
      content,
      variables,
      tags,
      version: 1,
      usage_count: 0,
      created_at: now,
      updated_at: now,
    };
  }

  public updatePrompt(
    ownerUserId: string,
    promptId: string,
    patch: {
      title?: string;
      category?: string;
      description?: string;
      content?: string;
      tags?: string[];
      change_note?: string;
    }
  ): PromptTemplateModel | null {
    if (this.isClosed()) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const row = this.stmt(
      'SELECT * FROM prompt_templates WHERE id = ? AND owner_user_id = ?'
    ).get(String(promptId), owner) as Record<string, unknown> | undefined;
    if (!row) return null;

    const now = nowIso();
    const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 100) || String(row.title) : String(row.title);
    const category = patch.category !== undefined ? String(patch.category).trim().slice(0, 48) || String(row.category) : String(row.category);
    const description =
      patch.description !== undefined ? String(patch.description).trim().slice(0, 300) : String(row.description || '');
    const content = patch.content !== undefined ? String(patch.content).slice(0, 20_000) : String(row.content);
    const contentChanged = content !== String(row.content);
    const nextVersion = contentChanged ? Number(row.version || 1) + 1 : Number(row.version || 1);
    const variables = extractPromptVariables(content);
    const tags = Array.isArray(patch.tags)
      ? patch.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 8)
      : safeJsonParse<string[]>(String(row.tags_json || '[]'), []);

    this.stmt(
      `UPDATE prompt_templates
       SET title = ?, category = ?, description = ?, content = ?, variables_json = ?, tags_json = ?, version = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(
      title,
      category,
      description,
      content,
      JSON.stringify(variables),
      JSON.stringify(tags),
      nextVersion,
      now,
      String(promptId),
      owner
    );

    if (contentChanged) {
      this.stmt(
        `INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `prmv_${crypto.randomBytes(6).toString('hex')}`,
        String(promptId),
        nextVersion,
        content,
        JSON.stringify(variables),
        String(patch.change_note || `Atualização v${nextVersion}`).slice(0, 160),
        now
      );
    }

    return {
      id: String(row.id),
      owner_user_id: owner,
      title,
      category,
      description,
      content,
      variables,
      tags,
      version: nextVersion,
      usage_count: Number(row.usage_count || 0),
      created_at: String(row.created_at),
      updated_at: now,
    };
  }

  public deletePrompt(ownerUserId: string, promptId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const res = this.stmt(
      'DELETE FROM prompt_templates WHERE id = ? AND owner_user_id = ?'
    ).run(String(promptId), owner);
    return Number(res.changes || 0) > 0;
  }

  public incrementPromptUsage(ownerUserId: string, promptId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const res = this.stmt(
      'UPDATE prompt_templates SET usage_count = usage_count + 1, updated_at = ? WHERE id = ? AND owner_user_id = ?'
    ).run(nowIso(), String(promptId), owner);
    return Number(res.changes || 0) > 0;
  }

  public listPromptVersions(ownerUserId: string, promptId: string): PromptVersionModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const owned = this.stmt(
      'SELECT id FROM prompt_templates WHERE id = ? AND owner_user_id = ?'
    ).get(String(promptId), owner);
    if (!owned) return [];

    const rows = this.stmt(
      `SELECT id, prompt_id, version_number, content, variables_json, change_note, created_at
       FROM prompt_versions
       WHERE prompt_id = ?
       ORDER BY version_number DESC`
    ).all(String(promptId)) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      prompt_id: String(row.prompt_id),
      version_number: Number(row.version_number || 1),
      content: String(row.content || ''),
      variables: safeJsonParse<string[]>(String(row.variables_json || '[]'), []),
      change_note: String(row.change_note || ''),
      created_at: String(row.created_at),
    }));
  }

  // ==================== HISTÓRICO DE VERSÕES DE ARTEFATOS (CANVAS EDITÁVEL) ====================

  public listArtifactVersions(ownerUserId: string, artifactId: string): ArtifactVersionModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    return this.stmt(
      `SELECT id, artifact_id, owner_user_id, session_id, version_number, title, kind, language, content, edit_note, created_at
       FROM artifact_versions
       WHERE artifact_id = ? AND owner_user_id = ?
       ORDER BY version_number DESC`
    ).all(String(artifactId).slice(0, 128), owner) as unknown as ArtifactVersionModel[];
  }

  public saveArtifactVersion(
    ownerUserId: string,
    artifactId: string,
    input: {
      session_id?: string;
      title: string;
      kind?: string;
      language?: string;
      content: string;
      edit_note?: string;
    }
  ): ArtifactVersionModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const cleanArtifactId = String(artifactId || `art_${Date.now()}`).slice(0, 128);
    const maxRow = this.stmt(
      'SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM artifact_versions WHERE artifact_id = ? AND owner_user_id = ?'
    ).get(cleanArtifactId, owner) as { max_ver: number } | undefined;
    const versionNumber = Number(maxRow?.max_ver || 0) + 1;
    const id = `artv_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const sessionId = String(input.session_id || '').slice(0, 128);
    const title = String(input.title || 'Artefato').slice(0, 140);
    const kind = String(input.kind || 'code').slice(0, 32);
    const language = String(input.language || 'text').slice(0, 32);
    const content = String(input.content || '').slice(0, 250_000);
    const editNote = String(input.edit_note || `Versão ${versionNumber}`).slice(0, 180);

    this.stmt(
      `INSERT INTO artifact_versions
        (id, artifact_id, owner_user_id, session_id, version_number, title, kind, language, content, edit_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, cleanArtifactId, owner, sessionId, versionNumber, title, kind, language, content, editNote, now);

    return {
      id,
      artifact_id: cleanArtifactId,
      owner_user_id: owner,
      session_id: sessionId,
      version_number: versionNumber,
      title,
      kind,
      language,
      content,
      edit_note: editNote,
      created_at: now,
    };
  }

  // ==================== COTAS & LEDGER DE CONSUMO POR USUÁRIO (PILAR 3) ====================

  public getUserQuota(ownerUserId: string): UserQuotaConfig {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    if (this.isClosed()) {
      return { owner_user_id: owner, ...DEFAULT_USER_QUOTA, updated_at: nowIso() };
    }
    const row = this.stmt('SELECT * FROM user_quotas WHERE owner_user_id = ?').get(owner) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      return { owner_user_id: owner, ...DEFAULT_USER_QUOTA, updated_at: nowIso() };
    }
    return {
      owner_user_id: String(row.owner_user_id),
      daily_request_limit: Number(row.daily_request_limit || DEFAULT_USER_QUOTA.daily_request_limit),
      monthly_cost_limit_usd: Number(row.monthly_cost_limit_usd || DEFAULT_USER_QUOTA.monthly_cost_limit_usd),
      max_tokens_per_request: Number(row.max_tokens_per_request || DEFAULT_USER_QUOTA.max_tokens_per_request),
      enforcement_mode: row.enforcement_mode === 'warn_only' ? 'warn_only' : 'enforce',
      updated_at: String(row.updated_at || nowIso()),
    };
  }

  public upsertUserQuota(
    ownerUserId: string,
    patch: {
      daily_request_limit?: unknown;
      monthly_cost_limit_usd?: unknown;
      max_tokens_per_request?: unknown;
      enforcement_mode?: unknown;
    }
  ): UserQuotaConfig {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const current = this.getUserQuota(owner);
    const clean = sanitizeQuotaPatch(patch);
    const next: UserQuotaConfig = {
      owner_user_id: owner,
      daily_request_limit: clean.daily_request_limit ?? current.daily_request_limit,
      monthly_cost_limit_usd: clean.monthly_cost_limit_usd ?? current.monthly_cost_limit_usd,
      max_tokens_per_request: clean.max_tokens_per_request ?? current.max_tokens_per_request,
      enforcement_mode: clean.enforcement_mode ?? current.enforcement_mode,
      updated_at: nowIso(),
    };
    if (!this.isClosed()) {
      this.stmt(
        `INSERT INTO user_quotas (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_user_id) DO UPDATE SET
           daily_request_limit = excluded.daily_request_limit,
           monthly_cost_limit_usd = excluded.monthly_cost_limit_usd,
           max_tokens_per_request = excluded.max_tokens_per_request,
           enforcement_mode = excluded.enforcement_mode,
           updated_at = excluded.updated_at`
      ).run(
        next.owner_user_id,
        next.daily_request_limit,
        next.monthly_cost_limit_usd,
        next.max_tokens_per_request,
        next.enforcement_mode,
        next.updated_at
      );
    }
    return next;
  }

  public listAllUserQuotas(): Array<UserQuotaConfig & { usage: UserQuotaUsageSnapshot; evaluation: UserQuotaEvaluation }> {
    if (this.isClosed()) return [];
    const rows = this.stmt('SELECT owner_user_id FROM user_quotas ORDER BY updated_at DESC LIMIT 100').all() as Array<{
      owner_user_id: string;
    }>;
    return rows.map((r) => {
      const quota = this.getUserQuota(r.owner_user_id);
      const usage = this.getUserQuotaUsageSnapshot(r.owner_user_id);
      const evaluation = evaluateUserQuotaStatus(quota, usage);
      return { ...quota, usage, evaluation };
    });
  }

  public recordUsageLedger(input: {
    owner_user_id: string;
    provider?: string;
    model?: string;
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost_usd?: number;
  }): void {
    if (this.isClosed()) return;
    const owner = String(input.owner_user_id || 'admin').slice(0, 64);
    const id = `usg_${crypto.randomBytes(6).toString('hex')}`;
    const promptTok = Math.max(0, Math.round(Number(input.prompt_tokens || 0)));
    const compTok = Math.max(0, Math.round(Number(input.completion_tokens || 0)));
    const totalTok = Math.max(promptTok + compTok, Math.round(Number(input.total_tokens || 0)));
    const costUsd = Math.max(0, Number(input.cost_usd || 0));

    this.stmt(
      `INSERT INTO usage_ledger
        (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      owner,
      String(input.provider || 'gemini').slice(0, 48),
      String(input.model || '').slice(0, 120),
      promptTok,
      compTok,
      totalTok,
      costUsd,
      nowIso()
    );
  }

  public getUserQuotaUsageSnapshot(ownerUserId: string): UserQuotaUsageSnapshot {
    if (this.isClosed()) {
      return { requests_today: 0, tokens_today: 0, cost_month_usd: 0, requests_month: 0 };
    }
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const now = new Date();
    const dayStartIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const monthStartIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

    const dayRow = this.stmt(
      `SELECT COUNT(*) AS reqs, COALESCE(SUM(total_tokens), 0) AS toks
       FROM usage_ledger
       WHERE owner_user_id = ? AND created_at >= ?`
    ).get(owner, dayStartIso) as { reqs?: number; toks?: number } | undefined;

    const monthRow = this.stmt(
      `SELECT COUNT(*) AS reqs, COALESCE(SUM(cost_usd), 0) AS cost
       FROM usage_ledger
       WHERE owner_user_id = ? AND created_at >= ?`
    ).get(owner, monthStartIso) as { reqs?: number; cost?: number } | undefined;

    return {
      requests_today: Number(dayRow?.reqs || 0),
      tokens_today: Number(dayRow?.toks || 0),
      cost_month_usd: Number(Number(monthRow?.cost || 0).toFixed(6)),
      requests_month: Number(monthRow?.reqs || 0),
    };
  }

  public checkUserQuota(ownerUserId: string): {
    quota: UserQuotaConfig;
    usage: UserQuotaUsageSnapshot;
    evaluation: UserQuotaEvaluation;
  } {
    const quota = this.getUserQuota(ownerUserId);
    const usage = this.getUserQuotaUsageSnapshot(ownerUserId);
    const evaluation = evaluateUserQuotaStatus(quota, usage);
    return { quota, usage, evaluation };
  }

  // ==================== FOCO & FAVORITOS DO HUB DE ESTÚDIOS (PILAR 4) ====================

  public listStudioPreferences(ownerUserId: string): StudioModulePreferenceModel[] {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const rows = this.stmt(
      `SELECT module_id, open_count, is_favorite, last_opened_at
       FROM studio_module_usage
       WHERE owner_user_id = ?
       ORDER BY is_favorite DESC, open_count DESC, last_opened_at DESC`
    ).all(owner) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      module_id: String(r.module_id),
      open_count: Number(r.open_count || 0),
      is_favorite: Boolean(r.is_favorite),
      last_opened_at: String(r.last_opened_at),
    }));
  }

  public recordStudioModuleVisit(ownerUserId: string, moduleId: string): StudioModulePreferenceModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const cleanMod = String(moduleId || '').trim().slice(0, 64);
    const now = nowIso();
    if (!this.isClosed() && cleanMod) {
      this.stmt(
        `INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at)
         VALUES (?, ?, 1, 0, ?)
         ON CONFLICT(owner_user_id, module_id) DO UPDATE SET
           open_count = studio_module_usage.open_count + 1,
           last_opened_at = excluded.last_opened_at`
      ).run(owner, cleanMod, now);
      const row = this.stmt(
        'SELECT module_id, open_count, is_favorite, last_opened_at FROM studio_module_usage WHERE owner_user_id = ? AND module_id = ?'
      ).get(owner, cleanMod) as Record<string, unknown> | undefined;
      if (row) {
        return {
          module_id: String(row.module_id),
          open_count: Number(row.open_count || 1),
          is_favorite: Boolean(row.is_favorite),
          last_opened_at: String(row.last_opened_at || now),
        };
      }
    }
    return { module_id: cleanMod, open_count: 1, is_favorite: false, last_opened_at: now };
  }

  public toggleStudioModuleFavorite(
    ownerUserId: string,
    moduleId: string,
    explicitValue?: boolean
  ): StudioModulePreferenceModel {
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const cleanMod = String(moduleId || '').trim().slice(0, 64);
    const now = nowIso();
    if (!this.isClosed() && cleanMod) {
      const existing = this.stmt(
        'SELECT open_count, is_favorite FROM studio_module_usage WHERE owner_user_id = ? AND module_id = ?'
      ).get(owner, cleanMod) as { open_count?: number; is_favorite?: number } | undefined;
      const nextFav = explicitValue !== undefined ? (explicitValue ? 1 : 0) : existing?.is_favorite ? 0 : 1;
      const openCount = Number(existing?.open_count || 0);
      this.stmt(
        `INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(owner_user_id, module_id) DO UPDATE SET
           is_favorite = excluded.is_favorite`
      ).run(owner, cleanMod, openCount, nextFav, now);
      return {
        module_id: cleanMod,
        open_count: openCount,
        is_favorite: Boolean(nextFav),
        last_opened_at: now,
      };
    }
    return { module_id: cleanMod, open_count: 0, is_favorite: Boolean(explicitValue), last_opened_at: now };
  }
}
