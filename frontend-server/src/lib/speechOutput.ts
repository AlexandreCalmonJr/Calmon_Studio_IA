/**
 * Saída de voz do Modo Live do frontend novo.
 *
 * Tenta o TTS do backend (`POST /voice/tts`) em streaming por sentença para a
 * primeira frase tocar enquanto as próximas sintetizam; quando o backend não
 * devolve áudio (ou o transporte escolhido é o navegador), cai para
 * `speechSynthesis`. `stopSpeaking()` corta os dois caminhos no barge-in.
 */
import { apiJson } from './api';
import { loadAssistantLivePrefs, resolveTtsVoice } from './livePrefs';
import { SpeechStreamPlayer, type SpeechAudioElement } from './speechStreamPlayer';

interface TtsResponse {
  audio_base64?: string | null;
  mime_type?: string;
  provider?: string;
  fallback?: boolean;
}

let activePlayer: SpeechStreamPlayer | null = null;

/** Interrompe o TTS do backend e o Web Speech (usado no barge-in). */
export function stopSpeaking(): void {
  if (typeof window === 'undefined') return;
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
  activePlayer?.stop();
  activePlayer = null;
}

function pickNaturalBrowserVoice(
  lang: 'pt-BR' | 'en-US' | 'es-ES'
): SpeechSynthesisVoice | null {
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    const prefix = lang.toLowerCase().split('-')[0];
    const matching = voices.filter((voice) => voice.lang.toLowerCase().startsWith(prefix));
    const pool = matching.length > 0 ? matching : voices;
    const preferred = pool.find((voice) =>
      /google|microsoft|natural|neural|luciana|francisca|maria|fernanda/i.test(voice.name)
    );
    const nonRobotic = pool.find((voice) => !/espeak|mbrola/i.test(voice.name));
    return preferred || nonRobotic || pool[0] || null;
  } catch {
    return null;
  }
}

/**
 * Fala o texto conforme as preferências do painel Assistente & Live.
 * Nunca lança: voz é sempre best-effort em relação ao turno do assistente.
 */
export async function speakText(
  text: string,
  lang: 'pt-BR' | 'en-US' | 'es-ES' = 'pt-BR'
): Promise<void> {
  const clean = String(text || '').trim();
  if (!clean || typeof window === 'undefined') return;

  stopSpeaking();
  const prefs = loadAssistantLivePrefs();
  if (!prefs.speakReplies) return;

  if (prefs.voiceTransport !== 'Navegador') {
    try {
      // Fatiamento oficial do servidor (mesma regra do /voice/tts); o local é reserva.
      let serverSentences: string[] | null = null;
      try {
        const split = await apiJson<{ sentences?: string[] }>('/voice/tts/sentences', {
          method: 'POST',
          body: JSON.stringify({ text: clean }),
        });
        if (Array.isArray(split.sentences) && split.sentences.length > 0) {
          serverSentences = split.sentences;
        }
      } catch {
        // split local abaixo
      }

      const player = new SpeechStreamPlayer({
        splitText: serverSentences ? () => serverSentences! : undefined,
        synthesize: async (chunk) => {
          const result = await apiJson<TtsResponse>('/voice/tts', {
            method: 'POST',
            // A voz define o idioma no Kokoro: sem ela o texto PT sairia em inglês.
            body: JSON.stringify({
              text: chunk,
              model: 'kokoro_local',
              voice: resolveTtsVoice(prefs),
            }),
          }).catch(() => null);
          if (!result?.audio_base64 || result.fallback) return null;
          return {
            audio_base64: result.audio_base64,
            mime_type: result.mime_type || 'audio/mpeg',
          };
        },
        createAudio: (src) => new Audio(src) as unknown as SpeechAudioElement,
      });
      activePlayer = player;
      try {
        if (await player.play(clean)) return;
      } finally {
        if (activePlayer === player) activePlayer = null;
      }
    } catch {
      // segue para o Web Speech
    }
  }

  try {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = lang;
      utterance.pitch = 1;
      const voice = pickNaturalBrowserVoice(lang);
      if (voice) utterance.voice = voice;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      window.speechSynthesis.speak(utterance);
    });
  } catch {
    // voz indisponível neste navegador
  }
}
