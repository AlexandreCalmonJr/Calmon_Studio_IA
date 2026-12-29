/**
 * Fallback de fala via Web Speech API.
 *
 * Usado quando o servidor de TTS não devolve áudio (offline, sem chave de
 * provedor, sidecar Python indisponível ou resposta em formato legado).
 * Garante que o assistente nunca fique mudo em navegador/desktop.
 */

export function isBrowserSpeechAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function pickPtBrVoice(): SpeechSynthesisVoice | null {
  if (!isBrowserSpeechAvailable()) return null;
  try {
    const voices = window.speechSynthesis.getVoices();
    return (
      voices.find((voice) => voice.lang?.toLowerCase() === 'pt-br') ||
      voices.find((voice) => voice.lang?.toLowerCase().startsWith('pt')) ||
      null
    );
  } catch {
    return null;
  }
}

export function cancelBrowserSpeech(): void {
  if (!isBrowserSpeechAvailable()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ambiente sem suporte pleno
  }
}

export function speakWithBrowserSynthesis(
  text: string,
  options?: { rate?: number; pitch?: number; volume?: number }
): Promise<void> {
  const clean = String(text || '').trim();
  if (!clean || !isBrowserSpeechAvailable()) return Promise.resolve();

  return new Promise<void>((resolve) => {
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      const voice = pickPtBrVoice();
      if (voice) utterance.voice = voice;
      utterance.lang = 'pt-BR';
      utterance.rate = Math.min(1.6, Math.max(0.7, options?.rate ?? 1));
      utterance.pitch = Math.min(1.6, Math.max(0.6, options?.pitch ?? 1));
      utterance.volume = Math.min(1, Math.max(0, options?.volume ?? 1));
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      window.speechSynthesis.speak(utterance);
      // Algumas engines não disparam `onend`; evita travar a fila de fala.
      const estimatedMs = Math.min(45_000, 2_500 + clean.length * 60);
      window.setTimeout(resolve, estimatedMs);
    } catch {
      resolve();
    }
  });
}

/** Normaliza respostas de TTS (camelCase e snake_case) para um único formato. */
export function extractTtsAudio(payload: unknown): { audioBase64: string | null; mimeType: string } {
  const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const rawAudio = record.audioBase64 ?? record.audio_base64 ?? null;
  const audioBase64 = typeof rawAudio === 'string' && rawAudio.trim() ? rawAudio : null;
  const mimeType = String(record.mimeType ?? record.mime_type ?? 'audio/mpeg');
  return { audioBase64, mimeType };
}

// --- Reprodução de áudio via WebAudio -------------------------------------
// Um AudioContext "desbloqueado" por um gesto do usuário ignora a política de
// autoplay do Chromium, permitindo tocar a voz neural (servidor) em vez de cair
// sempre para a voz nativa do sistema.

let sharedAudioContext: AudioContext | null = null;
let activeSource: AudioBufferSourceNode | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext) {
    try {
      sharedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioContext;
}

/** Chame em um gesto do usuário (clique/tecla) para liberar a reprodução. */
export function primeAudioPlayback(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

export function stopAudioPlayback(): void {
  if (!activeSource) return;
  try {
    activeSource.stop();
  } catch {
    // fonte já encerrada
  }
  activeSource = null;
}

/**
 * Decodifica e toca áudio base64 (mp3/wav) via WebAudio.
 * Retorna `false` quando o navegador não suporta decodificação/reprodução,
 * permitindo o fallback para a voz nativa.
 */
export async function playAudioBase64(
  audioBase64: string,
  mimeType: string = 'audio/mpeg',
  playbackRate: number = 1
): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx || !audioBase64) return false;
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = Math.min(2, Math.max(0.5, playbackRate || 1));
    source.connect(ctx.destination);
    activeSource = source;
    await new Promise<void>((resolve) => {
      source.onended = () => {
        if (activeSource === source) activeSource = null;
        resolve();
      };
      try {
        source.start();
      } catch {
        resolve();
      }
    });
    return true;
  } catch {
    void mimeType;
    return false;
  }
}
