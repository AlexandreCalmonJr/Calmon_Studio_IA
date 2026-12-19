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
  greeting: string;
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
