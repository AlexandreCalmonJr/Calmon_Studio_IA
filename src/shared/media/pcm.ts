/**
 * Utilidades de PCM16 usadas pelo Modo Live local.
 *
 * O caminho "sem nuvem" captura o microfone em PCM16 mono e envia os frames
 * crus pelo WebSocket. O WAV só é montado no fim do turno (ou no fallback HTTP),
 * então o mesmo helper serve ao navegador e ao servidor.
 */

export const LIVE_PCM_SAMPLE_RATE = 16_000;
export const LIVE_PCM_CHANNELS = 1;

/** Converte uma amostra float (-1..1) em inteiro de 16 bits com clamp. */
export function floatToInt16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

/**
 * Empacota um ou mais blocos de PCM16 em um WAV (RIFF) mono.
 * Aceita blocos crus porque o turno chega fatiado pelo WebSocket.
 */
export function encodePcm16Wav(
  chunks: Uint8Array[],
  sampleRate = LIVE_PCM_SAMPLE_RATE,
  channels = LIVE_PCM_CHANNELS
): Uint8Array<ArrayBuffer> {
  const dataLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const byteRate = sampleRate * channels * 2;

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // tamanho do bloco fmt
  view.setUint16(20, 1, true); // PCM linear
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, channels * 2, true); // block align
  view.setUint16(34, 16, true); // bits por amostra
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  const bytes = new Uint8Array(buffer);
  let offset = 44;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** RMS (0..1) de um bloco PCM16 little-endian, usado pelo VAD do cliente. */
export function rmsFromInt16(bytes: Uint8Array): number {
  if (bytes.length < 2) return 0;
  let sum = 0;
  let samples = 0;
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    const value = ((bytes[index] | (bytes[index + 1] << 8)) << 16) >> 16;
    const normalized = value / 0x8000;
    sum += normalized * normalized;
    samples += 1;
  }
  return samples > 0 ? Math.sqrt(sum / samples) : 0;
}

/** Base64 portátil (navegador e Node) sem estourar o limite de argumentos. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}
