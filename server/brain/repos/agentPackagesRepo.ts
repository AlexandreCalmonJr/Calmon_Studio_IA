/**
 * Repositório de referências de agente (`agent_references`).
 *
 * Cada referência é um Markdown profundo (`references/<slug>.md`) ligado a um
 * agente e, opcionalmente, a uma skill do catálogo. O SQLite é a fonte da
 * verdade; o workspace do dono recebe um espelho somente-leitura.
 *
 * Os limites canônicos ficam em `server/agents/skillPackage.ts` para serem
 * compartilhados com o validador e as rotas HTTP.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import { nowIso } from './repoUtils.ts';
import type { AuditLogAppender } from './vaultRepo.ts';
import {
  MAX_REFERENCES_PER_AGENT,
  MAX_REFERENCE_BYTES,
  normalizeReferencePath,
  sha256Hex,
} from '../../agents/skillPackage.ts';
import { resolveAgentPackageFilePaths } from '../agentWorkspacePaths.ts';
import { deriveAgentWorkspaceSlug } from '../../../frontend-antigo/services/agents/agentCoreEngine.ts';

export type AgentPackageErrorCode =
  | 'invalid_reference_path'
  | 'reference_too_large'
  | 'too_many_references'
  | 'reference_not_found';

export class AgentPackageError extends Error {
  public readonly code: AgentPackageErrorCode;

  constructor(code: AgentPackageErrorCode, message: string) {
    super(message);
    this.name = 'AgentPackageError';
    this.code = code;
  }
}

/** 'blueprint' = veio do blueprint do agente; 'user' = editado ou criado pelo usuário. */
export type AgentReferenceOrigin = 'blueprint' | 'user';

export interface AgentReferenceRecord {
  id: string;
  owner_user_id: string;
  agent_role: string;
  skill_slug: string;
  path: string;
  title: string;
  when_to_load: string;
  content_markdown: string;
  content_hash: string;
  size_bytes: number;
  origin: AgentReferenceOrigin;
  created_at: string;
  updated_at: string;
}

export interface AgentReferenceInput {
  path: string;
  title?: string;
  when_to_load?: string;
  content_markdown: string;
  skill_slug?: string;
  /** Padrão 'user': só semeadura e restauração marcam 'blueprint'. */
  origin?: AgentReferenceOrigin;
}

export interface AgentPackagesRepoDeps {
  workspacesDir: string;
  findAgentCore: (ownerUserId: string, agentRole: string) => { workspace_slug?: string } | null;
  appendAuditLog: AuditLogAppender;
}

type ReferenceRow = Record<string, unknown>;

