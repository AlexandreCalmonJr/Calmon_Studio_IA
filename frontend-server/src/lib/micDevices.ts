/**
 * Seleção do microfone do Modo Live.
 *
 * Guarda o `deviceId` escolhido no navegador e monta as constraints usadas
 * tanto pela captura principal quanto pelo monitor de barge-in.
 */

const STORAGE_KEY = 'calmon_new_ui_live_mic_device';

export interface MicDevice {
  deviceId: string;
  label: string;
}

export function getPreferredMicId(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setPreferredMicId(deviceId: string): void {
  try {
    if (deviceId) localStorage.setItem(STORAGE_KEY, deviceId);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage indisponível: vale só para a sessão em memória
  }
}

/** Lista as entradas de áudio (rótulos só aparecem após a permissão). */
export async function listMicDevices(): Promise<MicDevice[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === 'audioinput')
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Microfone ${index + 1}`,
    }));
}

/** Constraints padrão do Modo Live, fixando o dispositivo quando escolhido. */
export function micConstraints(deviceId = getPreferredMicId()): MediaTrackConstraints {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
}
