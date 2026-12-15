/**
 * Store SQLite dos tokens de companion (F7).
 *
 * Antes os tokens viviam só em memória e o restart invalidava todos os
 * dispositivos pareados. A tabela `assistant_companion_devices` já existe; aqui
 * só garantimos as colunas aditivas (`last_used_at`, `expires_at`,
 * `owner_user_id`) de forma idempotente.
 *
 * Regra de segurança: o token nunca sai deste módulo (list() não o devolve) e
 * é persistido apenas como hash SHA-256; o valor em claro só existe em memória.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CompanionDeviceRecord, CompanionTokenStore } from './companionPairingEngine.ts';

export function ensureCompanionDevicesSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_companion_devices (
      device_token TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      paired_at TEXT NOT NULL
    )
  `);
  const columns = db.prepare('PRAGMA table_info(assistant_companion_devices)').all() as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'last_used_at')) {
    db.exec('ALTER TABLE assistant_companion_devices ADD COLUMN last_used_at TEXT');
  }
  // TTL (F7): tokens novos vencem; registros antigos ficam sem coluna preenchida.
  if (!columns.some((column) => column.name === 'expires_at')) {
    db.exec('ALTER TABLE assistant_companion_devices ADD COLUMN expires_at TEXT');
  }
  // Vínculo do dispositivo ao usuário dono (aditivo e idempotente). Registros
  // antigos ficam NULL e seguem a política explícita de migração do engine.
  if (!columns.some((column) => column.name === 'owner_user_id')) {
    db.exec('ALTER TABLE assistant_companion_devices ADD COLUMN owner_user_id TEXT');
  }
}

const hashDeviceToken = (token: string): string =>
  crypto.createHash('sha256').update(token, 'utf8').digest('hex');

interface CompanionRow {
  device_id: string;
  device_name: string;
  paired_at: string;
  owner_user_id?: string | null;
  last_used_at?: string | null;
  expires_at?: string | null;
}

export function createSqliteCompanionTokenStore(db: DatabaseSync): CompanionTokenStore {
  ensureCompanionDevicesSchema(db);

  const selectByToken = (key: string): CompanionRow | undefined =>
    db
      .prepare(
        'SELECT device_id, device_name, paired_at, owner_user_id, last_used_at, expires_at FROM assistant_companion_devices WHERE device_token = ?'
      )
      .get(key) as unknown as CompanionRow | undefined;

  /**
   * Resolve a chave persistida para um token apresentado. Registros legados
   * (token em claro) são migrados para hash no primeiro uso.
   */
  const resolveTokenKey = (token: string): string | null => {
    const hashed = hashDeviceToken(token);
    if (selectByToken(hashed)) return hashed;
    if (selectByToken(token)) {
      db.prepare('UPDATE assistant_companion_devices SET device_token = ? WHERE device_token = ?').run(
        hashed,
        token
      );
      return hashed;
    }
    return null;
  };

  return {
    upsert(token, record) {
      const hashed = hashDeviceToken(token);
      // Remove eventual registro legado do mesmo dispositivo (token em claro).
      db.prepare('DELETE FROM assistant_companion_devices WHERE device_id = ? AND device_token <> ?').run(
        record.deviceId,
        hashed
      );
      db.prepare(
        `INSERT INTO assistant_companion_devices (device_token, device_id, device_name, paired_at, owner_user_id, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_token) DO UPDATE SET
           device_name = excluded.device_name,
           owner_user_id = excluded.owner_user_id,
           last_used_at = excluded.last_used_at,
           expires_at = excluded.expires_at`
      ).run(
        hashed,
        record.deviceId,
        record.deviceName,
        record.pairedAt,
        record.ownerUserId || null,
        record.lastUsedAt || record.pairedAt,
        record.expiresAt || null
      );
    },
    get(token) {
      const key = resolveTokenKey(token);
      if (!key) return null;
      const row = selectByToken(key);
      if (!row) return null;
      return {
        deviceId: row.device_id,
        deviceName: row.device_name,
        pairedAt: row.paired_at,
        ownerUserId: row.owner_user_id || undefined,
        lastUsedAt: row.last_used_at || undefined,
        expiresAt: row.expires_at || undefined,
      };
    },
    touch(token, at) {
      const key = resolveTokenKey(token);
      if (!key) return;
      db.prepare('UPDATE assistant_companion_devices SET last_used_at = ? WHERE device_token = ?').run(at, key);
    },
    updateOwner(token, ownerUserId) {
      const key = resolveTokenKey(token);
      if (!key) return;
      db.prepare('UPDATE assistant_companion_devices SET owner_user_id = ? WHERE device_token = ?').run(
        ownerUserId,
        key
      );
    },
    remove(token) {
      const key = resolveTokenKey(token);
      if (!key) return false;
      const result = db
        .prepare('DELETE FROM assistant_companion_devices WHERE device_token = ?')
        .run(key) as { changes?: number };
      return Number(result.changes || 0) > 0;
    },
    removeByDeviceId(deviceId) {
      const result = db
        .prepare('DELETE FROM assistant_companion_devices WHERE device_id = ?')
        .run(deviceId) as { changes?: number };
      return Number(result.changes || 0) > 0;
    },
    list() {
      const rows = db
        .prepare(
          'SELECT device_id, device_name, paired_at, owner_user_id, last_used_at, expires_at FROM assistant_companion_devices ORDER BY paired_at DESC'
        )
        .all() as unknown as CompanionRow[];
      return rows.map<CompanionDeviceRecord>((row) => ({
        deviceId: row.device_id,
        deviceName: row.device_name,
        pairedAt: row.paired_at,
        ownerUserId: row.owner_user_id || undefined,
        lastUsedAt: row.last_used_at || undefined,
        expiresAt: row.expires_at || undefined,
      }));
    },
  };
}