export class AgentPackagesRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly deps: AgentPackagesRepoDeps;

  constructor(db: DatabaseSync, deps: AgentPackagesRepoDeps) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.deps = deps;
  }

  private hydrate(row: ReferenceRow): AgentReferenceRecord {
    return {
      id: String(row.id),
      owner_user_id: String(row.owner_user_id),
      agent_role: String(row.agent_role),
      skill_slug: String(row.skill_slug || ''),
      path: String(row.path),
      title: String(row.title || ''),
      when_to_load: String(row.when_to_load || ''),
      content_markdown: String(row.content_markdown || ''),
      content_hash: String(row.content_hash || ''),
      size_bytes: Number(row.size_bytes) || 0,
      origin: row.origin === 'blueprint' ? 'blueprint' : 'user',
      created_at: String(row.created_at || ''),
      updated_at: String(row.updated_at || ''),
    };
  }

  public listReferences(ownerUserId: string, agentRole: string): AgentReferenceRecord[] {
    const rows = this.stmt(
      `SELECT * FROM agent_references
       WHERE owner_user_id = ? AND agent_role = ?
       ORDER BY path ASC`
    ).all(ownerUserId, agentRole) as ReferenceRow[];
    return rows.map((row) => this.hydrate(row));
  }

  public getReference(
    ownerUserId: string,
    agentRole: string,
    referencePath: string
  ): AgentReferenceRecord | null {
    const normalized = normalizeReferencePath(referencePath);
    if (!normalized) return null;
    const row = this.stmt(
      'SELECT * FROM agent_references WHERE owner_user_id = ? AND agent_role = ? AND path = ?'
    ).get(ownerUserId, agentRole, normalized) as ReferenceRow | undefined;
    return row ? this.hydrate(row) : null;
  }

  public countReferences(ownerUserId: string, agentRole: string): number {
    const row = this.stmt(
      'SELECT COUNT(*) AS total FROM agent_references WHERE owner_user_id = ? AND agent_role = ?'
    ).get(ownerUserId, agentRole) as { total?: number } | undefined;
    return Number(row?.total) || 0;
  }

  public totalBytes(ownerUserId: string, agentRole: string): number {
    const row = this.stmt(
      'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM agent_references WHERE owner_user_id = ? AND agent_role = ?'
    ).get(ownerUserId, agentRole) as { total?: number } | undefined;
    return Number(row?.total) || 0;
  }

  public upsertReference(
    ownerUserId: string,
    agentRole: string,
    input: AgentReferenceInput
  ): AgentReferenceRecord {
    const normalized = this.requirePath(input.path);
    const content = String(input.content_markdown ?? '');
    const sizeBytes = Buffer.byteLength(content, 'utf8');
    if (sizeBytes > MAX_REFERENCE_BYTES) {
      throw new AgentPackageError(
        'reference_too_large',
        `Referência excede ${Math.round(MAX_REFERENCE_BYTES / 1024)} KB.`
      );
    }

    const existing = this.getReference(ownerUserId, agentRole, normalized);
    if (!existing && this.countReferences(ownerUserId, agentRole) >= MAX_REFERENCES_PER_AGENT) {
      throw new AgentPackageError(
        'too_many_references',
        `Limite de ${MAX_REFERENCES_PER_AGENT} referências por agente atingido.`
      );
    }

    const now = nowIso();
    const id = existing?.id || `ref_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const hash = `sha256:${sha256Hex(content)}`;
    const title = String(input.title ?? existing?.title ?? '').slice(0, 200);
    const whenToLoad = String(input.when_to_load ?? existing?.when_to_load ?? '').slice(0, 500);
    const skillSlug = String(input.skill_slug ?? existing?.skill_slug ?? '').slice(0, 64);
    const origin: AgentReferenceOrigin = input.origin === 'blueprint' ? 'blueprint' : 'user';

    this.stmt(
      `INSERT INTO agent_references (
        id, owner_user_id, agent_role, skill_slug, path, title, when_to_load,
        content_markdown, content_hash, size_bytes, origin, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_user_id, agent_role, path) DO UPDATE SET
        skill_slug = excluded.skill_slug,
        title = excluded.title,
        when_to_load = excluded.when_to_load,
        content_markdown = excluded.content_markdown,
        content_hash = excluded.content_hash,
        size_bytes = excluded.size_bytes,
        origin = excluded.origin,
        updated_at = excluded.updated_at`
    ).run(
      id,
      ownerUserId,
      agentRole,
      skillSlug,
      normalized,
      title,
      whenToLoad,
      content,
      hash,
      sizeBytes,
      origin,
      existing?.created_at || now,
      now
    );

    this.deps.appendAuditLog({
      action: existing ? 'agent_reference.updated' : 'agent_reference.created',
      actor: ownerUserId,
      resource: `${agentRole}:${normalized}`,
      detail: `hash=${hash} bytes=${sizeBytes}`,
    });

    this.syncReferenceFiles(ownerUserId, agentRole);
    return this.getReference(ownerUserId, agentRole, normalized) as AgentReferenceRecord;
  }

  public deleteReference(ownerUserId: string, agentRole: string, referencePath: string): boolean {
    const normalized = normalizeReferencePath(referencePath);
    if (!normalized) return false;
    const info = this.stmt(
      'DELETE FROM agent_references WHERE owner_user_id = ? AND agent_role = ? AND path = ?'
    ).run(ownerUserId, agentRole, normalized);
    const removed = Number(info.changes) > 0;
    if (removed) {
      this.deps.appendAuditLog({
        action: 'agent_reference.deleted',
        actor: ownerUserId,
        resource: `${agentRole}:${normalized}`,
      });
      this.syncReferenceFiles(ownerUserId, agentRole);
    }
    return removed;
  }

  public deleteAllReferences(ownerUserId: string, agentRole: string): number {
    const info = this.stmt(
      'DELETE FROM agent_references WHERE owner_user_id = ? AND agent_role = ?'
    ).run(ownerUserId, agentRole);
    const removed = Number(info.changes) || 0;
    if (removed > 0) {
      this.syncReferenceFiles(ownerUserId, agentRole);
    }
    return removed;
  }

  /**
   * Substitui todas as referências do agente em uma transação.
   * Usado por importação de pacote e semeadura de blueprint.
   */
  public replaceReferences(
    ownerUserId: string,
    agentRole: string,
    inputs: AgentReferenceInput[]
  ): AgentReferenceRecord[] {
    const normalizedInputs = inputs.map((input) => ({
      ...input,
      path: this.requirePath(input.path),
    }));

    if (normalizedInputs.length > MAX_REFERENCES_PER_AGENT) {
      throw new AgentPackageError(
        'too_many_references',
        `Limite de ${MAX_REFERENCES_PER_AGENT} referências por agente atingido.`
      );
    }

    for (const input of normalizedInputs) {
      const size = Buffer.byteLength(String(input.content_markdown ?? ''), 'utf8');
      if (size > MAX_REFERENCE_BYTES) {
        throw new AgentPackageError(
          'reference_too_large',
          `Referência ${input.path} excede ${Math.round(MAX_REFERENCE_BYTES / 1024)} KB.`
        );
      }
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.stmt('DELETE FROM agent_references WHERE owner_user_id = ? AND agent_role = ?').run(
        ownerUserId,
        agentRole
      );
      for (const input of normalizedInputs) {
        const content = String(input.content_markdown ?? '');
        const now = nowIso();
        this.stmt(
          `INSERT INTO agent_references (
            id, owner_user_id, agent_role, skill_slug, path, title, when_to_load,
            content_markdown, content_hash, size_bytes, origin, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `ref_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
          ownerUserId,
          agentRole,
          String(input.skill_slug ?? '').slice(0, 64),
          input.path,
          String(input.title ?? '').slice(0, 200),
          String(input.when_to_load ?? '').slice(0, 500),
          content,
          `sha256:${sha256Hex(content)}`,
          Buffer.byteLength(content, 'utf8'),
          input.origin === 'user' ? 'user' : 'blueprint',
          now,
          now
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // já revertido
      }
      throw err;
    }

    this.deps.appendAuditLog({
      action: 'agent_reference.replaced',
      actor: ownerUserId,
      resource: agentRole,
      detail: `total=${normalizedInputs.length}`,
    });
    this.syncReferenceFiles(ownerUserId, agentRole);
    return this.listReferences(ownerUserId, agentRole);
  }

  /** Espelha as referências no workspace do dono (best-effort). */
  public syncReferenceFiles(ownerUserId: string, agentRole: string): void {
    try {
      const core = this.deps.findAgentCore(ownerUserId, agentRole);
      if (!core) return;
      const slug = core.workspace_slug || deriveAgentWorkspaceSlug(agentRole);
      const paths = resolveAgentPackageFilePaths(this.deps.workspacesDir, ownerUserId, slug);
      fs.mkdirSync(paths.referencesDir, { recursive: true });

      const references = this.listReferences(ownerUserId, agentRole);
      const keep = new Set(references.map((ref) => path.basename(ref.path)));
      for (const file of fs.readdirSync(paths.referencesDir)) {
        if (!file.endsWith('.md')) continue;
        if (!keep.has(file)) {
          fs.rmSync(path.join(paths.referencesDir, file), { force: true });
        }
      }
      for (const ref of references) {
        fs.writeFileSync(path.join(paths.referencesDir, path.basename(ref.path)), ref.content_markdown, 'utf8');
      }
    } catch {
      // Espelho é best-effort: SQLite permanece canônico.
    }
  }

  private requirePath(raw: string): string {
    const normalized = normalizeReferencePath(raw);
    if (!normalized) {
      throw new AgentPackageError(
        'invalid_reference_path',
        'Caminho inválido: use references/<slug>.md com minúsculas, números, ponto, hífen ou sublinhado.'
      );
    }
    return normalized;
  }
}
