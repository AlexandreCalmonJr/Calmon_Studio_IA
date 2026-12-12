import crypto from 'node:crypto';

export interface CompanionPairingTicket {
  code: string;
  pairingToken: string;
  hostUrl: string;
  expiresAtMs: number;
  used: boolean;
}

export interface ActionableMobileNotification {
  id: string;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'critical';
  actions: Array<{ id: 'authorize' | 'deny' | 'snooze_15m'; label: string }>;
}

export interface CompanionDeviceRecord {
  deviceId: string;
  deviceName: string;
  pairedAt: string;
  lastUsedAt?: string;
  /** Fim da validade do token (ISO). Tokens antigos sem valor continuam válidos. */
  expiresAt?: string;
}

/** Validade padrão do token de companion, em dias. */
export const DEFAULT_COMPANION_TOKEN_TTL_DAYS = 90;

/** Lê `COMPANION_TOKEN_TTL_DAYS` com clamp de 1 a 3650 dias. */
export function companionTokenTtlMs(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = Number(env.COMPANION_TOKEN_TTL_DAYS);
  const days =
    Number.isFinite(raw) && raw > 0
      ? Math.min(3650, Math.max(1, Math.trunc(raw)))
      : DEFAULT_COMPANION_TOKEN_TTL_DAYS;
  return days * 24 * 60 * 60 * 1000;
}

/** Atualiza `last_used_at` no máximo a cada 5 min por token. */
const TOUCH_INTERVAL_MS = 5 * 60_000;
const lastTouchAt = new Map<string, number>();

function normalizeHostUrl(raw: string, fallback: string): string {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // cai no fallback local
  }
  return fallback;
}

/**
 * Persistência dos tokens de companion (F7). O servidor injeta um store SQLite;
 * testes e ambientes sem banco usam o store em memória.
 */
export interface CompanionTokenStore {
  upsert(token: string, record: CompanionDeviceRecord): void;
  get(token: string): CompanionDeviceRecord | null;
  /** Registra o último uso do token (nunca expõe o valor). */
  touch?(token: string, at: string): void;
  remove(token: string): boolean;
  removeByDeviceId(deviceId: string): boolean;
  list(): CompanionDeviceRecord[];
}

export function createMemoryCompanionTokenStore(): CompanionTokenStore {
  const tokens = new Map<string, CompanionDeviceRecord>();
  return {
    upsert(token, record) {
      tokens.set(token, record);
    },
    get(token) {
      return tokens.get(token) || null;
    },
    touch(token, at) {
      const record = tokens.get(token);
      if (record) tokens.set(token, { ...record, lastUsedAt: at });
    },
    remove(token) {
      return tokens.delete(token);
    },
    removeByDeviceId(deviceId) {
      let removed = false;
      for (const [token, record] of tokens) {
        if (record.deviceId === deviceId) {
          tokens.delete(token);
          removed = true;
        }
      }
      return removed;
    },
    list() {
      return Array.from(tokens.values());
    },
  };
}

const activeTickets = new Map<string, CompanionPairingTicket>();

let deviceStore: CompanionTokenStore = createMemoryCompanionTokenStore();

/** Instala um store persistente (chamado ao montar o router do assistente). */
export function setCompanionTokenStore(store: CompanionTokenStore): void {
  deviceStore = store;
}

/** Restaura o store em memória (usado em testes). */
export function resetCompanionTokenStore(): void {
  deviceStore = createMemoryCompanionTokenStore();
  lastTouchAt.clear();
  activeTickets.clear();
}

/** Remove tickets expirados; evita memoria parada e código velho válido. */
function pruneExpiredTickets(nowMs: number): void {
  for (const [token, ticket] of activeTickets) {
    if (ticket.used || nowMs > ticket.expiresAtMs) activeTickets.delete(token);
  }
}

