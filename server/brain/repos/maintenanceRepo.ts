/**
 * Operações de manutenção do banco do Cérebro.
 *
 * Namespaces de estado operacional (`app_state_snapshots`) e limpeza de
 * retenção configurável (auditoria, chats, runs, logs MCP e sessões).
 * Extraído de `sqliteBrainStore.ts` para isolar rotinas de manutenção.
 */
import type { DatabaseSync } from 'node:sqlite';
import { nowIso, safeJsonParse } from './repoUtils.ts';
import { createStatementCache, type CachedStatement } from './statementCache.ts';

export interface MaintenanceRepositoryDeps {
  isClosed: () => boolean;
  invalidateDiagnosticsCache: () => void;
}

export class MaintenanceRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly deps: MaintenanceRepositoryDeps;

  constructor(db: DatabaseSync, deps: MaintenanceRepositoryDeps) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.deps = deps;
  }

  public saveStateNamespace(namespace: string, payload: unknown): void {
    const cleanNs = String(namespace || '').trim().slice(0, 80);
    if (!cleanNs || this.deps.isClosed()) return;
    this.stmt(
        `INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(namespace) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`
      )
      .run(cleanNs, JSON.stringify(payload), nowIso());
  }

  public loadStateNamespace<T>(namespace: string): T | null {
    const cleanNs = String(namespace || '').trim().slice(0, 80);
    if (!cleanNs || this.deps.isClosed()) return null;
    const row = this.stmt('SELECT payload_json FROM app_state_snapshots WHERE namespace = ?')
      .get(cleanNs) as { payload_json?: string } | undefined;
    if (!row?.payload_json) return null;
    return safeJsonParse<T | null>(row.payload_json, null);
  }

  /**
   * Executa limpeza de retenção configurável (padrão 90 dias ou SQLITE_RETENTION_DAYS),
   * preservando mensagens de sessões fixadas (`pinned = 1`), seguida de
   * `PRAGMA optimize` e `PRAGMA wal_checkpoint(TRUNCATE)`.
   */
  public runRetentionCleanup(daysRetention?: number): {
    cutoff: string;
    daysRetention: number;
    deleted: {
      auditLogs: number;
      chatMessages: number;
      agentRuns: number;
      mcpToolLogs: number;
      authSessions: number;
    };
  } {
    const envDays = Number(process.env.SQLITE_RETENTION_DAYS || 90);
    const rawDays = daysRetention ?? (Number.isFinite(envDays) ? envDays : 90);
    const safeDays = Math.min(3650, Math.max(1, Math.floor(rawDays)));
    const cutoff = new Date(Date.now() - safeDays * 86_400_000).toISOString();

    const deleted = {
      auditLogs: 0,
      chatMessages: 0,
      agentRuns: 0,
      mcpToolLogs: 0,
      authSessions: 0,
    };

    if (this.deps.isClosed()) {
      return { cutoff, daysRetention: safeDays, deleted };
    }

    deleted.auditLogs = Number(
      this.stmt('DELETE FROM audit_logs WHERE created_at < ?').run(cutoff).changes || 0,
    );
    deleted.chatMessages = Number(
      this.stmt(
        'DELETE FROM chat_messages WHERE created_at < ? AND session_id NOT IN (SELECT id FROM chat_sessions WHERE pinned = 1)',
      ).run(cutoff).changes || 0,
    );
    deleted.agentRuns = Number(
      this.stmt(
        "DELETE FROM agent_runs WHERE updated_at < ? AND status IN ('completed', 'failed', 'cancelled')",
      ).run(cutoff).changes || 0,
    );
    deleted.mcpToolLogs = Number(
      this.stmt('DELETE FROM mcp_tool_logs WHERE created_at < ?').run(cutoff).changes || 0,
    );
    // auth_sessions.expires_at é INTEGER em milissegundos (models.ts); comparar com ISO TEXT apagaria todas as sessões.
    const cutoffMs = Date.now() - safeDays * 86_400_000;
    deleted.authSessions = Number(
      this.stmt('DELETE FROM auth_sessions WHERE expires_at IS NOT NULL AND expires_at < ?').run(cutoffMs).changes || 0,
    );

    try {
      this.db.exec('PRAGMA optimize;');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // best-effort
    }
    this.deps.invalidateDiagnosticsCache();

    return { cutoff, daysRetention: safeDays, deleted };
  }
}
