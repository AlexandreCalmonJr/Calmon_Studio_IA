/**
 * Captura contínua de microfone em PCM16 mono (16 kHz) via AudioWorklet.
 *
 * Substitui o `MediaRecorder` no caminho local do Modo Live: em vez de codificar
 * Opus em blocos de 250 ms, o worklet entrega frames de 100 ms prontos para o
 * WebSocket. O `MediaRecorder` continua como fallback quando AudioWorklet não
 * existe (Safari antigo) ou quando o transporte Live está indisponível.
 *
 * A classe imita a superfície mínima do MediaRecorder usada pelo HUD
 * (`state`, `start`, `stop`, `ondataavailable`, `onstop`) para não duplicar o
 * fluxo de VAD, barge-in e fallback HTTP.
 */
import {
  LIVE_PCM_SAMPLE_RATE,
  bytesToBase64,
  encodePcm16Wav,
  rmsFromInt16,
} from '../../../shared/media/pcm';

const WORKLET_NAME = 'calmon-pcm-capture';
/** Arquivo de mesma origem em `public/`; o CSP de produção bloqueia blob URLs. */
const STATIC_WORKLET_PATH = 'pcm-capture-worklet.js';

/** Fonte do processor. Mantida como string para carregar via Blob URL no Vite. */
export function buildPcmWorkletSource(): string {
  return `
class calmonPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const config = (options && options.processorOptions) || {};
    this.targetRate = config.targetRate || 16000;
    this.frameSamples = config.frameSamples || 1600;
    this.step = sampleRate / this.targetRate;
    this.pending = new Float32Array(0);
    this.position = 0;
    this.frame = new Int16Array(this.frameSamples);
    this.frameLength = 0;
  }

  push(sample) {
    const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
    this.frame[this.frameLength++] =
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    if (this.frameLength < this.frameSamples) return;
    const copy = this.frame.slice(0, this.frameLength);
    this.port.postMessage(copy.buffer, [copy.buffer]);
    this.frameLength = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;

    const merged = new Float32Array(this.pending.length + channel.length);
    merged.set(this.pending, 0);
    merged.set(channel, this.pending.length);
    this.pending = merged;

    while (this.position + 1 < this.pending.length) {
      const index = Math.floor(this.position);
      const fraction = this.position - index;
      const sample =
        this.pending[index] * (1 - fraction) + this.pending[index + 1] * fraction;
      this.push(sample);
      this.position += this.step;
    }

    // Mantém uma amostra de contexto para a interpolação do próximo bloco.
    const consumed = Math.min(Math.floor(this.position), this.pending.length - 1);
    if (consumed > 0) {
      this.pending = this.pending.slice(consumed);
      this.position -= consumed;
    }
    return true;
  }
}

registerProcessor('${WORKLET_NAME}', calmonPcmCaptureProcessor);
`;
}

export interface PcmCaptureOptions {
  targetRate?: number;
  frameMs?: number;
}

interface AudioContextWithWorklet extends AudioContext {}

export class PcmCapture {
  readonly mimeType: string;
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((event: { data: Blob; bytes: Uint8Array }) => void) | null = null;
  onstop: (() => void) | null = null;

  private readonly targetRate: number;
  private readonly frameSamples: number;
  private readonly chunks: Uint8Array[] = [];
  private level = 0;
  private context: AudioContextWithWorklet | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private sink: GainNode | null = null;
  private moduleUrl: string | null = null;

  constructor(
    private readonly stream: MediaStream,
    options: PcmCaptureOptions = {}
  ) {
    this.targetRate = options.targetRate || LIVE_PCM_SAMPLE_RATE;
    this.frameSamples = Math.max(
      this.targetRate / 20,
      Math.round((this.targetRate * Math.min(200, Math.max(40, options.frameMs || 100))) / 1000)
    );
    this.mimeType = `audio/pcm;rate=${this.targetRate}`;
  }

