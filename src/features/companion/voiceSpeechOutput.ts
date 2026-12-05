/**
 * Saída de voz do Modo Live: TTS neural em streaming por sentença + fallback
 * Web Speech, além das preferências de voz e do chime de ativação.
 *
 * Fica fora do `VoiceLiveHudModal` para não engordar o god file e para permitir
 * que outros pontos do HUD reutilizem `stopSpeaking()`/`readVoiceSettings()`
 * sem depender de estado React.
 */
import { synthesizeVoiceAudio } from '../../services/api';
import { getAccountStorageKey } from '../../services/security/accountScope';
import {
  SpeechStreamPlayer,
  type SpeechAudioElement,
} from '../../services/assistant/voice/speechStreamPlayer';

export interface VoiceOutputSettings {
  voice: string;
  speed: number;
  model: string;
  vadPauseMs: number;
}

export function playcalmonChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(523.25, now); // C5
    osc1.frequency.exponentialRampToValueAtTime(783.99, now + 0.14); // G5
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.exponentialRampToValueAtTime(0.12, now + 0.03);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.3);
  } catch {
    // Web Audio bloqueado antes de gesto do usuário
  }
}

function pickNaturalBrowserVoice(lang: 'pt-BR' | 'en-US'): SpeechSynthesisVoice | null {
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    const prefix = lang.toLowerCase().split('-')[0];
    const matching = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    const pool = matching.length > 0 ? matching : voices;
    const preferred = pool.find((v) =>
      /google|microsoft|natural|neural|luciana|francisca|maria|fernanda/i.test(v.name)
    );
    const nonRobotic = pool.find((v) => !/espeak|mbrola/i.test(v.name));
    return preferred || nonRobotic || pool[0] || null;
  } catch {
    return null;
  }
}

export function readVoiceSettings(): VoiceOutputSettings {
  try {
    const raw = localStorage.getItem(getAccountStorageKey('calmon_openbot_general_settings'));
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        voice: typeof parsed.selectedVoice === 'string' ? parsed.selectedVoice : 'female_1',
        speed: typeof parsed.speechSpeed === 'number' ? parsed.speechSpeed : 1.0,
        model: typeof parsed.ttsModel === 'string' ? parsed.ttsModel : 'edge_neural',
        vadPauseMs: Math.max(
          700,
          Math.min(4000, Math.round((Number(parsed.vadPauseSeconds) || 1.5) * 1000))
        ),
      };
    }
  } catch {
    // defaults
  }
  return { voice: 'female_1', speed: 1.0, model: 'edge_neural', vadPauseMs: 1500 };
}

let activeSpeechPlayer: SpeechStreamPlayer | null = null;

/** Interrompe TTS neural em streaming e Web Speech (usado no barge-in). */
export function stopSpeaking(): void {
  if (typeof window === 'undefined') return;
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
  activeSpeechPlayer?.stop();
  activeSpeechPlayer = null;
}

export async function speakText(text: string, lang: 'pt-BR' | 'en-US'): Promise<void> {
  // Uma resposta nova substitui a anterior em vez de sobrepor áudios.
  stopSpeaking();
  const prefs = readVoiceSettings();
  if (prefs.model !== 'webspeech') {
    try {
      const player = new SpeechStreamPlayer({
        synthesize: async (chunk) => {
          const result = await synthesizeVoiceAudio(chunk, {
            voice: prefs.voice,
            speed: prefs.speed,
            model: prefs.model,
          }).catch(() => null);
          if (!result || result.fallback || !result.audio_base64) return null;
          return {
            audio_base64: result.audio_base64,
            mime_type: result.mime_type || 'audio/mpeg',
          };
        },
        createAudio: (src) => new Audio(src) as unknown as SpeechAudioElement,
      });
      activeSpeechPlayer = player;
      try {
        // A primeira sentença toca enquanto as próximas ainda sintetizam.
        if (await player.play(text)) return;
      } finally {
        if (activeSpeechPlayer === player) activeSpeechPlayer = null;
      }
    } catch {
      // segue para Web Speech fallback
    }
  }

  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    await new Promise<void>((resolve) => {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.rate = prefs.speed;
      utter.pitch = 1.0;
      const voice = pickNaturalBrowserVoice(lang);
      if (voice) utter.voice = voice;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  } catch {
    // ignore speech synthesis fallback
  }
}
