/**
 * Preferências locais do assistente e do Modo Live.
 *
 * Fonte única do painel Assistente & Live (Configurações) e do HUD do Modo
 * Live: os dois leem e gravam a mesma chave de localStorage, então mudar a
 * configuração vale imediatamente no próximo turno.
 */

export type ResponseStyle = 'Conciso' | 'Equilibrado' | 'Detalhado';
export type HudDensity = 'Foco' | 'Completo';
export type VoiceTransport = 'Auto' | 'Live' | 'Navegador';
/** Idioma esperado do áudio do usuário (STT e Web Speech). */
export type AudioLanguage = 'pt' | 'en' | 'es';

export interface AssistantLivePrefs {
  continuousListening: boolean;
  speakReplies: boolean;
  responseStyle: ResponseStyle;
  vadPauseMs: string;
  bargeIn: boolean;
  hudDensity: HudDensity;
  showTelemetry: boolean;
  voiceTransport: VoiceTransport;
  audioLanguage: AudioLanguage;
  /** Voz do TTS; vazio = automática pelo idioma do áudio. */
  voiceId: string;
  greeting: string;
}

/** Voz padrão do Kokoro por idioma do áudio (nomes carregam o idioma). */
export const KOKORO_VOICE_BY_LANGUAGE: Record<AudioLanguage, string> = {
  pt: 'pf_dora',
  en: 'af_heart',
  es: 'ef_dora',
};

/** Voz efetiva do TTS: a escolhida pelo usuário ou a padrão do idioma. */
export function resolveTtsVoice(
  prefs: Pick<AssistantLivePrefs, 'audioLanguage' | 'voiceId'>
): string {
  const explicit = String(prefs.voiceId || '').trim();
  if (explicit) return explicit;
  return KOKORO_VOICE_BY_LANGUAGE[prefs.audioLanguage] || 'pf_dora';
}

export const ASSISTANT_LIVE_STORAGE_KEY = 'calmon_new_ui_assistant_live';

export const ASSISTANT_LIVE_DEFAULTS: AssistantLivePrefs = {
  continuousListening: true,
  speakReplies: true,
  responseStyle: 'Equilibrado',
  vadPauseMs: '1200',
  bargeIn: true,
  hudDensity: 'Foco',
  showTelemetry: false,
  voiceTransport: 'Auto',
  audioLanguage: 'pt',
  voiceId: '',
  greeting: '',
};

/** Lê as preferências com fallback para os defaults em storage indisponível. */
export function loadAssistantLivePrefs(): AssistantLivePrefs {
  try {
    const raw = localStorage.getItem(ASSISTANT_LIVE_STORAGE_KEY);
    return raw
      ? { ...ASSISTANT_LIVE_DEFAULTS, ...(JSON.parse(raw) as Partial<AssistantLivePrefs>) }
      : ASSISTANT_LIVE_DEFAULTS;
  } catch {
    return ASSISTANT_LIVE_DEFAULTS;
  }
}

export function saveAssistantLivePrefs(prefs: AssistantLivePrefs): void {
  try {
    localStorage.setItem(ASSISTANT_LIVE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // storage indisponível (modo privado): vale só a sessão atual
  }
}
