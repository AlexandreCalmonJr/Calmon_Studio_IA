/**
 * Repositório SQLite para núcleos individuais de agentes (`agent_cores`) e sincronização de SOUL.md / MEMORY.md.
 */
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import {
  buildDefaultAgentCore,
  deriveAgentWorkspaceSlug,
  normalizeAgentRoleSlug,
  sanitizeAgentCorePatch,
  type AgentCoreConfig,
  type AgentCorePatch,
  type AgentCoreSeedMeta,
} from '../../../frontend-antigo/services/agents/agentCoreEngine.ts';
import { resolveAgentPackageFilePaths } from '../agentWorkspacePaths.ts';
import { computeAgentPackageHash } from '../agentPackageHash.ts';
import { nowIso, safeJsonParse } from './repoUtils.ts';
import type { AuditLogAppender } from './vaultRepo.ts';

export class AgentsRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly workspacesDir: string;
  private readonly appendAuditLog: AuditLogAppender;

  constructor(db: DatabaseSync, workspacesDir: string, appendAuditLog: AuditLogAppender) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.workspacesDir = workspacesDir;
    this.appendAuditLog = appendAuditLog;
  }

  private hydrateAgentCoreRow(row: Record<string, unknown>): AgentCoreConfig {
    return {
      agent_role: String(row.agent_role),
      workspace_slug: String(row.workspace_slug || deriveAgentWorkspaceSlug(String(row.agent_role))),
      orchestration_mode: String(row.orchestration_mode || 'plan_execute_verify') as AgentCoreConfig['orchestration_mode'],
      max_steps: Number(row.max_steps) || 8,
      max_delegation_depth: Number(row.max_delegation_depth) || 2,
      primary_provider: String(row.primary_provider || 'gemini'),
      primary_model: String(row.primary_model || 'gemini-2.5-flash'),
      fallback_provider: String(row.fallback_provider || 'openai'),
      fallback_model: String(row.fallback_model || 'gpt-4.1-mini'),
      autonomy_policy: String(row.autonomy_policy || 'auto_safe') as AgentCoreConfig['autonomy_policy'],
      daily_budget_usd: Number.isFinite(Number(row.daily_budget_usd)) ? Number(row.daily_budget_usd) : 5,
      allowed_mcp_servers: safeJsonParse<string[]>(
        typeof row.allowed_mcp_servers_json === 'string' ? row.allowed_mcp_servers_json : null,
        ['mcp_local_workspace']
      ),
      soul_markdown: String(row.soul_markdown || ''),
      memory_markdown: String(row.memory_markdown || ''),
      skill_markdown: String(row.skill_markdown || ''),
      blueprint_id: row.blueprint_id ? String(row.blueprint_id) : null,
      blueprint_version: Number(row.blueprint_version) || 0,
      package_hash: row.package_hash ? String(row.package_hash) : null,
      customized_at: row.customized_at ? String(row.customized_at) : null,
      cron_schedule: row.cron_schedule ? String(row.cron_schedule) : null,
      pack_id: row.pack_id ? String(row.pack_id) : null,
      status: (row.status === 'paused' ? 'paused' : 'active') as AgentCoreConfig['status'],
      updated_at: String(row.updated_at || nowIso()),
    };
  }

  private syncAgentCoreWorkspaceFiles(ownerUserId: string, core: AgentCoreConfig): void {
    try {
      const safeSlug = core.workspace_slug || deriveAgentWorkspaceSlug(core.agent_role);
      const paths = resolveAgentPackageFilePaths(this.workspacesDir, ownerUserId, safeSlug);
      fs.mkdirSync(paths.dir, { recursive: true });
      fs.writeFileSync(paths.soulPath, core.soul_markdown || '', 'utf8');
      fs.writeFileSync(paths.memoryPath, core.memory_markdown || '', 'utf8');
      fs.writeFileSync(paths.skillPath, core.skill_markdown || '', 'utf8');
    } catch {
      // Non-fatal: SQLite remains source of truth even if filesystem sync is restricted
    }
  }

  public listAgentCores(ownerUserId: string): AgentCoreConfig[] {
    const rows = this.stmt(
        `SELECT * FROM agent_cores
         WHERE owner_user_id = ?
         ORDER BY updated_at DESC`
      )
      .all(ownerUserId) as Array<Record<string, unknown>>;

    return rows.map((row) => this.hydrateAgentCoreRow(row));
  }

  public getAgentCore(
    ownerUserId: string,
    agentRole: string,
    seedMeta?: AgentCoreSeedMeta
  ): AgentCoreConfig {
    const existing = this.findAgentCore(ownerUserId, agentRole);
    if (existing) return existing;

    const safeRole = normalizeAgentRoleSlug(agentRole);
    const seeded = buildDefaultAgentCore(safeRole, seedMeta, nowIso());
    this.saveAgentCoreRecord(ownerUserId, seeded);
    return seeded;
  }

  /** Lê o núcleo sem semear um registro novo. Retorna `null` quando ausente. */
  public findAgentCore(ownerUserId: string, agentRole: string): AgentCoreConfig | null {
    const safeRole = normalizeAgentRoleSlug(agentRole);
    const row = this.stmt('SELECT * FROM agent_cores WHERE owner_user_id = ? AND agent_role = ?')
      .get(ownerUserId, safeRole) as Record<string, unknown> | undefined;
    return row ? this.hydrateAgentCoreRow(row) : null;
  }

  /** Limpa a marca de customização (usado ao restaurar o blueprint). */
  public clearPackageCustomized(ownerUserId: string, agentRole: string): boolean {
    const safeRole = normalizeAgentRoleSlug(agentRole);
    const info = this.stmt(
      'UPDATE agent_cores SET customized_at = NULL, updated_at = ? WHERE owner_user_id = ? AND agent_role = ?'
    ).run(nowIso(), ownerUserId, safeRole);
    return Number(info.changes) > 0;
  }

  /**
   * Marca o pacote como customizado pelo usuário sem alterar o conteúdo.
   * Usado na semeadura para blindar núcleos antigos que já tinham persona própria.
   */
  public markPackageCustomized(ownerUserId: string, agentRole: string, at: string = nowIso()): boolean {
    const safeRole = normalizeAgentRoleSlug(agentRole);
    const info = this.stmt(
      'UPDATE agent_cores SET customized_at = ?, updated_at = ? WHERE owner_user_id = ? AND agent_role = ? AND customized_at IS NULL'
    ).run(at, at, ownerUserId, safeRole);
    return Number(info.changes) > 0;
  }

  /** Reescreve SOUL.md, MEMORY.md e SKILL.md do agente no workspace do dono. */
  public syncAgentPackageFiles(ownerUserId: string, agentRole: string): void {
    const core = this.findAgentCore(ownerUserId, agentRole);
    if (!core) return;
    this.syncAgentCoreWorkspaceFiles(ownerUserId, core);
  }

  private saveAgentCoreRecord(ownerUserId: string, core: AgentCoreConfig): void {
    const packageHash = computeAgentPackageHash(core);
    this.stmt(
        `INSERT INTO agent_cores (
          owner_user_id, agent_role, workspace_slug, orchestration_mode,
          max_steps, max_delegation_depth, primary_provider, primary_model,
          fallback_provider, fallback_model, autonomy_policy, daily_budget_usd,
          allowed_mcp_servers_json, soul_markdown, memory_markdown, skill_markdown,
          blueprint_id, blueprint_version, package_hash, customized_at,
          cron_schedule, pack_id, status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_user_id, agent_role) DO UPDATE SET
          workspace_slug = excluded.workspace_slug,
          orchestration_mode = excluded.orchestration_mode,
          max_steps = excluded.max_steps,
          max_delegation_depth = excluded.max_delegation_depth,
          primary_provider = excluded.primary_provider,
          primary_model = excluded.primary_model,
          fallback_provider = excluded.fallback_provider,
          fallback_model = excluded.fallback_model,
          autonomy_policy = excluded.autonomy_policy,
          daily_budget_usd = excluded.daily_budget_usd,
          allowed_mcp_servers_json = excluded.allowed_mcp_servers_json,
          soul_markdown = excluded.soul_markdown,
          memory_markdown = excluded.memory_markdown,
          skill_markdown = excluded.skill_markdown,
          blueprint_id = excluded.blueprint_id,
          blueprint_version = excluded.blueprint_version,
          package_hash = excluded.package_hash,
          customized_at = excluded.customized_at,
          cron_schedule = excluded.cron_schedule,
          pack_id = excluded.pack_id,
          status = excluded.status,
          updated_at = excluded.updated_at`
      )
      .run(
        ownerUserId,
        core.agent_role,
        core.workspace_slug,
        core.orchestration_mode,
        core.max_steps,
        core.max_delegation_depth,
        core.primary_provider,
        core.primary_model,
        core.fallback_provider,
        core.fallback_model,
        core.autonomy_policy,
        core.daily_budget_usd,
        JSON.stringify(core.allowed_mcp_servers),
        core.soul_markdown,
        core.memory_markdown,
        core.skill_markdown,
        core.blueprint_id,
        core.blueprint_version,
        packageHash,
        core.customized_at,
        core.cron_schedule,
        core.pack_id,
        core.status,
        core.updated_at
      );

    this.syncAgentCoreWorkspaceFiles(ownerUserId, core);
    core.package_hash = packageHash;
  }

  public upsertAgentCore(
    ownerUserId: string,
    agentRole: string,
    patch: AgentCorePatch,
    seedMeta?: AgentCoreSeedMeta,
    options?: { markCustomized?: boolean }
  ): AgentCoreConfig {
    const current = this.getAgentCore(ownerUserId, agentRole, seedMeta);
    const merged = sanitizeAgentCorePatch(current, patch, nowIso());

    const packageChanged =
      merged.soul_markdown !== current.soul_markdown ||
      merged.memory_markdown !== current.memory_markdown ||
      merged.skill_markdown !== current.skill_markdown;
    // Semeadura de blueprint não conta como customização do usuário.
    if (packageChanged && options?.markCustomized !== false) {
      merged.customized_at = nowIso();
    }

    this.saveAgentCoreRecord(ownerUserId, merged);

    this.appendAuditLog({
      action: 'agent_core.updated',
      actor: ownerUserId,
      resource: merged.agent_role,
      detail: `Núcleo atualizado (${merged.orchestration_mode}, ${merged.primary_provider}/${merged.primary_model}, max_steps=${merged.max_steps}).`,
    });

    return merged;
  }

  public deleteAgentCore(ownerUserId: string, agentRole: string): boolean {
    const safeRole = normalizeAgentRoleSlug(agentRole);
    this.stmt('DELETE FROM agent_cores WHERE owner_user_id = ? AND agent_role = ?')
      .run(ownerUserId, safeRole);
    return true;
  }
}
