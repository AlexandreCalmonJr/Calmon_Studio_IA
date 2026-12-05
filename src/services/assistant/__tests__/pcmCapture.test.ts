import test from 'node:test';
import assert from 'node:assert/strict';
import { PcmCapture, buildPcmWorkletSource } from '../voice/pcmCapture.ts';

interface FakeProcessorOptions {
  processorOptions?: { targetRate?: number; frameSamples?: number };
}

function loadProcessor(hardwareSampleRate = 48_000) {
  const frames: Int16Array[] = [];
  class FakeAudioWorkletProcessor {
    port = {
      postMessage: (buffer: ArrayBuffer) => frames.push(new Int16Array(buffer)),
    };
  }
  const registeredRef: {
    value: { name: string; ctor: new (options: FakeProcessorOptions) => unknown } | null;
  } = { value: null };
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    `${buildPcmWorkletSource()}\nreturn calmonPcmCaptureProcessor;`
  ) as (
    base: unknown,
    register: (name: string, ctor: new (options: FakeProcessorOptions) => unknown) => void,
    rate: number
  ) => new (options: FakeProcessorOptions) => {
    process: (inputs: Float32Array[][]) => boolean;
  };

  const Processor = factory(
    FakeAudioWorkletProcessor,
    (name, ctor) => {
      registeredRef.value = { name, ctor };
    },
    hardwareSampleRate
  );

  return {
    frames,
    registered: registeredRef,
    create: (options: FakeProcessorOptions = {}) => new Processor(options),
  };
}

test('pcmCapture: worklet registra o processor esperado', () => {
  const { registered } = loadProcessor();
  assert.equal(registered.value?.name, 'calmon-pcm-capture');
});

test('pcmCapture: worklet reamostra 48 kHz para 16 kHz e emite frames de 100 ms', () => {
  const { create, frames } = loadProcessor(48_000);
  const processor = create({ processorOptions: { targetRate: 16_000, frameSamples: 1_600 } });

  // 1 segundo de tom constante (0.5) em blocos de 128 amostras.
  const block = new Float32Array(128).fill(0.5);
  for (let index = 0; index < 48_000 / 128; index += 1) {
    assert.equal(processor.process([[block]]), true);
  }

  const totalSamples = frames.reduce((total, frame) => total + frame.length, 0);
  assert.ok(totalSamples >= 15_000 && totalSamples <= 16_800, `amostras=${totalSamples}`);
  assert.ok(frames.length >= 9 && frames.length <= 11, `frames=${frames.length}`);
  for (const frame of frames.slice(0, -1)) {
    assert.equal(frame.length, 1_600);
  }
  // 0.5 * 32767 ≈ 16384
  assert.ok(Math.abs(frames[0][100] - 16384) <= 2, `amostra=${frames[0][100]}`);
});

test('pcmCapture: worklet ignora entrada vazia e mantém o stream vivo', () => {
  const { create, frames } = loadProcessor(16_000);
  const processor = create({ processorOptions: { targetRate: 16_000, frameSamples: 1_600 } });
  assert.equal(processor.process([[]]), true);
  assert.equal(processor.process([[new Float32Array(0)]]), true);
  assert.equal(frames.length, 0);
});

test('pcmCapture: frameToBase64 preserva os bytes PCM', () => {
  const bytes = new Uint8Array([0x01, 0x00, 0xff, 0x7f]);
  const base64 = PcmCapture.frameToBase64(bytes);
  assert.deepEqual(Array.from(Buffer.from(base64, 'base64')), Array.from(bytes));
  assert.equal(PcmCapture.isSupported(), false);
});
