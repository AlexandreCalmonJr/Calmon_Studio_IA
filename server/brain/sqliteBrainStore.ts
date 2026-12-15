/**
 * Fase 8 — Driver e Repositório Persistente do Cérebro no Modo `local_sqlite`.
 *
 * Usa o motor SQLite nativo do Node.js 22 (`node:sqlite` / DatabaseSync) em modo WAL,
 * com todas as consultas estritamente parametrizadas, pasta única limpa (`.calmon-brain/`
 * ou `SQLITE_DATA_DIR`), backups reais em disco e migração transacional `.calmon-pack`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runQuickCheckAsync } from './sqliteAsyncWorker.ts';
import {
  CORE_SQLITE_TABLES,
  type BrainIdentityModel,
  type SqliteTableStats,
} from './models.ts';
import { WorkspaceMemoryStore } from './workspaceMemoryStore.ts';
import { AuthRepository } from './repos/authRepo.ts';
import { ChatRepository } from './repos/chatRepo.ts';
import { VaultRepository } from './repos/vaultRepo.ts';
import { PacksRepository } from './repos/packsRepo.ts';
import { AgentsRepository } from './repos/agentsRepo.ts';
import { AgentPackagesRepository } from './repos/agentPackagesRepo.ts';
import { DurableRunsRepository } from './repos/durableRunsRepo.ts';
import { StudioExtensionsRepository } from './repos/studioExtensionsRepo.ts';
import { BrainProfilesRepository } from './repos/brainProfilesRepo.ts';
import { BrainTransferRepository } from './repos/brainTransferRepo.ts';
import { WorkspaceMcpRepository } from './repos/workspaceMcpRepo.ts';
import { MaintenanceRepository } from './repos/maintenanceRepo.ts';
import { BrainStoreFacade } from './brainStoreFacade.ts';
import { relocateLegacyAgentWorkspaces } from './agentWorkspacePaths.ts';
import {
  ensureAgentPackageColumns,
  ensureChatStudioColumns,
  ensureInitialRecords,
  ensureProviderVaultColumns,
  openAndInitializeDatabase,
  runSchemaMigrations,
} from './sqliteBrainSchema.ts';

export interface LocalSqliteStoreOptions {
  dataDir?: string;
  dbFilename?: string;
  brainName?: string;
  assistantName?: string;
  defaultOrigin?: string;
}

export function resolveSafeSqliteStorageDir(rawDir?: string): string {
  const configured = String(rawDir || process.env.SQLITE_DATA_DIR || '').trim();
  if (!configured) {
    return path.resolve(process.cwd(), '.calmon-brain');
  }
  const expanded = configured === '~'
    ? os.homedir()
    : configured.startsWith('~/') || configured.startsWith('~\\')
      ? path.join(os.homedir(), configured.slice(2))
      : configured;
  return path.resolve(expanded);
}

function nowIso(): string {
  return new Date().toISOString();
}


export class LocalSqliteBrainStore extends BrainStoreFacade {
  public readonly dataDir: string;
  public readonly dbPath: string;
  public readonly backupsDir: string;
  public readonly workspacesDir: string;
  private readonly db: DatabaseSync;

  public getDatabaseHandle(): DatabaseSync {
    return this.db;
  }

  /**
   * Histórico de agente é por dono: estas sobrecargas encaminham o dono ao
   * repositório sem depender do wrapper legado da fachada (que não tem dono).
   */
  public override appendAgentHistoryMessage(
    agentRole: string,
    sessionId: string,
    role: 'user' | 'assistant' | 'tool',
    content: string,
    ownerUserId = 'admin'
  ) {
    return this.chatRepo.appendAgentHistoryMessage(agentRole, sessionId, role, content, ownerUserId);
  }

  public override listAgentHistoryMessages(
    agentRole: string,
    sessionId = 'default',
    ownerUserId = 'admin'
  ) {
    return this.chatRepo.listAgentHistoryMessages(agentRole, sessionId, ownerUserId);
  }

  // Workspaces de agente também são por dono; sem argumento o contrato legado
  // continua sendo o do admin local (dados antigos pertencem a ele).
  public override listWorkspaces(ownerUserId = 'admin') {
    return this.workspaceMcpRepo.listWorkspaces(ownerUserId);
  }

  public override getActiveWorkspace(ownerUserId = 'admin') {
    return this.workspaceMcpRepo.getActiveWorkspace(ownerUserId);
  }

  public override getWorkspaceStore(slug: string, ownerUserId?: string) {
    return this.workspaceMcpRepo.getWorkspaceStore(slug, ownerUserId);
  }

  public override getActiveWorkspaceStore(ownerUserId = 'admin') {
    return this.workspaceMcpRepo.getActiveWorkspaceStore(ownerUserId);
  }

  public override activateWorkspace(slug: string, ownerUserId = 'admin') {
    return this.workspaceMcpRepo.activateWorkspace(slug, ownerUserId);
  }
  private readonly workspaceStores = new Map<string, WorkspaceMemoryStore>();
  private readonly startedAtMs: number;
  private closed = false;
  protected readonly authRepo: AuthRepository;
  protected readonly chatRepo: ChatRepository;
  protected readonly vaultRepo: VaultRepository;
  protected readonly packsRepo: PacksRepository;
  protected readonly agentsRepo: AgentsRepository;
  protected readonly agentPackagesRepo: AgentPackagesRepository;
  protected readonly durableRunsRepo: DurableRunsRepository;
  public readonly studioExtRepo: StudioExtensionsRepository;
  protected readonly profilesRepo: BrainProfilesRepository;
  protected readonly transferRepo: BrainTransferRepository;
  protected readonly workspaceMcpRepo: WorkspaceMcpRepository;
  protected readonly maintenanceRepo: MaintenanceRepository;
  private readonly stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private readonly stmtCacheMax = 256;
  private healthCache: {
    expiresAt: number;
    value: { ok: boolean; journalMode: string; dbSizeBytes: number; integrity: string };
  } | null = null;
  private tableStatsCache: {
    expiresAt: number;
    value: SqliteTableStats[];
  } | null = null;

  public invalidateDiagnosticsCache(): void {
    this.healthCache = null;
    this.tableStatsCache = null;
  }

  /** Prepared statement cache por conexão (LRU limitado para não crescer sem teto). */
  private stmt(sql: string): ReturnType<DatabaseSync['prepare']> {
    const cached = this.stmtCache.get(sql);
    if (cached) {
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, cached);
      return cached;
    }
    const prepared = this.db.prepare(sql);
    if (this.stmtCache.size >= this.stmtCacheMax) {
      const oldest = this.stmtCache.keys().next().value;
      if (oldest !== undefined) this.stmtCache.delete(oldest);
    }
    this.stmtCache.set(sql, prepared);
    return prepared;
  }

  constructor(options: LocalSqliteStoreOptions = {}) {
    super();
    this.startedAtMs = Date.now();
    this.dataDir = resolveSafeSqliteStorageDir(options.dataDir);
    this.backupsDir = path.join(this.dataDir, 'backups');
    this.workspacesDir = path.join(this.dataDir, 'workspaces');
    const safeFilename = path.basename(options.dbFilename || 'brain.db').replace(/[^a-zA-Z0-9._-]/g, '_') || 'brain.db';
    this.dbPath = path.join(this.dataDir, safeFilename);

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(path.join(this.dataDir, 'media'), { recursive: true });
    fs.mkdirSync(path.join(this.dataDir, 'spreadsheets'), { recursive: true });
    fs.mkdirSync(this.backupsDir, { recursive: true });
    fs.mkdirSync(this.workspacesDir, { recursive: true });

    this.db = openAndInitializeDatabase({ dbPath: this.dbPath, backupsDir: this.backupsDir });
    runSchemaMigrations({ db: this.db, backupsDir: this.backupsDir, stmt: (sql) => this.stmt(sql) });
    ensureProviderVaultColumns({ db: this.db, stmt: (sql) => this.stmt(sql) });
    ensureChatStudioColumns({ db: this.db, stmt: (sql) => this.stmt(sql) });
    ensureAgentPackageColumns({ db: this.db, stmt: (sql) => this.stmt(sql) });
    try {
      // Move diretórios legados `workspaces/agent_<slug>` para o layout por dono.
      const migration = relocateLegacyAgentWorkspaces({
        workspacesDir: this.workspacesDir,
        findOwnersBySlug: (slug) =>
          (
            this.stmt('SELECT DISTINCT owner_user_id FROM agent_cores WHERE workspace_slug = ?').all(slug) as Array<{
              owner_user_id: string;
            }>
          ).map((row) => String(row.owner_user_id || '')),
        log: (message) => console.warn(message),
      });
      if (migration.moved || migration.copied) {
        this.appendAuditLog({
          action: 'agent_package.workspace_migrated',
          resource: 'workspaces',
          detail: `movidos=${migration.moved} copiados=${migration.copied} ignorados=${migration.skipped}`,
        });
      }
    } catch (err) {
      console.warn('[agent-workspace-migration] falhou:', String(err));
    }    try {
      // Atualiza estatísticas de índices sem custo de ANALYZE completo.
      this.db.exec('PRAGMA optimize;');
    } catch {
      // otimização é best-effort
    }

    const auditLogger = (entry: { action: string; actor?: string; resource: string; detail?: string }) =>
      this.appendAuditLog(entry);
    this.authRepo = new AuthRepository(this.db);
    this.chatRepo = new ChatRepository(this.db, () => this.closed);
    this.vaultRepo = new VaultRepository(this.db, auditLogger);
    this.packsRepo = new PacksRepository(this.db, auditLogger);
    this.agentsRepo = new AgentsRepository(this.db, this.workspacesDir, auditLogger);
    this.agentPackagesRepo = new AgentPackagesRepository(this.db, {
      workspacesDir: this.workspacesDir,
      findAgentCore: (ownerUserId, agentRole) => this.agentsRepo.findAgentCore(ownerUserId, agentRole),
      appendAuditLog: auditLogger,
    });
    this.durableRunsRepo = new DurableRunsRepository(this.db);
    this.studioExtRepo = new StudioExtensionsRepository(this.db, () => this.closed);
    this.profilesRepo = new BrainProfilesRepository(this.db, auditLogger);
    this.transferRepo = new BrainTransferRepository(this.db, {
      dbPath: this.dbPath,
      backupsDir: this.backupsDir,
      appendAuditLog: auditLogger,
      invalidateDiagnosticsCache: () => this.invalidateDiagnosticsCache(),
      getActiveBrainProfile: () => this.getActiveBrainProfile(),
      getIdentity: () => this.getIdentity(),
    });
    this.workspaceMcpRepo = new WorkspaceMcpRepository(this.db, {
      workspacesDir: this.workspacesDir,
      workspaceStores: this.workspaceStores,
      appendAuditLog: auditLogger,
      getIdentity: () => this.getIdentity(),
    });
    this.maintenanceRepo = new MaintenanceRepository(this.db, {
      isClosed: () => this.closed,
      invalidateDiagnosticsCache: () => this.invalidateDiagnosticsCache(),
    });

    ensureInitialRecords({ stmt: (sql) => this.stmt(sql), options });
    this.workspaceMcpRepo.ensureDefaultWorkspaceAndMcp();
  }

  public getUptimeSeconds(): number {
    return Math.floor((Date.now() - this.startedAtMs) / 1000);
  }

  public getIdentity(): BrainIdentityModel {
    return this.stmt('SELECT * FROM brain_identity LIMIT 1').get() as unknown as BrainIdentityModel;
  }

  public updateIdentity(patch: { name?: string; assistant_name?: string }): BrainIdentityModel {
    const current = this.getIdentity();
    const nextName = patch.name !== undefined ? String(patch.name).trim().slice(0, 64) || current.name : current.name;
    const nextAssistant =
      patch.assistant_name !== undefined
        ? String(patch.assistant_name).trim().slice(0, 32) || current.assistant_name
        : current.assistant_name;
    const now = nowIso();

    this.stmt('UPDATE brain_identity SET name = ?, assistant_name = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextAssistant, now, current.id);

    this.appendAuditLog({
      action: 'brain.identity.updated',
      actor: 'admin',
      resource: current.id,
      detail: `Nome="${nextName}", Assistente="${nextAssistant}"`,
    });
    return this.getIdentity();
  }

  public getDatabaseHealth(): {
    ok: boolean;
    journalMode: string;
    dbSizeBytes: number;
    integrity: string;
  } {
    const now = Date.now();
    if (this.healthCache && now < this.healthCache.expiresAt) {
      return this.healthCache.value;
    }
    const jm = this.stmt('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    const check = this.stmt('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
    let dbSizeBytes = 0;
    try {
      dbSizeBytes = fs.statSync(this.dbPath).size;
    } catch {
      dbSizeBytes = 0;
    }
    const integrity = String(check?.quick_check || 'ok');
    const value = {
      ok: integrity.toLowerCase() === 'ok',
      journalMode: String(jm?.journal_mode || 'wal').toLowerCase(),
      dbSizeBytes,
      integrity,
    };
    this.healthCache = { expiresAt: now + 15_000, value };
    return value;
  }

  /**
   * Non-blocking health check executed inside a dedicated worker_threads Worker.
   */
  public async getDatabaseHealthAsync(): Promise<{
    ok: boolean;
    journalMode: string;
    dbSizeBytes: number;
    integrity: string;
  }> {
    const now = Date.now();
    if (this.healthCache && now < this.healthCache.expiresAt) {
      return this.healthCache.value;
    }
    const { journalMode, integrity } = await runQuickCheckAsync(this.dbPath);
    let dbSizeBytes = 0;
    try {
      dbSizeBytes = fs.statSync(this.dbPath).size;
    } catch {
      dbSizeBytes = 0;
    }
    const value = {
      ok: integrity.toLowerCase() === 'ok',
      journalMode,
      dbSizeBytes,
      integrity,
    };
    this.healthCache = { expiresAt: Date.now() + 15_000, value };
    return value;
  }

  public getTableStats(): SqliteTableStats[] {
    const now = Date.now();
    if (this.tableStatsCache && now < this.tableStatsCache.expiresAt) {
      return this.tableStatsCache.value;
    }
    const core = CORE_SQLITE_TABLES.map((table) => {
      const row = this.stmt(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number };
      return { table, rows: Number(row?.total || 0) };
    });
    const wsStats = this.getActiveWorkspaceStore().getTableStats();
    const value = [...core, ...wsStats];
    this.tableStatsCache = { expiresAt: now + 10_000, value };
    return value;
  }

  // ==================== AUDITORIA ====================
  public appendAuditLog(entry: { action: string; actor?: string; resource: string; detail?: string }): void {
    const id = `aud_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;
    this.stmt('INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, entry.action, entry.actor || 'system', entry.resource, entry.detail || '', nowIso());
  }

  public listApprovalsPaginated(
    limit = 50,
    offset = 0,
  ): { total: number; items: Array<Record<string, unknown>> } {
    const raw = this.loadStateNamespace<Array<Record<string, unknown>>>('approvals');
    const all = Array.isArray(raw) ? raw : [];
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    return {
      total: all.length,
      items: all.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const ws of this.workspaceStores.values()) {
      ws.close();
    }
    this.workspaceStores.clear();
    try {
      // Checkpoint PASSIVE primeiro (não bloqueia leitores) e TRUNCATE no fim
      // para deixar o WAL limpo antes de fechar a conexão.
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      this.db.exec('PRAGMA optimize;');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignora se já estiver fechado
    }
    this.db.close();
  }

  /** Checkpoint PASSIVE periódico para evitar starvation do WAL. */
  public checkpointPassive(): void {
    if (this.closed) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {
      // best-effort
    }
  }

  public runRetentionCleanup(daysRetention?: number) {
    return this.maintenanceRepo.runRetentionCleanup(daysRetention);
  }

  /**
   * Migra usuários do namespace 'users' em app_state_snapshots para auth_users.
   * Roda uma única vez na inicialização se auth_users estiver vazio.
   */
  public migrateUsersSnapshotIfNeeded(snapshotUsers: Array<[string, {
    username: string; display_name: string; role: 'admin' | 'developer' | 'auditor';
    is_active: boolean; must_change_password: boolean; salt: string; password_hash: string; created_at: string;
  }]>): number {
    const existing = this.stmt('SELECT COUNT(*) as cnt FROM auth_users').get() as { cnt: number };
    if (existing.cnt > 0) return 0;
    let migrated = 0;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      for (const [, user] of snapshotUsers) {
        if (!user?.username) continue;
        this.stmt(`
          INSERT OR IGNORE INTO auth_users
            (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          user.username.slice(0, 64),
          (user.display_name || user.username).slice(0, 80),
          user.role || 'developer',
          user.is_active ? 1 : 0,
          user.must_change_password ? 1 : 0,
          user.salt || '',
          user.password_hash || '',
          user.created_at || nowIso(),
          nowIso(),
        );
        migrated++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* já revertido */ }
      throw err;
    }
    return migrated;
  }
}

export function createLocalSqliteBrainStore(options?: LocalSqliteStoreOptions): LocalSqliteBrainStore {
  return new LocalSqliteBrainStore(options);
}
