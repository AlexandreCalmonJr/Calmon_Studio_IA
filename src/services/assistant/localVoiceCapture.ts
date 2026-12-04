/**
 * Captura local do Modo Live: microfone → AudioWorklet PCM16 → WebSocket.
 *
 * O HUD só precisa ligar/desligar esta classe; permissão, worklet, VAD por RMS
 * e fallback WAV ficam aqui. O caminho sem nuvem usa `PcmCapture`; quando o
 * navegador não tem AudioWorklet (ou o WS caiu), `start()` devolve `false` e o
 * HUD mantém o `MediaRecorder` como fallback.
 */
import type { LiveAudioTranscript } from './liveSessionClient';
import { LiveAudioStream, type LiveAudioStreamPort } from './liveAudioStream';
import { PcmCapture } from './pcmCapture';

/** RMS mínimo para considerar fala (mesmo limiar do HUD/analyser legado). */
export const VOICE_RMS_THRESHOLD = 0.018;
/** Sem fala nenhuma por 12 s, encerra para não gravar indefinidamente. */
const DEFAULT_MAX_WAIT_MS = 12_000;
const VAD_INTERVAL_MS = 120;

export interface VoiceActivityState {
  speechDetected: boolean;
  lastSpeechAt: number;
  startedAt: number;
}

export type VoiceActivityDecision = 'continue' | 'silence' | 'idle';

/** Decisão pura do VAD, exportada para teste sem AudioContext. */
export function evaluateVoiceActivity(
  state: VoiceActivityState,
  level: number,
  now: number,
  vadPauseMs: number,
  maxWaitMs = DEFAULT_MAX_WAIT_MS
): VoiceActivityDecision {
  if (level > VOICE_RMS_THRESHOLD) {
    state.speechDetected = true;
    state.lastSpeechAt = now;
    return 'continue';
  }
  if (state.speechDetected && now - state.lastSpeechAt >= vadPauseMs) return 'silence';
  if (!state.speechDetected && now - state.startedAt > maxWaitMs) return 'idle';
  return 'continue';
}

export interface LocalVoiceCaptureOptions {
  live: LiveAudioStreamPort;
  vadPauseMs: number;
  frameMs?: number;
  maxWaitMs?: number;
  onTranscript: (result: LiveAudioTranscript) => void;
  /** Chamado quando o WS não devolveu transcrição; usa o WAV no HTTP. */
  onFallback: (blob: Blob, mimeType: string) => void;
  onError?: (message: string) => void;
  onLog?: (line: string) => void;
  onListeningChange?: (listening: boolean) => void;
}

export class LocalVoiceCapture {
  private active = false;
  private finishing = false;
  private cancelRequested = false;
  private stream: MediaStream | null = null;
  private capture: PcmCapture | null = null;
  private audioStream: LiveAudioStream | null = null;
  private vadTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: LocalVoiceCaptureOptions) {}

  static isSupported(): boolean {
    return PcmCapture.isSupported();
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Abre microfone, worklet e turno Live. `false` pede fallback ao chamador. */
  async start(): Promise<boolean> {
    if (this.active) return true;
    if (!LocalVoiceCapture.isSupported()) return false;
    if (!this.options.live.connected) return false;

    let stream: MediaStream | null = null;
    let capture: PcmCapture | null = null;
    let audioStream: LiveAudioStream | null = null;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      capture = new PcmCapture(stream, { frameMs: this.options.frameMs ?? 100 });
      audioStream = new LiveAudioStream({
        live: this.options.live,
        mimeType: capture.mimeType,
        onLog: this.options.onLog,
      });

      if (!(await audioStream.begin())) {
        this.disposeResources(stream, capture, null);
        return false;
      }

      capture.ondataavailable = (event) => {
        this.audioStream?.pushBytes(event.bytes);
      };
      capture.onstop = () => {
        void this.finish();
      };

      this.stream = stream;
      this.capture = capture;
      this.audioStream = audioStream;
      this.active = true;
      this.finishing = false;
      this.cancelRequested = false;

      await capture.start();
      this.options.onListeningChange?.(true);
      this.startVad();
      return true;
    } catch (err) {
      this.disposeResources(stream, capture, audioStream);
      this.options.onError?.(err instanceof Error ? err.message : String(err ?? 'erro na captura'));
      return false;
    }
  }

  /** Encerra a captura e transcreve o turno (toggle manual / VAD). */
  stop(): void {
    if (!this.active) return;
    this.stopVad();
    try {
      this.capture?.stop();
    } catch {
      void this.finish();
    }
  }

  /** Descarta o turno sem transcrever (fechar HUD, barge-in). */
  cancel(): void {
    this.cancelRequested = true;
    this.stopVad();
    const capture = this.capture;
    if (capture) capture.onstop = null;
    try {
      capture?.stop();
    } catch {
      // ignore
    }
    this.audioStream?.cancel();
    this.disposeResources(this.stream, capture, null, false);
    this.active = false;
    this.finishing = false;
    this.options.onListeningChange?.(false);
  }

  private async finish(): Promise<void> {
    if (this.finishing || this.cancelRequested) return;
    this.finishing = true;
    this.stopVad();

    const capture = this.capture;
    const audioStream = this.audioStream;
    const stream = this.stream;

    // Fecha o worklet antes de soltar a referência: o frame final ainda passa
    // por `ondataavailable` → `pushBytes`.
    try {
      capture?.stop();
    } catch {
      // ignore
    }
    this.capture = null;
    this.audioStream = null;
    this.stream = null;
    this.active = false;

    this.stopTracks(stream);
    this.options.onListeningChange?.(false);

    if (!audioStream) return;

    const result = await audioStream.finish();
    if (this.cancelRequested) return;
    if (result?.transcript?.trim()) {
      this.options.onTranscript(result);
      return;
    }
    if (capture) {
      try {
        this.options.onFallback(capture.toWavBlob(), 'audio/wav');
      } catch (err) {
        this.options.onError?.(
          err instanceof Error ? err.message : 'falha ao montar o WAV de fallback'
        );
      }
    }
  }

  private startVad(): void {
    this.stopVad();
    const startedAt = Date.now();
    const state: VoiceActivityState = {
      speechDetected: false,
      lastSpeechAt: startedAt,
      startedAt,
    };
    this.vadTimer = setInterval(() => {
      const capture = this.capture;
      if (!this.active || !capture) {
        this.stopVad();
        return;
      }
      const decision = evaluateVoiceActivity(
        state,
        capture.getLevel(),
        Date.now(),
        this.options.vadPauseMs,
        this.options.maxWaitMs
      );
      if (decision === 'continue') return;
      this.options.onLog?.(
        decision === 'silence'
          ? 'VAD: pausa detectada; encerrando turno PCM.'
          : 'VAD: sem fala por 12 s; encerrando para não gravar indefinidamente.'
      );
      this.stop();
    }, VAD_INTERVAL_MS);
  }

  private stopVad(): void {
    if (this.vadTimer !== null) {
      clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
  }

  private disposeResources(
    stream: MediaStream | null,
    capture: PcmCapture | null,
    audioStream: LiveAudioStream | null,
    cancelStream = true
  ): void {
    if (cancelStream) audioStream?.cancel();
    if (capture) capture.onstop = null;
    try {
      capture?.stop();
    } catch {
      // ignore
    }
    this.stopTracks(stream);
  }

  private stopTracks(stream: MediaStream | null): void {
    stream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignore
      }
    });
  }
}
