import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_PCM_SAMPLE_RATE,
  bytesToBase64,
  encodePcm16Wav,
  floatToInt16,
  rmsFromInt16,
} from './pcm.ts';

function pcmSamples(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((value, index) => {
    const signed = Math.max(-32768, Math.min(32767, Math.round(value)));
    bytes[index * 2] = signed & 0xff;
    bytes[index * 2 + 1] = (signed >> 8) & 0xff;
  });
  return bytes;
}

test('pcm: floatToInt16 faz clamp e arredonda os extremos', () => {
  assert.equal(floatToInt16(0), 0);
  assert.equal(floatToInt16(1), 32767);
  assert.equal(floatToInt16(-1), -32768);
  assert.equal(floatToInt16(2), 32767);
  assert.equal(floatToInt16(-2), -32768);
  assert.equal(floatToInt16(Number.NaN), 0);
});

test('pcm: WAV tem cabeçalho RIFF correto e concatena os blocos na ordem', () => {
  const first = pcmSamples(1, 2);
  const second = pcmSamples(3);
  const wav = encodePcm16Wav([first, second], LIVE_PCM_SAMPLE_RATE, 1);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');
  assert.equal(String.fromCharCode(...wav.subarray(36, 40)), 'data');
  assert.equal(view.getUint32(24, true), LIVE_PCM_SAMPLE_RATE);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 6);
  assert.equal(wav.length, 44 + 6);
  assert.deepEqual(Array.from(wav.subarray(44)), [1, 0, 2, 0, 3, 0]);
});

test('pcm: WAV vazio continua válido para o fallback HTTP', () => {
  const wav = encodePcm16Wav([], 16000, 1);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(wav.length, 44);
  assert.equal(view.getUint32(40, true), 0);
});

test('pcm: RMS separa silêncio de fala e base64 faz round-trip', () => {
  assert.equal(rmsFromInt16(new Uint8Array()), 0);
  assert.equal(rmsFromInt16(pcmSamples(0, 0, 0, 0)), 0);

  const loud = rmsFromInt16(pcmSamples(16000, -16000, 16000, -16000));
  assert.ok(loud > 0.4, `RMS deveria ser alto, veio ${loud}`);

  const bytes = pcmSamples(100, -100, 200);
  const base64 = bytesToBase64(bytes);
  assert.deepEqual(Array.from(Buffer.from(base64, 'base64')), Array.from(bytes));
});