  /** `true` quando o navegador tem AudioWorklet e AudioContext. */
  static isSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor || typeof AudioWorkletNode === 'undefined' || typeof Blob === 'undefined') {
      return false;
    }
    try {
      return Boolean(Ctor.prototype && 'audioWorklet' in Ctor.prototype);
    } catch {
      return false;
    }
  }

  /** Último RMS medido (0..1), usado pelo VAD sem um segundo AudioContext. */
  getLevel(): number {
    return this.level;
  }

  async start(): Promise<void> {
    if (this.state === 'recording') return;
    if (typeof window === 'undefined') throw new Error('AudioWorklet exige navegador.');

    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) throw new Error('AudioContext indisponível.');

    const context = new AudioCtor() as AudioContextWithWorklet;
    if (!context.audioWorklet) {
      await context.close().catch(() => undefined);
      throw new Error('AudioWorklet indisponível neste navegador.');
    }

    try {
      // Caminho normal: arquivo estático de mesma origem (compatível com CSP).
      // Resolvido pela base do documento para funcionar em http e em file://.
      const staticUrl =
        typeof document !== 'undefined'
          ? new URL(STATIC_WORKLET_PATH, document.baseURI).href
          : STATIC_WORKLET_PATH;
      try {
        await context.audioWorklet.addModule(staticUrl);
      } catch {
        // Reserva para ambientes sem o arquivo (ex.: testes e builds antigos).
        const moduleUrl = URL.createObjectURL(
          new Blob([buildPcmWorkletSource()], { type: 'application/javascript' })
        );
        this.moduleUrl = moduleUrl;
        await context.audioWorklet.addModule(moduleUrl);
      }
      const source = context.createMediaStreamSource(this.stream);
      const node = new AudioWorkletNode(context, WORKLET_NAME, {
        processorOptions: { targetRate: this.targetRate, frameSamples: this.frameSamples },
      });
      // O worklet precisa de um destino para ser puxado; gain 0 evita eco local.
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(node);
      node.connect(sink);
      sink.connect(context.destination);

      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (this.state !== 'recording') return;
        const bytes = new Uint8Array(event.data);
        if (bytes.length === 0) return;
        this.chunks.push(bytes);
        this.level = rmsFromInt16(bytes);
        try {
          this.ondataavailable?.({
            data: new Blob([event.data], { type: this.mimeType }),
            bytes,
          });
        } catch {
          // listener de UI não pode derrubar a captura
        }
      };

      this.context = context;
      this.source = source;
      this.node = node;
      this.sink = sink;
      this.state = 'recording';
      if (context.state === 'suspended') await context.resume().catch(() => undefined);
    } catch (err) {
      if (this.moduleUrl) {
        URL.revokeObjectURL(this.moduleUrl);
        this.moduleUrl = null;
      }
      await context.close().catch(() => undefined);
      throw err;
    }
  }

  /** Fecha a captura e agenda `onstop`, como o MediaRecorder faz. */
  stop(): void {
    if (this.state !== 'recording') return;
    this.state = 'inactive';
    this.teardown();
    setTimeout(() => {
      try {
        this.onstop?.();
      } catch {
        // ignore
      }
    }, 0);
  }

  /** WAV completo para o fallback HTTP quando o streaming falha no meio. */
  toWavBlob(): Blob {
    const wav = encodePcm16Wav(this.chunks, this.targetRate, 1);
    return new Blob([wav], { type: 'audio/wav' });
  }

  /** Base64 de um frame PCM, exposto para testes do pipeline. */
  static frameToBase64(bytes: Uint8Array): string {
    return bytesToBase64(bytes);
  }

  private teardown(): void {
    try {
      this.node?.port.close();
    } catch {
      // ignore
    }
    try {
      this.source?.disconnect();
      this.node?.disconnect();
      this.sink?.disconnect();
    } catch {
      // ignore
    }
    const context = this.context;
    this.context = null;
    this.node = null;
    this.source = null;
    this.sink = null;
    if (context && context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
    if (this.moduleUrl) {
      try {
        URL.revokeObjectURL(this.moduleUrl);
      } catch {
        // ignore
      }
      this.moduleUrl = null;
    }
  }
}
