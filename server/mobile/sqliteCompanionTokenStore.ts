/**
 * Store SQLite dos tokens de companion (F7).
 *
 * Antes os tokens viviam só em memória e o restart invalidava todos os
 * dispositivos pareados. A tabela `assistant_companion_devices` já existe; aqui
 * só garantimos a coluna aditiva `last_used_at` e o índice por device_id.
 *
 * Regra de segurança: o token nunca sai deste módulo (list() não o devolve).
 */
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
}

export function createSqliteCompanionTokenStore(db: DatabaseSync): CompanionTokenStore {
  ensureCompanionDevicesSchema(db);
  return {
    upsert(token, record) {
      db.prepare(
        `INSERT INTO assistant_companion_devices (device_token, device_id, device_name, paired_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_token) DO UPDATE SET
           device_name = excluded.device_name,
           last_used_at = excluded.last_used_at,
           expires_at = excluded.expires_at`
      ).run(
        token,
        record.deviceId,
        record.deviceName,
        record.pairedAt,
        record.lastUsedAt || record.pairedAt,
        record.expiresAt || null
      );
    },
    get(token) {
      const row = db
        .prepare(
          'SELECT device_id, device_name, paired_at, last_used_at, expires_at FROM assistant_companion_devices WHERE device_token = ?'
        )
        .get(token) as
        | {
            device_id: string;
            device_name: string;
            paired_at: string;
            last_used_at?: string | null;
            expires_at?: string | null;
          }
        | undefined;
      if (!row) return null;
      return {
        deviceId: row.device_id,
        deviceName: row.device_name,
        pairedAt: row.paired_at,
        lastUsedAt: row.last_used_at || undefined,
        expiresAt: row.expires_at || undefined,
      };
    },
    touch(token, at) {
      db.prepare(
        'UPDATE assistant_companion_devices SET last_used_at = ? WHERE device_token = ?'
      ).run(at, token);
    },
    remove(token) {
      const result = db
        .prepare('DELETE FROM assistant_companion_devices WHERE device_token = ?')
        .run(token) as { changes?: number };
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
          'SELECT device_id, device_name, paired_at, last_used_at, expires_at FROM assistant_companion_devices ORDER BY paired_at DESC'
        )
        .all() as Array<{
        device_id: string;
        device_name: string;
        paired_at: string;
        last_used_at?: string | null;
        expires_at?: string | null;
      }>;
      return rows.map<CompanionDeviceRecord>((row) => ({
        deviceId: row.device_id,
        deviceName: row.device_name,
        pairedAt: row.paired_at,
        lastUsedAt: row.last_used_at || undefined,
        expiresAt: row.expires_at || undefined,
      }));
    },
  };
}
