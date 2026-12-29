/**
 * Repositório SQLite para transferência e manutenção do Cérebro.
 *
 * Cobre sincronização de agentes/skills/fluxos/conhecimento, exportação e
 * importação de `.calmon-pack`, backups consistentes (`VACUUM INTO`) e
 * leitura da trilha de auditoria. Extraído de `sqliteBrainStore.ts`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  validatecalmonBrainPack,
  type BrainConnectionProfile,
  type calmonBrainPack,
} from '../../../frontend-antigo/services/brain/brainArchitectureEngine.ts';
import type { AuditLogModel, BrainBackupRecord, BrainIdentityModel } from '../models.ts';
import { vacuumIntoAsync } from '../sqliteAsyncWorker.ts';
import { nowIso, safeJsonParse } from './repoUtils.ts';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import type { AuditLogAppender } from './vaultRepo.ts';

export interface BrainTransferRepositoryDeps {
  dbPath: string;
  backupsDir: string;
  appendAuditLog: AuditLogAppender;
  invalidateDiagnosticsCache: () => void;
  getActiveBrainProfile: () => BrainConnectionProfile;
  getIdentity: () => BrainIdentityModel;
}

export class BrainTransferRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly deps: BrainTransferRepositoryDeps;

  constructor(db: DatabaseSync, deps: BrainTransferRepositoryDeps) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.deps = deps;
  }

  private appendAuditLog(entry: Parameters<AuditLogAppender>[0]): void {
    this.deps.appendAuditLog(entry);
  }

  private invalidateDiagnosticsCache(): void {
    this.deps.invalidateDiagnosticsCache();
  }

  private getActiveBrainProfile(): BrainConnectionProfile {
    return this.deps.getActiveBrainProfile();
  }

  private getIdentity(): BrainIdentityModel {
    return this.deps.getIdentity();
  }

  // ==================== SINCRONIZAÇÃO DE AGENTES, SKILLS, FLUXOS E CONHECIMENTO ====================
  public syncWorkspaceSnapshot(snapshot: {
    agents: Array<{
      role: string;
      name: string;
      handle: string;
      description?: string;
      mission?: string;
      system_prompt: string;
      preferred_model?: string;
      autonomy_level?: string;
      is_custom?: boolean;
      installed_skills?: string[];
      version?: number;
      updated_at?: string;
    }>;
    skills: Array<{
      id: string;
      name: string;
      origin?: string;
      domain?: string;
      description: string;
      instructions?: string;
      is_approved?: boolean;
      assigned_agents?: string[];
      updated_at?: string;
    }>;
    workflows: Array<{
      id: string;
      title: string;
      description?: string;
      schedule_cron?: string | null;
      schedule_enabled?: boolean;
      nodes?: unknown[];
      edges?: unknown[];
      updated_at?: string;
    }>;
    knowledge: Array<{
      name: string;
      category?: string;
      file_type?: string;
      content: string;
      chunks?: number;
      size_bytes?: number;
      indexed_at?: string;
    }>;
  }): void {
    const now = nowIso();
    const upsertAgent = this.stmt(
      `INSERT INTO agents
        (role, name, handle, description, system_prompt, preferred_model, autonomy_level, is_custom, installed_skills_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(role) DO UPDATE SET
        name = excluded.name,
        handle = excluded.handle,
        description = excluded.description,
        system_prompt = excluded.system_prompt,
        preferred_model = excluded.preferred_model,
        autonomy_level = excluded.autonomy_level,
        is_custom = excluded.is_custom,
        installed_skills_json = excluded.installed_skills_json,
        version = excluded.version,
        updated_at = excluded.updated_at`
    );

    const upsertSkill = this.stmt(
      `INSERT INTO skills
        (id, name, origin, domain, description, instructions, is_approved, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        origin = excluded.origin,
        domain = excluded.domain,
        description = excluded.description,
        instructions = excluded.instructions,
        is_approved = excluded.is_approved,
        updated_at = excluded.updated_at`
    );

    const insertLink = this.stmt(
      `INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?, ?, ?)`
    );

    const upsertWorkflow = this.stmt(
      `INSERT INTO workflows
        (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        description = excluded.description,
        schedule_cron = excluded.schedule_cron,
        schedule_enabled = excluded.schedule_enabled,
        nodes_json = excluded.nodes_json,
        edges_json = excluded.edges_json,
        updated_at = excluded.updated_at`
    );

    const upsertDoc = this.stmt(
      `INSERT INTO knowledge_documents
        (name, category, file_type, content, chunks, size_bytes, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
        category = excluded.category,
        file_type = excluded.file_type,
        content = excluded.content,
        chunks = excluded.chunks,
        size_bytes = excluded.size_bytes,
        indexed_at = excluded.indexed_at`
    );

    this.db.exec('BEGIN');
    try {
      const validRoles = new Set<string>();
      for (const a of snapshot.agents) {
        if (!a?.role) continue;
        validRoles.add(a.role);
        upsertAgent.run(
          a.role,
          a.name || a.role,
          a.handle || `@${a.role}`,
          a.description || '',
          a.system_prompt || '',
          a.preferred_model || 'gemini-2.5-flash',
          a.autonomy_level || 'confirm',
          a.is_custom ? 1 : 0,
          JSON.stringify(Array.isArray(a.installed_skills) ? a.installed_skills : []),
          Number(a.version || 1),
          a.updated_at || now
        );
      }

      for (const s of snapshot.skills) {
        if (!s?.id) continue;
        upsertSkill.run(
          s.id,
          s.name || s.id,
          s.origin || 'system',
          s.domain || 'geral',
          s.description || '',
          s.instructions || '',
          s.is_approved === false ? 0 : 1,
          s.updated_at || now
        );
        if (Array.isArray(s.assigned_agents)) {
          for (const agentRole of s.assigned_agents) {
            if (validRoles.has(agentRole)) {
              insertLink.run(agentRole, s.id, now);
            }
          }
        }
      }

      for (const w of snapshot.workflows) {
        if (!w?.id) continue;
        upsertWorkflow.run(
          w.id,
          w.title || 'Fluxo',
          w.description || '',
          w.schedule_cron || null,
          w.schedule_enabled ? 1 : 0,
          JSON.stringify(Array.isArray(w.nodes) ? w.nodes : []),
          JSON.stringify(Array.isArray(w.edges) ? w.edges : []),
          w.updated_at || now
        );
      }

      for (const k of snapshot.knowledge) {
        if (!k?.name) continue;
        const content = String(k.content || '');
        upsertDoc.run(
          k.name,
          k.category || 'geral',
          k.file_type || 'md',
          content,
          Number(k.chunks || Math.max(1, Math.ceil(content.length / 650))),
          Number(k.size_bytes || Buffer.byteLength(content, 'utf8')),
          k.indexed_at || now
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ==================== EXPORTAÇÃO & IMPORTAÇÃO .calmon-pack ====================
  public listKnowledgeDocuments(
    limit = 50,
    offset = 0,
  ): Array<{
    name: string;
    category: string;
    file_type: string;
    chunks: number;
    size_bytes: number;
    indexed_at: string;
  }> {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    return this.stmt(
      `SELECT name, category, file_type, chunks, size_bytes, indexed_at
       FROM knowledge_documents
       ORDER BY indexed_at DESC
       LIMIT ? OFFSET ?`,
    ).all(safeLimit, safeOffset) as Array<{
      name: string;
      category: string;
      file_type: string;
      chunks: number;
      size_bytes: number;
      indexed_at: string;
    }>;
  }

  public exportcalmonPack(): calmonBrainPack {
    const active = this.getActiveBrainProfile();
    const identity = this.getIdentity();

    const agentsRows = this.stmt(
      'SELECT role, name, handle, description, system_prompt, installed_skills_json, is_custom FROM agents ORDER BY is_custom DESC, name ASC LIMIT 500',
    ).all() as Array<Record<string, any>>;
    const skillsRows = this.stmt(
      'SELECT id, name, description, domain, instructions FROM skills ORDER BY updated_at DESC LIMIT 500',
    ).all() as Array<Record<string, any>>;
    const linkRows = this.stmt('SELECT agent_role, skill_id FROM agent_skills LIMIT 2000').all() as Array<{
      agent_role: string;
      skill_id: string;
    }>;
    const workflowRows = this.stmt(
      'SELECT id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json FROM workflows ORDER BY updated_at DESC LIMIT 500',
    ).all() as Array<Record<string, any>>;
    const docRows = this.stmt(
      'SELECT name, category, content, file_type FROM knowledge_documents ORDER BY indexed_at DESC LIMIT 500',
    ).all() as Array<Record<string, any>>;

    const linksBySkill = new Map<string, string[]>();
    for (const l of linkRows) {
      const list = linksBySkill.get(l.skill_id) || [];
      list.push(l.agent_role);
      linksBySkill.set(l.skill_id, list);
    }

    return {
      schemaVersion: '1.0',
      format: 'calmon-brain-pack',
      exportedAt: nowIso(),
      sourceBrain: {
        name: active?.name || identity.name,
        mode: active?.mode || identity.mode,
        databaseEngine: active?.databaseEngine || identity.database_engine,
        version: '3.8.0-dual',
      },
      agents: agentsRows.map((a) => ({
        role: String(a.role),
        name: String(a.name),
        handle: String(a.handle),
        description: String(a.description || ''),
        system_prompt: String(a.system_prompt || ''),
        installed_skills: safeJsonParse<string[]>(a.installed_skills_json, []),
        is_custom: Boolean(a.is_custom),
      })),
      skills: skillsRows.map((s) => ({
        id: String(s.id),
        name: String(s.name),
        description: String(s.description || ''),
        domain: String(s.domain || 'geral'),
        instructions: String(s.instructions || ''),
        assigned_agents: linksBySkill.get(String(s.id)) || [],
      })),
      workflows: workflowRows.map((w) => ({
        id: String(w.id),
        title: String(w.title),
        description: String(w.description || ''),
        schedule_cron: w.schedule_cron ? String(w.schedule_cron) : '0 8 * * *',
        schedule_enabled: Boolean(w.schedule_enabled),
        nodes: safeJsonParse<unknown[]>(w.nodes_json, []),
        edges: safeJsonParse<unknown[]>(w.edges_json, []),
      })),
      knowledge: docRows.map((k) => ({
        name: String(k.name),
        category: String(k.category || 'geral'),
        content: String(k.content || ''),
        file_type: String(k.file_type || 'md'),
      })),
    };
  }

  public importcalmonPack(rawPack: unknown): {
    pack: calmonBrainPack;
    imported: { agents: number; skills: number; workflows: number; knowledge: number };
  } {
    const check = validatecalmonBrainPack(rawPack);
    if (!check.valid || !check.pack) {
      throw new Error(check.error || 'Pacote .calmon-pack inválido.');
    }

    const pack = check.pack;
    const now = nowIso();
    let agentsCount = 0;
    let skillsCount = 0;
    let workflowsCount = 0;
    let knowledgeCount = 0;

    const hasAgent = this.stmt('SELECT 1 FROM agents WHERE role = ?');
    const insertAgent = this.stmt(
      `INSERT INTO agents
        (role, name, handle, description, system_prompt, preferred_model, autonomy_level, is_custom, installed_skills_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, 'gemini-2.5-flash', 'confirm', 1, ?, 1, ?)`
    );

    const hasSkill = this.stmt('SELECT 1 FROM skills WHERE lower(name) = lower(?)');
    const insertSkill = this.stmt(
      `INSERT INTO skills (id, name, origin, domain, description, instructions, is_approved, updated_at)
       VALUES (?, ?, 'custom', ?, ?, ?, 1, ?)`
    );

    const insertLink = this.stmt(
      `INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?, ?, ?)`
    );

    const hasWorkflow = this.stmt('SELECT 1 FROM workflows WHERE lower(title) = lower(?)');
    const insertWorkflow = this.stmt(
      `INSERT INTO workflows (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const hasDoc = this.stmt('SELECT 1 FROM knowledge_documents WHERE name = ?');
    const insertDoc = this.stmt(
      `INSERT INTO knowledge_documents (name, category, file_type, content, chunks, size_bytes, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    this.db.exec('BEGIN');
    try {
      for (const a of pack.agents) {
        if (!hasAgent.get(a.role)) {
          insertAgent.run(
            a.role,
            a.name,
            a.handle || `@${a.role}`,
            a.description || 'Agente migrado via .calmon-pack.',
            a.system_prompt || 'Responda sempre em português do Brasil.',
            JSON.stringify(a.installed_skills || []),
            now
          );
          agentsCount += 1;
        }
      }

      for (const s of pack.skills) {
        if (!hasSkill.get(s.name)) {
          const skillId = s.id || `skill_pack_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
          insertSkill.run(
            skillId,
            s.name,
            s.domain || 'geral',
            s.description || 'Habilidade migrada via .calmon-pack.',
            s.instructions || '',
            now
          );
          for (const agentRole of s.assigned_agents || []) {
            if (hasAgent.get(agentRole)) {
              insertLink.run(agentRole, skillId, now);
            }
          }
          skillsCount += 1;
        }
      }

      for (const w of pack.workflows) {
        if (!hasWorkflow.get(w.title)) {
          const wfId = w.id || `wf_pack_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
          insertWorkflow.run(
            wfId,
            w.title,
            w.description || 'Fluxo migrado via .calmon-pack.',
            w.schedule_cron || '0 8 * * *',
            w.schedule_enabled ? 1 : 0,
            JSON.stringify(w.nodes || []),
            JSON.stringify(w.edges || []),
            now
          );
          workflowsCount += 1;
        }
      }

      for (const k of pack.knowledge) {
        if (!hasDoc.get(k.name)) {
          insertDoc.run(
            k.name,
            k.category || 'geral',
            k.file_type || 'md',
            k.content,
            Math.max(1, Math.ceil(k.content.length / 650)),
            Buffer.byteLength(k.content, 'utf8'),
            now
          );
          knowledgeCount += 1;
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.appendAuditLog({
      action: 'brain.pack.imported',
      actor: 'admin',
      resource: pack.sourceBrain.name,
      detail: `+${agentsCount} agentes, +${skillsCount} skills, +${workflowsCount} fluxos, +${knowledgeCount} docs`,
    });

    return {
      pack,
      imported: {
        agents: agentsCount,
        skills: skillsCount,
        workflows: workflowsCount,
        knowledge: knowledgeCount,
      },
    };
  }

  // ==================== BACKUPS REAIS DO SQLITE ====================
  public createSqliteBackup(): BrainBackupRecord {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `brain-backup-${stamp}.db`;
    const targetPath = path.join(this.deps.backupsDir, filename);

    // Garante flush consistente do WAL antes da cópia/snapshot
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    // Usa VACUUM INTO para gerar snapshot limpo e consistente mesmo com leitores ativos
    const escapedTarget = targetPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escapedTarget}'`);

    const size_bytes = fs.statSync(targetPath).size;
    const created_at = nowIso();

    this.appendAuditLog({
      action: 'brain.sqlite.backup',
      actor: 'admin',
      resource: filename,
      detail: `Snapshot SQLite gerado (${size_bytes} bytes)`,
    });

    this.invalidateDiagnosticsCache();
    return {
      filename,
      path: targetPath,
      size_bytes,
      created_at,
    };
  }

  /**
   * Non-blocking consistent backup executed via worker_threads (VACUUM INTO).
   */
  public async createSqliteBackupAsync(): Promise<BrainBackupRecord> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `brain-backup-${stamp}.db`;
    const targetPath = path.join(this.deps.backupsDir, filename);

    await vacuumIntoAsync(this.deps.dbPath, targetPath);

    const size_bytes = fs.statSync(targetPath).size;
    const created_at = nowIso();

    this.appendAuditLog({
      action: 'brain.sqlite.backup',
      actor: 'admin',
      resource: filename,
      detail: `Snapshot SQLite assíncrono gerado (${size_bytes} bytes)`,
    });
    this.invalidateDiagnosticsCache();

    return {
      filename,
      path: targetPath,
      size_bytes,
      created_at,
    };
  }

  public listBackups(): BrainBackupRecord[] {
    if (!fs.existsSync(this.deps.backupsDir)) return [];
    const entries = fs
      .readdirSync(this.deps.backupsDir)
      .filter((name) => name.endsWith('.db'))
      .map((filename) => {
        const full = path.join(this.deps.backupsDir, filename);
        const stat = fs.statSync(full);
        return {
          filename,
          path: full,
          size_bytes: stat.size,
          created_at: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return entries.slice(0, 20);
  }

  public listAuditLogs(limit = 30, offset = 0): AuditLogModel[] {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 30));
    const safeOffset = Math.max(0, Number(offset) || 0);
    return this.stmt(
      'SELECT id, action, actor, resource, detail, created_at FROM audit_logs ORDER BY created_at DESC LIMIT ? OFFSET ?',
    ).all(safeLimit, safeOffset) as unknown as AuditLogModel[];
  }

  public countAuditLogs(): number {
    const row = this.stmt('SELECT COUNT(*) AS total FROM audit_logs').get() as { total: number } | undefined;
    return Number(row?.total || 0);
  }

}
