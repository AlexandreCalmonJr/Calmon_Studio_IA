/**
 * Normalização do áudio PCM16 que o Modo Live envia pelo WebSocket.
 *
 * O cliente captura 16 kHz mono e envia os frames crus para evitar o custo do
 * `MediaRecorder`/Opus. O servidor só precisa saber (a) que o turno é PCM,
 * (b) a taxa de amostragem para montar um WAV antes de transcrever e
 * (c) uma janela curta para transcrições parciais.
 */
import { LIVE_PCM_SAMPLE_RATE, encodePcm16Wav } from '../../frontend-antigo/shared/media/pcm.ts';

const PCM_MIME_TYPES = new Set(['audio/pcm', 'audio/l16', 'audio/x-pcm', 'audio/raw']);
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 48_000;

/** `true` para os aliases de PCM linear aceitos no turno Live. */
export function isPcmAudioMimeType(value: unknown): boolean {
  const base = String(value || '').split(';')[0].trim().toLowerCase();
  return PCM_MIME_TYPES.has(base);
}

/**
 * Resolve a taxa do turno. Prioriza `rate=` no mime (o cliente envia
 * `audio/pcm;rate=16000`), depois um `sample_rate` explícito, e por fim 16 kHz.
 */
export function resolvePcmSampleRate(mimeType: unknown, explicit?: unknown): number {
  const fromMime = /(?:^|;)\s*rate=(\d+)/i.exec(String(mimeType || ''));
  const candidates = [fromMime?.[1], explicit];
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isFinite(value) && value > 0) {
      return Math.min(MAX_SAMPLE_RATE, Math.max(MIN_SAMPLE_RATE, Math.round(value)));
    }
  }
  return LIVE_PCM_SAMPLE_RATE;
}

/** Empacota os frames PCM16 do turno em um WAV mono, formato aceito no STT. */
export function pcmChunksToWav(chunks: Uint8Array[], sampleRate: number): Uint8Array {
  return encodePcm16Wav(chunks, sampleRate, 1);
}

/**
 * Recorta a janela mais recente do turno (em ms) para transcrições parciais.
 * Evita reenviar minutos de áudio a cada parcial.
 */
export function pcmRecentWindow(
  chunks: Uint8Array[],
  sampleRate: number,
  windowMs: number
): Uint8Array {
  const maxBytes = Math.max(2, Math.round((sampleRate * 2 * windowMs) / 1000));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (total <= maxBytes) return encodePcm16Wav(chunks, sampleRate, 1);

  const sliced: Uint8Array[] = [];
  let remaining = maxBytes;
  for (let index = chunks.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const chunk = chunks[index];
    const take = Math.min(chunk.length, remaining);
    sliced.unshift(chunk.subarray(chunk.length - take));
    remaining -= take;
  }
  return encodePcm16Wav(sliced, sampleRate, 1);
}
