import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccountStorageKey } from '../services/security/accountScope';
import { detectWakeWord } from '../services/voice/voiceCompanion';
import { notify } from '../shared/common/Toast';
import { usePageVisibility } from './usePageVisibility';

export const WAKE_WORD_PREF_KEY = 'calmon_pref_wake_word_enabled';
export const VOICE_AUTO_SPEAK_PREF_KEY = 'calmon_pref_voice_auto_speak';

export function getWakeWordEnabledPref(): boolean {
  try {
    return localStorage.getItem(getAccountStorageKey(WAKE_WORD_PREF_KEY)) === 'true';
  } catch {
    return false;
  }
}

export function setWakeWordEnabledPref(enabled: boolean): void {
  try {
    localStorage.setItem(getAccountStorageKey(WAKE_WORD_PREF_KEY), String(enabled));
    window.dispatchEvent(new Event('calmon_voice_prefs_changed'));
  } catch {}
}

export function getVoiceAutoSpeakPref(): boolean {
  try {
    const raw = localStorage.getItem(getAccountStorageKey(VOICE_AUTO_SPEAK_PREF_KEY));
    return raw !== null ? raw !== 'false' : true;
  } catch {
    return true;
  }
}

export function setVoiceAutoSpeakPref(enabled: boolean): void {
  try {
    localStorage.setItem(getAccountStorageKey(VOICE_AUTO_SPEAK_PREF_KEY), String(enabled));
    window.dispatchEvent(new Event('calmon_voice_prefs_changed'));
  } catch {}
}

export interface UseWakeWordListenerOptions {
  assistantName: string;
  paused: boolean;
  onWakeDetected: (payload: { command: string; triggerPhrase: string }) => void;
}

export interface UseWakeWordListenerReturn {
  enabled: boolean;
  supported: boolean;
  listening: boolean;
  permissionError: string | null;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
}

export interface SpeechRecognitionResultEventLike {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
}

export interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

export interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  const candidate = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof candidate === 'function' ? (candidate as SpeechRecognitionCtor) : null;
}

/** API de timers injetável para testar o ciclo de reinício sem depender do browser. */
export interface WakeWordTimers {
  setTimeout: (handler: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

export interface WakeWordSessionOptions {
  ctor: SpeechRecognitionCtor;
  timers: WakeWordTimers;
  lang: string;
  /** Atraso base entre sessões saudáveis do reconhecedor. */
  baseRestartDelayMs?: number;
  /** Teto do backoff quando o reconhecedor morre logo após iniciar. */
  maxRestartDelayMs?: number;
  /** Sessões mais curtas que isso contam como falha e aumentam o backoff. */
  minHealthySessionMs?: number;
  now?: () => number;
  onListeningChange?: (listening: boolean) => void;
  onResult?: (event: SpeechRecognitionResultEventLike) => void;
  onError?: (event: SpeechRecognitionErrorEventLike) => void;
}

export interface WakeWordSession {
  start: () => void;
  stop: () => void;
  isActive: () => boolean;
  getRestartDelayMs: () => number;
}

/**
 * Ciclo de vida do SpeechRecognition contínuo, sem React: uma única sessão por
 * vez, reinício com backoff (nunca em loop apertado) e liberação do microfone
 * no `stop`. Base testável do `useWakeWordListener`.
 */
export function createWakeWordSession({
  ctor,
  timers,
  lang,
  baseRestartDelayMs = 900,
  maxRestartDelayMs = 30_000,
  minHealthySessionMs = 8_000,
  now = () => Date.now(),
  onListeningChange,
  onResult,
  onError,
}: WakeWordSessionOptions): WakeWordSession {
  let active = false;
  let recognition: SpeechRecognitionInstance | null = null;
  let restartTimer: number | null = null;
  let restartDelay = baseRestartDelayMs;
  let startedAt = 0;
  let listening = false;

  const emitListening = (next: boolean) => {
    if (listening === next) return;
    listening = next;
    onListeningChange?.(next);
  };

  const clearRestartTimer = () => {
    if (restartTimer === null) return;
    timers.clearTimeout(restartTimer);
    restartTimer = null;
  };

  const disposeRecognition = () => {
    const rec = recognition;
    recognition = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.stop();
    } catch {}
  };

  const scheduleRestart = () => {
    if (!active || restartTimer !== null) return;
    const delay = restartDelay;
    if (now() - startedAt < minHealthySessionMs) {
      restartDelay = Math.min(restartDelay * 2, maxRestartDelayMs);
    } else {
      restartDelay = baseRestartDelayMs;
    }
    restartTimer = timers.setTimeout(() => {
      restartTimer = null;
      if (active) launch();
    }, delay);
  };

  const launch = () => {
    if (!active) return;
    disposeRecognition();
    try {
      const rec = new ctor();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (recognition !== rec || !active) return;
        startedAt = now();
        emitListening(true);
      };

      rec.onresult = (event) => {
        if (recognition !== rec || !active) return;
        // Resultado válido indica sessão saudável: volta ao atraso base.
        restartDelay = baseRestartDelayMs;
        onResult?.(event);
      };

      rec.onerror = (event) => {
        if (recognition !== rec || !active) return;
        onError?.(event);
      };

      rec.onend = () => {
        if (recognition !== rec) return;
        recognition = null;
        rec.onstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        emitListening(false);
        scheduleRestart();
      };

      recognition = rec;
      startedAt = now();
      rec.start();
    } catch {
      emitListening(false);
      scheduleRestart();
    }
  };

