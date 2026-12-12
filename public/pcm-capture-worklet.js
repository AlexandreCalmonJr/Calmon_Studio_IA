/**
 * Processor de captura PCM16 (16 kHz) do Modo Live.
 *
 * Fica em `public/` para ser servido como arquivo de mesma origem: o CSP de
 * produção (`script-src 'self'`) bloqueia o mesmo código carregado por blob URL.
 * Mantenha em sincronia com `buildPcmWorkletSource()` em
 * `src/services/assistant/voice/pcmCapture.ts`.
 */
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
      const sample = this.pending[index] * (1 - fraction) + this.pending[index + 1] * fraction;
      this.push(sample);
      this.position += this.step;
    }

    const consumed = Math.min(Math.floor(this.position), this.pending.length - 1);
    if (consumed > 0) {
      this.pending = this.pending.slice(consumed);
      this.position -= consumed;
    }
    return true;
  }
}

registerProcessor('calmon-pcm-capture', calmonPcmCaptureProcessor);
