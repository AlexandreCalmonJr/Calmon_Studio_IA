/**
 * Detecção de capacidade do modo Live (F3).
 *
 * O HUD só tenta o transporte Live quando o ambiente permite; caso contrário
 * mantém o caminho atual (Web Speech + SSE) sem mudar a experiência.
 *
 * Preferência do usuário em `localStorage.calmon_live_voice_enabled`:
 *   - ausente / "auto" → tenta Live e cai no fallback se falhar;
 *   - "off" → nunca tenta;
 *   - "on" → tenta (o fallback continua valendo em caso de falha).
 */
export type LiveCapabilityReason =
  | 'no_window'
  | 'no_websocket'
  | 'insecure_context'
  | 'no_media_devices'
  | 'disabled_by_flag';

export interface LiveCapability {
  available: boolean;
  reason?: LiveCapabilityReason;
}

export const LIVE_VOICE_FLAG_KEY = 'calmon_live_voice_enabled';

export type LiveVoicePreference = 'auto' | 'on' | 'off';

export function readLiveVoicePreference(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : null
): LiveVoicePreference {
  try {
    const raw = String(storage?.getItem(LIVE_VOICE_FLAG_KEY) || '').trim().toLowerCase();
    if (raw === 'off') return 'off';
    if (raw === 'on') return 'on';
    return 'auto';
  } catch {
    return 'auto';
  }
}

/** Ambiente mínimo para o transporte Live (WebSocket + microfone). */
export function evaluateLiveCapability(input: {
  hasWindow: boolean;
  isSecureContext: boolean;
  hostname: string;
  hasWebSocket: boolean;
  hasMediaDevices: boolean;
  preference: LiveVoicePreference;
}): LiveCapability {
  if (!input.hasWindow) return { available: false, reason: 'no_window' };
  if (input.preference === 'off') return { available: false, reason: 'disabled_by_flag' };
  const isLocalHost = input.hostname === 'localhost' || input.hostname === '127.0.0.1';
  if (!input.isSecureContext && !isLocalHost) {
    return { available: false, reason: 'insecure_context' };
  }
  if (!input.hasWebSocket) return { available: false, reason: 'no_websocket' };
  if (!input.hasMediaDevices) return { available: false, reason: 'no_media_devices' };
  return { available: true };
}

export function detectLiveVoiceCapability(): LiveCapability {
  if (typeof window === 'undefined') return { available: false, reason: 'no_window' };
  return evaluateLiveCapability({
    hasWindow: true,
    isSecureContext: Boolean(window.isSecureContext),
    hostname: String(window.location?.hostname || ''),
    hasWebSocket: typeof WebSocket !== 'undefined',
    hasMediaDevices: Boolean(navigator.mediaDevices?.getUserMedia),
    preference: readLiveVoicePreference(),
  });
}
