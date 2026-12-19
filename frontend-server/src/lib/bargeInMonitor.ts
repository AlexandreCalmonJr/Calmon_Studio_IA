/**
 * Barge-in por voz durante o playback do Modo Live.
 *
 * Enquanto o TTS toca, um microfone separado monitora o RMS dos frames PCM16.
 * Quando o usuário fala por N frames seguidos acima do limiar, o monitor para o
 * áudio e devolve o controle ao HUD, que reabre a captura normal. Nada é enviado
 * ao WebSocket/STT durante o monitoramento — assim o eco do próprio TTS não vira
 * uma transcrição fantasma.
 *
 * O monitor só liga quando o navegador confirma `echoCancellation` (ou não
 * reporta a setting, caso em que confiamos na restrição pedida). Sem AEC, o
 * barge-in automático fica desligado e o usuário interrompe pelo botão/Esc.
 */
import { rmsFromInt16 } from './pcm';
import { PcmCapture } from './pcmCapture';
import { micConstraints } from './micDevices';

/** RMS mínimo para considerar fala do usuário sobre o TTS. */
export const BARGE_IN_RMS_THRESHOLD = 0.12;
/** Frames de 100 ms consecutivos acima do limiar (≈300 ms de fala). */
export const BARGE_IN_FRAMES = 3;

export interface BargeInGateState {
  frames: number;
  triggered: boolean;
}

/**
 * Atualiza a janela de confirmação. Devolve `true` apenas na transição para
 * disparado, nunca de novo no mesmo turno.
 */
export function evaluateBargeIn(
  state: BargeInGateState,
  level: number,
  threshold = BARGE_IN_RMS_THRESHOLD,
  frames = BARGE_IN_FRAMES
): boolean {
  if (level > threshold) state.frames += 1;
  else state.frames = 0;
  if (!state.triggered && state.frames >= frames) {
    state.triggered = true;
    return true;
  }
  return false;
}

export interface BargeInMonitorOptions {
  onBargeIn: () => void;
  onLog?: (line: string) => void;
  threshold?: number;
  frames?: number;
  /** Dispositivo de entrada; vazio usa o microfone preferido do Modo Live. */
  deviceId?: string;
}

export class BargeInMonitor {
  private active = false;
  private stream: MediaStream | null = null;
  private capture: PcmCapture | null = null;

  constructor(private readonly options: BargeInMonitorOptions) {}

  get isActive(): boolean {
    return this.active;
  }

  /** Abre o microfone de monitoramento. `false` mantém o barge-in manual. */
  async start(): Promise<boolean> {
    if (this.active) return true;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false;
    if (!PcmCapture.isSupported()) return false;

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: micConstraints(this.options.deviceId),
      });
      const track = stream.getAudioTracks()[0];
      const echoCancellation = track?.getSettings?.().echoCancellation;
      if (echoCancellation === false) {
        this.options.onLog?.('AEC indisponível; barge-in automático desligado (use o botão/Esc).');
        this.stopTracks(stream);
        return false;
      }

      const capture = new PcmCapture(stream, { frameMs: 100 });
      const state: BargeInGateState = { frames: 0, triggered: false };
      capture.ondataavailable = (event) => {
        if (!this.active) return;
        const triggered = evaluateBargeIn(
          state,
          rmsFromInt16(event.bytes),
          this.options.threshold ?? BARGE_IN_RMS_THRESHOLD,
          this.options.frames ?? BARGE_IN_FRAMES
        );
        if (!triggered) return;
        this.options.onLog?.('Barge-in: fala do usuário durante a resposta.');
        this.stop();
        try {
          this.options.onBargeIn();
        } catch {
          // o HUD não pode derrubar o monitor
        }
      };

      this.stream = stream;
      this.capture = capture;
      this.active = true;
      await capture.start();
      return true;
    } catch (err) {
      this.stopTracks(stream);
      this.options.onLog?.(
        `Monitor de barge-in indisponível: ${err instanceof Error ? err.message : String(err)}`
      );
      return false;
    }
  }

  stop(): void {
    this.active = false;
    const capture = this.capture;
    this.capture = null;
    if (capture) {
      capture.onstop = null;
      try {
        capture.stop();
      } catch {
        // ignore
      }
    }
    const stream = this.stream;
    this.stream = null;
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
