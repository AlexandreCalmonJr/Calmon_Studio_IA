import crypto from 'node:crypto';

export interface CompanionPairingTicket {
  code: string;
  pairingToken: string;
  hostUrl: string;
  expiresAtMs: number;
  used: boolean;
  /**
   * Usuário que autorizou o pareamento (sessão que criou o bilhete). Quando o
   * fluxo não tem sessão, o chamador deve passar explicitamente o admin local.
   */
  ownerUserId: string;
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
  /**
   * Dono do dispositivo. Ausente apenas em registros legados gravados antes do
   * vínculo de dono; a política de migração está em
   * {@link LEGACY_COMPANION_OWNER_USER_ID}.
   */
  ownerUserId?: string;
  lastUsedAt?: string;
  /** Fim da validade do token (ISO). Tokens antigos sem valor continuam válidos. */
  expiresAt?: string;
}

/**
 * Política explícita para registros legados (sem `owner_user_id`): antes deste
 * vínculo todo companion era tratado implicitamente como admin local. Na
 * primeira verificação o registro é vinculado ao usuário `admin` local (uma
 * única vez, de forma idempotente) e continua sujeito a TTL/revogação e à
 * identidade restrita de companion. Dispositivos novos sempre recebem o dono
 * real que autorizou o pareamento.
 */
export const LEGACY_COMPANION_OWNER_USER_ID = 'admin';

/** Situação do dono consultada no diretório de usuários do servidor. */
export type CompanionOwnerStatus = 'active' | 'inactive' | 'missing';
export type CompanionOwnerResolver = (ownerUserId: string) => CompanionOwnerStatus;

export type CompanionAuthFailureReason =
  | 'missing_token'
  | 'unknown_device'
  | 'expired'
  | 'owner_missing'
  | 'owner_inactive';

export interface VerifiedCompanionDevice extends CompanionDeviceRecord {
  ownerUserId: string;
}

export type CompanionAuthResult =
  | {
      ok: true;
      status: 'authorized';
      device: VerifiedCompanionDevice;
      /** true quando um registro legado foi vinculado ao admin local agora. */
      legacyOwnerAssigned: boolean;
    }
  | {
      ok: false;
      status: 'denied';
      reason: CompanionAuthFailureReason;
      deviceId?: string;
      ownerUserId?: string;
    };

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
  /** Vincula um registro legado ao seu dono (migração única e idempotente). */
  updateOwner?(token: string, ownerUserId: string): void;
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
    updateOwner(token, ownerUserId) {
      const record = tokens.get(token);
      if (record) tokens.set(token, { ...record, ownerUserId });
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
  ttlMs = 90_000,
  ownerUserId = LEGACY_COMPANION_OWNER_USER_ID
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
    ownerUserId: String(ownerUserId || LEGACY_COMPANION_OWNER_USER_ID),
  };
  activeTickets.set(pairingToken, ticket);
  return ticket;
}

export function exchangePairingTicketForDeviceToken(
  pairingToken: string,
  deviceName: string,
  nowMs = Date.now()
): { ok: true; deviceToken: string; deviceId: string; ownerUserId: string } | { ok: false; reason: string } {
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
  const ownerUserId = ticket.ownerUserId;
  deviceStore.upsert(deviceToken, {
    deviceId,
    deviceName: (deviceName || 'Celular').slice(0, 60),
    pairedAt,
    ownerUserId,
    lastUsedAt: pairedAt,
    expiresAt,
  });

  return { ok: true, deviceToken, deviceId, ownerUserId };
}

/**
 * Autentica um token de companion resolvendo o dono no diretório de usuários.
 *
 * Regras (além de TTL e revogação):
 * - dono inexistente ou inativo → recusa;
 * - registro legado sem dono → vincula ao admin local uma única vez
 *   (ver {@link LEGACY_COMPANION_OWNER_USER_ID});
 * - `last_used_at` é telemetria e nunca decide a autenticação.
 */
export function authenticateCompanionDevice(
  deviceToken: string,
  options: { resolveOwner: CompanionOwnerResolver; nowMs?: number }
): CompanionAuthResult {
  if (!deviceToken) return { ok: false, status: 'denied', reason: 'missing_token' };
  const record = deviceStore.get(deviceToken);
  if (!record) return { ok: false, status: 'denied', reason: 'unknown_device' };

  const nowMs = options.nowMs ?? Date.now();
  const deviceRef = { deviceId: record.deviceId, ownerUserId: record.ownerUserId };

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
      return { ok: false, status: 'denied', reason: 'expired', ...deviceRef };
    }
  }

  const legacyOwnerAssigned = !record.ownerUserId;
  const ownerUserId = record.ownerUserId || LEGACY_COMPANION_OWNER_USER_ID;
  let ownerStatus: CompanionOwnerStatus;
  try {
    ownerStatus = options.resolveOwner(ownerUserId);
  } catch {
    ownerStatus = 'missing';
  }
  if (ownerStatus === 'missing') {
    return { ok: false, status: 'denied', reason: 'owner_missing', deviceId: record.deviceId, ownerUserId };
  }
  if (ownerStatus !== 'active') {
    return { ok: false, status: 'denied', reason: 'owner_inactive', deviceId: record.deviceId, ownerUserId };
  }

  if (legacyOwnerAssigned) {
    try {
      deviceStore.updateOwner?.(deviceToken, ownerUserId);
    } catch {
      // A vinculação é migração; se falhar, o registro volta a ser legado.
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

  return {
    ok: true,
    status: 'authorized',
    device: { ...record, ownerUserId },
    legacyOwnerAssigned,
  };
}

/** Atalho booleano; exige o resolvedor para nunca pular a checagem do dono. */
export function verifyPersistentDeviceToken(
  deviceToken: string,
  resolveOwner: CompanionOwnerResolver,
  nowMs = Date.now()
): boolean {
  return authenticateCompanionDevice(deviceToken, { resolveOwner, nowMs }).ok;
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
