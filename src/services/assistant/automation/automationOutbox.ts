/**
 * A5 — Cliente da outbox de automações.
 *
 * Ações de dispositivo (volume, mídia, bloqueio, abrir app) nunca rodam no
 * servidor: ficam pendentes até o HUD/desktop executar via bridge e confirmar.
 */
import { apiFetch } from '../../chat/sessionTransport';
import { API_BASE } from '../../api/client';

export interface AutomationOutboxPayload {
  type: 'openApp' | 'volume' | 'lockWorkstation' | 'mediaKey';
  target?: string;
  direction?: 'up' | 'down' | 'mute';
  key?: 'next' | 'prev' | 'play_pause';
}

export interface AutomationOutboxAction {
  id: string;
  actionKind: string;
  payload: AutomationOutboxPayload | null;
  createdAt: string;
}

export interface CalmonDesktopBridge {
  openAllowedApp?: (target: string) => Promise<unknown>;
  setSystemVolume?: (direction: string) => Promise<unknown>;
  sendMediaKey?: (key: string) => Promise<unknown>;
  lockWorkstation?: () => Promise<unknown>;
}

const SAFE_TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._:/?=&-]{0,199}$/;

export function getCalmonDesktopBridge(): CalmonDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { calmonDesktop?: CalmonDesktopBridge }).calmonDesktop;
  return bridge || null;
}

export function isDesktopBridgeAvailable(): boolean {
  return getCalmonDesktopBridge() !== null;
}

/** Aviso usado quando uma ação de dispositivo é pedida fora do app desktop. */
export const DESKTOP_ONLY_MESSAGE =
  'Esta ação precisa do app desktop. Abra o Calmon Studio no PC para executar.';

/** Aviso usado quando a aprovação chega sem app desktop aberto. */
export const DESKTOP_PENDING_MESSAGE =
  'Ação aprovada. Ela será executada quando o app desktop estiver aberto.';

export interface DrainResult {
  executed: number;
  failed: number;
  desktopUnavailable: boolean;
}

export function isValidOutboxPayload(payload: unknown): payload is AutomationOutboxPayload {
  if (!payload || typeof payload !== 'object') return false;
  const record = payload as Record<string, unknown>;
  switch (record.type) {
    case 'openApp':
      return typeof record.target === 'string' && SAFE_TARGET_RE.test(record.target);
    case 'volume':
      return record.direction === 'up' || record.direction === 'down' || record.direction === 'mute';
    case 'mediaKey':
      return record.key === 'next' || record.key === 'prev' || record.key === 'play_pause';
    case 'lockWorkstation':
      return true;
    default:
      return false;
  }
}

export async function listAutomationOutbox(limit = 20): Promise<AutomationOutboxAction[]> {
  try {
    const res = await apiFetch(
      `${API_BASE}/assistant/automations/outbox?limit=${encodeURIComponent(limit)}`
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { actions?: AutomationOutboxAction[] };
    return Array.isArray(data.actions) ? data.actions : [];
  } catch {
    return [];
  }
}

export async function ackAutomationOutbox(
  id: string,
  status: 'delivered' | 'acked' | 'failed'
): Promise<boolean> {
  if (!/^aout_[A-Za-z0-9_-]{1,96}$/.test(String(id || ''))) return false;
  if (status !== 'delivered' && status !== 'acked' && status !== 'failed') return false;
  try {
    const res = await apiFetch(
      `${API_BASE}/assistant/automations/outbox/${encodeURIComponent(id)}/ack`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function executeWithBridge(
  bridge: CalmonDesktopBridge,
  payload: AutomationOutboxPayload
): Promise<boolean> {
  switch (payload.type) {
    case 'openApp':
      if (!bridge.openAllowedApp) return false;
      await bridge.openAllowedApp(payload.target || '');
      return true;
    case 'volume':
      if (!bridge.setSystemVolume) return false;
      await bridge.setSystemVolume(payload.direction || 'mute');
      return true;
    case 'mediaKey':
      if (!bridge.sendMediaKey) return false;
      await bridge.sendMediaKey(payload.key || 'play_pause');
      return true;
    case 'lockWorkstation':
      if (!bridge.lockWorkstation) return false;
      await bridge.lockWorkstation();
      return true;
    default:
      return false;
  }
}

/**
 * Executa e confirma as ações pendentes. Sem bridge (navegador puro) nada é
 * consumido, então o desktop pode processar depois.
 */
export async function drainAutomationOutbox(): Promise<DrainResult> {
  const bridge = getCalmonDesktopBridge();
  if (!bridge) return { executed: 0, failed: 0, desktopUnavailable: true };

  const actions = await listAutomationOutbox(20);
  let executed = 0;
  let failed = 0;

  for (const action of actions) {
    if (!isValidOutboxPayload(action.payload)) {
      if (await ackAutomationOutbox(action.id, 'failed')) failed += 1;
      continue;
    }
    try {
      const ok = await executeWithBridge(bridge, action.payload);
      if (await ackAutomationOutbox(action.id, ok ? 'acked' : 'failed')) {
        if (ok) executed += 1;
        else failed += 1;
      }
    } catch {
      if (await ackAutomationOutbox(action.id, 'failed')) failed += 1;
    }
  }

  return { executed, failed, desktopUnavailable: false };
}