  return {
    start() {
      if (active) return;
      active = true;
      restartDelay = baseRestartDelayMs;
      launch();
    },
    stop() {
      if (!active && recognition === null && restartTimer === null) return;
      active = false;
      clearRestartTimer();
      disposeRecognition();
      emitListening(false);
    },
    isActive: () => active,
    getRestartDelayMs: () => restartDelay,
  };
}

const FATAL_WAKE_WORD_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'network',
  'audio-capture',
]);

function wakeWordErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Permita o uso do microfone no navegador para ativação por voz.';
    case 'network':
      return 'Serviço de reconhecimento de voz do navegador indisponível (erro network no Chromium).';
    case 'audio-capture':
      return 'Nenhum microfone detectado ou dispositivo ocupado (audio-capture).';
    default:
      return 'Falha no reconhecimento de voz contínuo.';
  }
}

/**
 * Escuta passiva por palavra de ativação ("Ei Calmon IA", "Oi Luna", etc.).
 * Pausa quando o HUD de voz está aberto (conflito de microfone) e quando a
 * página/janela não está visível, liberando o microfone nesses casos.
 */
export function useWakeWordListener({
  assistantName,
  paused,
  onWakeDetected,
}: UseWakeWordListenerOptions): UseWakeWordListenerReturn {
  const [enabled, setEnabledState] = useState<boolean>(() => getWakeWordEnabledPref());
  const [listening, setListening] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const pageVisible = usePageVisibility();

  const supported = Boolean(getSpeechRecognitionCtor());
  const onWakeRef = useRef(onWakeDetected);
  const assistantNameRef = useRef(assistantName);
  const pausedRef = useRef(paused);

  onWakeRef.current = onWakeDetected;
  assistantNameRef.current = assistantName;
  pausedRef.current = paused;

  useEffect(() => {
    const sync = () => setEnabledState(getWakeWordEnabledPref());
    window.addEventListener('calmon_voice_prefs_changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('calmon_voice_prefs_changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    // Oculto ou em pausa: nenhuma sessão ativa segura o microfone.
    if (!enabled || paused || !pageVisible) {
      setListening(false);
      return;
    }

    const SpeechRecognitionCtor = getSpeechRecognitionCtor();
    if (!SpeechRecognitionCtor) {
      setListening(false);
      setPermissionError('Reconhecimento contínuo indisponível neste navegador.');
      return;
    }

    let disposed = false;

    const session = createWakeWordSession({
      ctor: SpeechRecognitionCtor,
      timers: {
        setTimeout: (handler, ms) => window.setTimeout(handler, ms),
        clearTimeout: (id) => window.clearTimeout(id),
      },
      lang: 'pt-BR',
      onListeningChange: (next) => {
        if (!disposed) setListening(next);
      },
      onResult: (event) => {
        if (disposed || pausedRef.current) return;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const transcript = result?.[0]?.transcript || '';
          if (!transcript.trim()) continue;
          const detection = detectWakeWord(transcript, assistantNameRef.current);
          if (!detection.detected) continue;
          // Comando completo só dispara quando o trecho finaliza.
          if (!result.isFinal && detection.command) continue;
          session.stop();
          onWakeRef.current({
            command: detection.command,
            triggerPhrase: detection.triggerPhrase || `Ei ${assistantNameRef.current}`,
          });
          return;
        }
      },
      onError: (event) => {
        if (disposed) return;
        const errCode = event?.error || 'unknown';
        const errMsg = event?.message ? ` (${event.message})` : '';
        console.warn(`[WakeWord] SpeechRecognition error: ${errCode}${errMsg}`);
        if (!FATAL_WAKE_WORD_ERRORS.has(errCode)) {
          setListening(false);
          return;
        }
        setPermissionError(wakeWordErrorMessage(errCode));
        session.stop();
        setWakeWordEnabledPref(false);
        setEnabledState(false);
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          notify('Permissão de microfone bloqueada pelo navegador.', 'warning');
        }
      },
    });

    setPermissionError(null);
    session.start();

    return () => {
      disposed = true;
      session.stop();
    };
    // `assistantName` é lido de ref: mudar o nome não reinicia o microfone.
  }, [enabled, paused, pageVisible]);

  const setEnabled = useCallback(
    (next: boolean) => {
      if (next && !getSpeechRecognitionCtor()) {
        setWakeWordEnabledPref(false);
        setEnabledState(false);
        notify(
          `A escuta contínua por microfone depende do Chrome/Edge com permissão de áudio. Você ainda pode clicar em "Ei ${assistantName}" a qualquer momento.`,
          'info'
        );
        return;
      }
      setPermissionError(null);
      setWakeWordEnabledPref(next);
      setEnabledState(next);
      notify(
        next
          ? `Escuta ativa: diga "Ei ${assistantName}" a qualquer momento.`
          : `Escuta por palavra de ativação pausada.`,
        'info'
      );
    },
    [assistantName]
  );

  const toggle = useCallback(() => {
    setEnabled(!enabled);
  }, [enabled, setEnabled]);

  return {
    enabled,
    supported,
    listening,
    permissionError,
    setEnabled,
    toggle,
  };
}
