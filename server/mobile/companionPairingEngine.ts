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

const activeTickets = new Map<string, CompanionPairingTicket>();
const persistentDeviceTokens = new Map<string, { deviceId: string; deviceName: string; pairedAt: string }>();

export function createCompanionPairingTicket(
  hostUrl: string,
  ttlMs = 90_000
): CompanionPairingTicket {
  const rawCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const code = `${rawCode.slice(0, 4)}-${rawCode.slice(4, 8)}`;
  const pairingToken = crypto.randomBytes(24).toString('hex');
  const ticket: CompanionPairingTicket = {
    code,
    pairingToken,
    hostUrl: hostUrl.replace(/\/+$/, ''),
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

  ticket.used = true;
  const deviceId = `mob_${crypto.randomUUID().slice(0, 12)}`;
  const deviceToken = `dev_${crypto.randomBytes(32).toString('hex')}`;
  persistentDeviceTokens.set(deviceToken, {
    deviceId,
    deviceName: (deviceName || 'Celular').slice(0, 60),
    pairedAt: new Date(nowMs).toISOString(),
  });

  return { ok: true, deviceToken, deviceId };
}

export function verifyPersistentDeviceToken(deviceToken: string): boolean {
  return persistentDeviceTokens.has(deviceToken);
}

export function listPairedCompanionDevices(): Array<{
  deviceId: string;
  deviceName: string;
  pairedAt: string;
}> {
  return Array.from(persistentDeviceTokens.values());
}

export function revokePersistentDeviceToken(deviceToken: string): boolean {
  return persistentDeviceTokens.delete(deviceToken);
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
