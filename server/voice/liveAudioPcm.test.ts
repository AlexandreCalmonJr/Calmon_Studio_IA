import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPcmAudioMimeType,
  pcmChunksToWav,
  pcmRecentWindow,
  resolvePcmSampleRate,
} from './liveAudioPcm.ts';

function pcm(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((value, index) => {
    bytes[index * 2] = value & 0xff;
    bytes[index * 2 + 1] = (value >> 8) & 0xff;
  });
  return bytes;
}

test('liveAudioPcm: reconhece os aliases PCM e ignora codecs comprimidos', () => {
  assert.equal(isPcmAudioMimeType('audio/pcm'), true);
  assert.equal(isPcmAudioMimeType('audio/pcm;rate=16000'), true);
  assert.equal(isPcmAudioMimeType('AUDIO/L16'), true);
  assert.equal(isPcmAudioMimeType('audio/webm;codecs=opus'), false);
  assert.equal(isPcmAudioMimeType('audio/wav'), false);
  assert.equal(isPcmAudioMimeType(undefined), false);
});

test('liveAudioPcm: taxa vem do mime, do campo explícito ou do default', () => {
  assert.equal(resolvePcmSampleRate('audio/pcm;rate=16000'), 16_000);
  assert.equal(resolvePcmSampleRate('audio/pcm; rate=24000'), 24_000);
  assert.equal(resolvePcmSampleRate('audio/pcm', 44_100), 44_100);
  assert.equal(resolvePcmSampleRate('audio/pcm'), 16_000);
  // Clamp protege contra valores absurdos enviados pelo cliente.
  assert.equal(resolvePcmSampleRate('audio/pcm', 1), 8_000);
  assert.equal(resolvePcmSampleRate('audio/pcm', 999_999), 48_000);
});

test('liveAudioPcm: WAV gerado declara a taxa e concatena os frames', () => {
  const wav = pcmChunksToWav([pcm(1, 2), pcm(3)], 16_000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual(Array.from(wav.subarray(44)), [1, 0, 2, 0, 3, 0]);
});

function pcmFrame(samples: number, start = 0): Uint8Array {
  const values = Array.from({ length: samples }, (_, index) => start + index);
  return pcm(...values);
}

test('liveAudioPcm: janela parcial mantém só os frames mais recentes', () => {
  // 100 ms a 16 kHz = 1.600 amostras = 3.200 bytes por frame.
  const chunks = Array.from({ length: 6 }, (_, index) => pcmFrame(1_600, index * 1_600));
  const wav = pcmRecentWindow(chunks, 16_000, 500);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  // 500 ms = 16.000 bytes = os 5 frames finais.
  assert.equal(view.getUint32(40, true), 16_000);
  assert.equal(view.getInt16(44, true), 1_600);
  assert.equal(view.getInt16(wav.length - 2, true), 9_599);
});

test('liveAudioPcm: janela menor que o áudio total não quebra o cabeçalho', () => {
  const wav = pcmRecentWindow([], 16_000, 500);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(wav.length, 44);
  assert.equal(view.getUint32(40, true), 0);
});
