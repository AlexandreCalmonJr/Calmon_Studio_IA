/**
 * Ponte entre o MediaRecorder do Modo Live e o transporte WebSocket.
 *
 * O componente cuida de permissões, VAD e UI; esta classe cuida só do turno de
 * áudio: abrir, enfileirar chunks em ordem e fechar aguardando a transcrição.
 * Se o streaming falhar, `finish()` devolve `null` e o chamador repete pelo
 * `/voice/transcribe`, sem duplicar a lógica de fallback.
 */
import type { LiveAudioTranscript } from './liveSessionClient';
import { bytesToBase64 } from '../../../shared/media/pcm';

export interface LiveAudioStreamPort {
  connected: boolean;
  beginAudioTurn(mimeType: string): Promise<{ turnId: string }>;
  pushAudioChunk(chunkBase64: string): void;
  endAudioTurn(): Promise<LiveAudioTranscript>;
  cancelAudioTurn(): void;
}

export interface LiveAudioStreamOptions {
  live: LiveAudioStreamPort;
  mimeType: string;
  onLog?: (line: string) => void;
}

const RECORDER_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

export function pickRecorderMimeType(isSupported: (candidate: string) => boolean): string {
  for (const candidate of RECORDER_MIME_CANDIDATES) {
    try {
      if (isSupported(candidate)) return candidate;
    } catch {
      // Safari antigo pode lançar em isTypeSupported
    }
  }
  return 'audio/webm';
}

/** Base64 sem FileReader, para funcionar no navegador e em teste no Node. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'erro desconhecido');
}

export class LiveAudioStream {
  private pending: Promise<void> = Promise.resolve();
  private active = false;

  constructor(private readonly options: LiveAudioStreamOptions) {}

  get isActive(): boolean {
    return this.active;
  }

  private log(line: string): void {
    this.options.onLog?.(line);
  }

  /** Abre o turno no servidor. Devolve `false` quando o WS não está disponível. */
  async begin(): Promise<boolean> {
    if (!this.options.live.connected) return false;
    try {
      await this.options.live.beginAudioTurn(this.options.mimeType);
      this.active = true;
      this.log('Áudio Live em streaming contínuo pelo WebSocket.');
      return true;
    } catch (err) {
      this.active = false;
      this.log(`Streaming Live indisponível (${errorMessage(err)}); usando /voice/transcribe.`);
      return false;
    }
  }

  /** Enfileira um chunk preservando a ordem dos eventos do MediaRecorder. */
  push(chunk: Blob): void {
    if (!this.active) return;
    this.pending = this.pending.then(async () => {
      if (!this.active) return;
      try {
        this.options.live.pushAudioChunk(await blobToBase64(chunk));
      } catch (err) {
        this.active = false;
        this.log(`Falha ao enviar chunk Live: ${errorMessage(err)}`);
      }
    });
  }

  /**
   * Envia um frame PCM já em base64 (caminho AudioWorklet). A conversão é
   * síncrona, então a ordem dos frames é a ordem de chegada do worklet.
   */
  pushBase64(chunkBase64: string): void {
    if (!this.active) return;
    try {
      this.options.live.pushAudioChunk(chunkBase64);
    } catch (err) {
      this.active = false;
      this.log(`Falha ao enviar frame PCM Live: ${errorMessage(err)}`);
    }
  }

  /** Conveniência para o worklet, que entrega `Uint8Array` cru. */
  pushBytes(bytes: Uint8Array): void {
    if (!bytes.length) return;
    this.pushBase64(bytesToBase64(bytes));
  }

  /**
   * Fecha o turno e devolve a transcrição. `null` significa que o chamador deve
   * usar o fallback HTTP (turno inexistente, vazio ou falha de transcrição).
   */
  async finish(): Promise<LiveAudioTranscript | null> {
    if (!this.active) {
      this.options.live.cancelAudioTurn();
      return null;
    }
    await this.pending;
    if (!this.active) {
      this.options.live.cancelAudioTurn();
      return null;
    }
    this.active = false;
    try {
      const result = await this.options.live.endAudioTurn();
      if (!String(result?.transcript || '').trim()) {
        this.log('Streaming Live sem transcrição; repetindo por /voice/transcribe...');
        return null;
      }
      return result;
    } catch (err) {
      this.log(`Streaming Live falhou (${errorMessage(err)}); repetindo por /voice/transcribe...`);
      return null;
    }
  }

  /** Descarta o turno em andamento (barge-in, áudio curto, erro). */
  cancel(): void {
    if (!this.active) return;
    this.active = false;
    this.pending = Promise.resolve();
    try {
      this.options.live.cancelAudioTurn();
    } catch {
      // o servidor descarta o buffer por TTL
    }
  }
}