export function createCompanionPairingTicket(
  hostUrl: string,
  ttlMs = 90_000
): CompanionPairingTicket {
  pruneExpiredTickets(Date.now());
  const rawCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const code = `${rawCode.slice(0, 4)}-${rawCode.slice(4, 8)}`;
  const pairingToken = crypto.randomBytes(24).toString('hex');
  const ticket: CompanionPairingTicket = {
    code,
    pairingToken,
    hostUrl: normalizeHostUrl(hostUrl, 'http://127.0.0.1:3000'),
    expiresAtMs: Date.now() + ttlMs,
    used: false,
  };
  activeTickets.set(pairingToken, ticket);
  return ticket;
}

export function exchangePairingTicketForDeviceToken(
  pairingToken: string,
  deviceName: string,
  nowMs = Date.now()
): { ok: true; deviceToken: string; deviceId: string } | { ok: false; reason: string } {
  let ticket = activeTickets.get(pairingToken);
  if (!ticket) {
    const normalizedCode = (pairingToken || '').trim().toUpperCase();
    for (const candidate of activeTickets.values()) {
      if (candidate.code === normalizedCode) {
        ticket = candidate;
        break;
      }
    }
  }
  if (!ticket) {
    return { ok: false, reason: 'Token de pareamento inválido.' };
  }
  if (ticket.used) {
    return { ok: false, reason: 'Token de pareamento já utilizado.' };
  }
  if (nowMs > ticket.expiresAtMs) {
    activeTickets.delete(pairingToken);
    return { ok: false, reason: 'Token de pareamento expirado.' };
  }
  pruneExpiredTickets(nowMs);

  ticket.used = true;
  const deviceId = `mob_${crypto.randomUUID().slice(0, 12)}`;
  const deviceToken = `dev_${crypto.randomBytes(32).toString('hex')}`;
  const pairedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + companionTokenTtlMs()).toISOString();
  deviceStore.upsert(deviceToken, {
    deviceId,
    deviceName: (deviceName || 'Celular').slice(0, 60),
    pairedAt,
    lastUsedAt: pairedAt,
    expiresAt,
  });

  return { ok: true, deviceToken, deviceId };
}

export function verifyPersistentDeviceToken(deviceToken: string, nowMs = Date.now()): boolean {
  if (!deviceToken) return false;
  const record = deviceStore.get(deviceToken);
  if (!record) return false;

  // TTL: token vencido é removido na hora, sem esperar uma limpeza periódica.
  if (record.expiresAt) {
    const expiresAtMs = Date.parse(record.expiresAt);
    if (Number.isFinite(expiresAtMs) && nowMs > expiresAtMs) {
      try {
        deviceStore.remove(deviceToken);
      } catch {
        // a remoção falhar não autoriza o token
      }
      lastTouchAt.delete(deviceToken);
      return false;
    }
  }

  // `last_used_at` é telemetria: no máximo uma escrita a cada 5 min por token.
  const previous = lastTouchAt.get(deviceToken) || 0;
  if (nowMs - previous >= TOUCH_INTERVAL_MS) {
    lastTouchAt.set(deviceToken, nowMs);
    try {
      deviceStore.touch?.(deviceToken, new Date(nowMs).toISOString());
    } catch {
      // Telemetria de uso não pode bloquear a autenticação.
    }
  }
  return true;
}

export function listPairedCompanionDevices(): CompanionDeviceRecord[] {
  return deviceStore.list();
}

export function revokePersistentDeviceToken(deviceToken: string): boolean {
  return deviceStore.remove(deviceToken);
}

/** Revoga por dispositivo. Nunca retorna o token. */
export function revokePersistentDeviceByDeviceId(deviceId: string): boolean {
  return deviceStore.removeByDeviceId(String(deviceId || ''));
}

export function buildActionableMobileNotification(
  id: string,
  title: string,
  body: string,
  severity: ActionableMobileNotification['severity'] = 'warning'
): ActionableMobileNotification {
  return {
    id,
    title,
    body,
    severity,
    actions: [
      { id: 'authorize', label: 'Autorizar' },
      { id: 'deny', label: 'Recusar' },
      { id: 'snooze_15m', label: 'Adiar 15 min' },
    ],
  };
}
