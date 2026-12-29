/**
 * Diagnóstico de acesso ao microfone.
 *
 * Centraliza a decisão "o microfone pode ser capturado neste ambiente?" e a
 * tradução dos erros do `getUserMedia` em mensagens acionáveis em pt-BR.
 *
 * Contexto importante no desktop (WebView2): a página roda em
 * `http://tauri.localhost` (contexto seguro) e a permissão do WebView2 é
 * respondida pelo shell Tauri; quando o Windows bloqueia o microfone para
 * apps da área de trabalho, o erro chega como `NotAllowedError` mesmo com o
 * WebView liberado. Por isso a mensagem cita as Configurações do Windows.
 */

export type MicrophoneSupportReason = 'no_media_devices' | 'insecure_context' | 'unsupported';

export interface MicrophoneSupport {
  supported: boolean;
  reason?: MicrophoneSupportReason;
  /** Mensagem pronta para a UI quando `supported` é falso. */
  message: string;
}

const WINDOWS_MIC_HINT =
  'Permita o microfone em Configurações do Windows → Privacidade e segurança → Microfone ' +
  '(ative "Acesso ao microfone" e "Permitir que aplicativos da área de trabalho acessem o microfone").';

function isLocalHostname(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
}

/**
 * Decisão pura (sem globais) para testar o diagnóstico.
 *
 * `navigator.mediaDevices` só existe em contexto seguro; quando ele falta,
 * separamos "contexto inseguro" de "WebView sem suporte" para a mensagem certa.
 */
export function evaluateMicrophoneSupport(input: {
  hasMediaDevices: boolean;
  hasGetUserMedia: boolean;
  isSecureContext: boolean;
  hostname: string;
}): MicrophoneSupport {
  const mediaAvailable = input.hasMediaDevices && input.hasGetUserMedia;
  if (mediaAvailable) return { supported: true, message: '' };

  if (!input.isSecureContext && !isLocalHostname(input.hostname)) {
    return {
      supported: false,
      reason: 'insecure_context',
      message:
        'O microfone exige um contexto seguro (HTTPS ou localhost). Abra o Calmon Studio pelo app desktop ou por http://127.0.0.1.',
    };
  }

  return {
    supported: false,
    reason: 'no_media_devices',
    message:
      'Este WebView não expõe acesso ao microfone. Atualize o WebView2/Edge ou use o Calmon no navegador.',
  };
}

/** Lê o ambiente atual. Seguro para SSR/Node (devolve "indisponível"). */
export function getMicrophoneSupport(): MicrophoneSupport {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return {
      supported: false,
      reason: 'unsupported',
      message: 'Microfone indisponível fora do navegador.',
    };
  }
  return evaluateMicrophoneSupport({
    hasMediaDevices: Boolean(navigator.mediaDevices),
    hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
    isSecureContext: Boolean(window.isSecureContext),
    hostname: String(window.location?.hostname || ''),
  });
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return String((error as { name?: unknown }).name || '');
  }
  return '';
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/**
 * Traduz o erro do `getUserMedia`/MediaRecorder em uma mensagem clara.
 * Nunca lança: entradas desconhecidas caem no texto genérico.
 */
export function describeMicrophoneError(error: unknown): string {
  const name = errorName(error);
  const detail = errorDetail(error).trim();

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return `Microfone bloqueado. ${WINDOWS_MIC_HINT}`;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nenhum microfone encontrado. Conecte um microfone e tente novamente.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'O microfone está em uso por outro aplicativo. Feche outros apps que gravam áudio e tente novamente.';
    case 'OverconstrainedError':
      return 'O microfone não suporta a configuração de áudio solicitada. Tente outro dispositivo.';
    case 'AbortError':
      return 'A captura de áudio foi interrompida. Tente novamente.';
    default:
      return detail
        ? `Não foi possível acessar o microfone (${name || 'erro'}): ${detail}`
        : `Não foi possível acessar o microfone. ${WINDOWS_MIC_HINT}`;
  }
}
