/**
 * Repositório SQLite para perfis de Cérebro (`brain_profiles`) e
 * dispositivos pareados (`paired_devices`).
 *
 * Extraído de `sqliteBrainStore.ts` mantendo a mesma API pública exposta
 * pelo store, mas com o SQL e as regras de validação isolados por domínio.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  validateBrainProfileUrl,
  type BrainConnectionProfile,
  type BrainMode,
} from '../../../frontend-antigo/services/brain/brainArchitectureEngine.ts';
import type { PairedDeviceRecord } from '../../../frontend-antigo/services/studios/androidAppEngine.ts';
import type { BrainProfileModel } from '../models.ts';
import { nowIso, safeJsonParse } from './repoUtils.ts';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import type { AuditLogAppender } from './vaultRepo.ts';

export function rowToConnectionProfile(row: BrainProfileModel): BrainConnectionProfile {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    mode: row.mode,
    databaseEngine: row.database_engine,
    description: row.description,
    isDefault: Boolean(row.is_default),
    isLocalCurrent: Boolean(row.is_local_current),
    status: row.status,
    latencyMs: row.latency_ms,
    lastCheckedAt: row.last_checked_at,
    capabilities: safeJsonParse<string[]>(row.capabilities_json, []),
    version: row.version,
  };
}

export class BrainProfilesRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly appendAuditLog: AuditLogAppender;

  constructor(db: DatabaseSync, appendAuditLog: AuditLogAppender) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.appendAuditLog = appendAuditLog;
  }

  // ==================== MULTI-BRAIN PROFILES ====================
  public listBrainProfiles(): { activeProfileId: string; profiles: BrainConnectionProfile[] } {
    const rows = this.stmt('SELECT * FROM brain_profiles ORDER BY is_local_current DESC, created_at ASC')
      .all() as unknown as BrainProfileModel[];

    const activeRow = rows.find((r) => r.is_active === 1) || rows[0];
    return {
      activeProfileId: activeRow?.id || 'brain_local_primary',
      profiles: rows.map(rowToConnectionProfile),
    };
  }

  public getActiveBrainProfile(): BrainConnectionProfile {
    const { activeProfileId, profiles } = this.listBrainProfiles();
    return profiles.find((p) => p.id === activeProfileId) || profiles[0];
  }

  public addBrainProfile(input: {
    name: string;
    baseUrl: string;
    mode: BrainMode;
    description?: string;
  }): { created: BrainConnectionProfile; activeProfileId: string; profiles: BrainConnectionProfile[] } {
    const name = String(input.name || '').trim().slice(0, 64);
    if (name.length < 2) {
      throw new Error('Informe um nome amigável para este Cérebro (mínimo 2 caracteres).');
    }
    const check = validateBrainProfileUrl(input.baseUrl);
    if (!check.valid) {
      throw new Error(check.error || 'Endereço de servidor inválido.');
    }

    const mode: BrainMode =
      input.mode === 'local_sqlite' || input.mode === 'cloud' ? input.mode : 'docker_postgres';
    const databaseEngine =
      mode === 'local_sqlite'
        ? 'SQLite WAL + sqlite-vec'
        : mode === 'cloud'
        ? 'PostgreSQL 16 + HTTPS'
        : 'PostgreSQL 16 + pgvector + Redis';
    const description =
      String(input.description || '').trim().slice(0, 220) ||
      (mode === 'local_sqlite'
        ? 'Instância local sem Docker rodando diretamente na máquina.'
        : mode === 'cloud'
        ? 'Instância remota protegida por HTTPS.'
        : 'Contêiner Docker Compose com PostgreSQL + pgvector e Redis.');
    const capabilities =
      mode === 'local_sqlite'
        ? ['sqlite-wal', 'gemini-cloud']
        : ['postgres-pgvector', 'redis-queue', 'ollama-local'];

    const id = `brain_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    const now = nowIso();

    this.stmt(
        `INSERT INTO brain_profiles
          (id, name, base_url, mode, database_engine, description, is_default, is_local_current, is_active,
           status, latency_ms, last_checked_at, capabilities_json, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'offline', NULL, NULL, ?, '3.8.0', ?, ?)`
      )
      .run(id, name, check.normalizedUrl, mode, databaseEngine, description, JSON.stringify(capabilities), now, now);

    this.appendAuditLog({
      action: 'brain.profile.created',
      actor: 'admin',
      resource: id,
      detail: `${name} (${mode}) -> ${check.normalizedUrl}`,
    });

    const listed = this.listBrainProfiles();
    const created = listed.profiles.find((p) => p.id === id)!;
    return { created, ...listed };
  }

  public setActiveBrainProfile(id: string): {
    active: BrainConnectionProfile;
    activeProfileId: string;
    profiles: BrainConnectionProfile[];
  } {
    const existing = this.stmt('SELECT id, name FROM brain_profiles WHERE id = ?')
      .get(id) as { id: string; name: string } | undefined;

    if (!existing) {
      throw new Error('Cérebro não encontrado.');
    }

    const now = nowIso();
    this.db.exec('BEGIN');
    try {
      this.stmt('UPDATE brain_profiles SET is_active = 0').run();
      this.stmt('UPDATE brain_profiles SET is_active = 1, updated_at = ? WHERE id = ?').run(now, id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.appendAuditLog({
      action: 'brain.profile.activated',
      actor: 'admin',
      resource: id,
      detail: `Cérebro ativo alterado para "${existing.name}"`,
    });

    const listed = this.listBrainProfiles();
    const active = listed.profiles.find((p) => p.id === id)!;
    return { active, ...listed };
  }

  public updateBrainProfileHealth(
    id: string,
    status: 'online' | 'offline',
    latencyMs: number | null,
    checkedAt: string
  ): { profile: BrainConnectionProfile; profiles: BrainConnectionProfile[] } {
    const existing = this.stmt('SELECT id FROM brain_profiles WHERE id = ?').get(id) as
      | { id: string }
      | undefined;
    if (!existing) {
      throw new Error('Cérebro não encontrado.');
    }

    this.stmt('UPDATE brain_profiles SET status = ?, latency_ms = ?, last_checked_at = ?, updated_at = ? WHERE id = ?')
      .run(status, latencyMs, checkedAt, nowIso(), id);

    const listed = this.listBrainProfiles();
    const profile = listed.profiles.find((p) => p.id === id)!;
    return { profile, profiles: listed.profiles };
  }

  public deleteBrainProfile(id: string): { activeProfileId: string; profiles: BrainConnectionProfile[] } {
    const existing = this.stmt('SELECT id, name, is_local_current, is_active FROM brain_profiles WHERE id = ?')
      .get(id) as { id: string; name: string; is_local_current: number; is_active: number } | undefined;

    if (!existing) {
      throw new Error('Cérebro não encontrado.');
    }
    if (existing.is_local_current === 1) {
      throw new Error('O Cérebro local padrão desta máquina não pode ser removido.');
    }

    this.db.exec('BEGIN');
    try {
      this.stmt('DELETE FROM brain_profiles WHERE id = ?').run(id);
      if (existing.is_active === 1) {
        this.stmt('UPDATE brain_profiles SET is_active = 1 WHERE is_local_current = 1')
          .run();
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.appendAuditLog({
      action: 'brain.profile.deleted',
      actor: 'admin',
      resource: id,
      detail: `Cérebro "${existing.name}" removido`,
    });

    return this.listBrainProfiles();
  }

  // ==================== DISPOSITIVOS PAREADOS ====================
  public seedPairedDevicesIfEmpty(devices: PairedDeviceRecord[]): void {
    const count = (
      this.stmt('SELECT COUNT(*) AS total FROM paired_devices').get() as { total: number }
    ).total;
    if (count > 0) return;

    const stmt = this.stmt(
      `INSERT OR IGNORE INTO paired_devices
        (id, name, platform, model, os_version, status, token_hint, paired_at, last_seen, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    );
    for (const d of devices) {
      stmt.run(d.id, d.name, d.platform, d.model, d.os_version, d.status, d.token_hint, d.paired_at, d.last_seen);
    }
  }

  public listPairedDevices(): PairedDeviceRecord[] {
    const rows = this.stmt('SELECT * FROM paired_devices WHERE revoked_at IS NULL ORDER BY paired_at DESC')
      .all() as unknown as Array<{
      id: string;
      name: string;
      platform: 'android' | 'desktop' | 'web';
      model: string;
      os_version: string;
      status: 'online' | 'offline';
      token_hint: string;
      paired_at: string;
      last_seen: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      platform: r.platform,
      model: r.model,
      os_version: r.os_version,
      status: r.status,
      token_hint: r.token_hint,
      paired_at: r.paired_at,
      last_seen: r.last_seen,
    }));
  }

  public savePairedDevice(device: PairedDeviceRecord): void {
    this.stmt(
        `INSERT OR REPLACE INTO paired_devices
          (id, name, platform, model, os_version, status, token_hint, paired_at, last_seen, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        device.id,
        device.name,
        device.platform,
        device.model,
        device.os_version,
        device.status,
        device.token_hint,
        device.paired_at,
        device.last_seen
      );
  }

  public revokePairedDevice(id: string): boolean {
    const res = this.stmt('UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(nowIso(), id);
    return Number(res.changes || 0) > 0;
  }

}
