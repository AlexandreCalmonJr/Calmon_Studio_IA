import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LocalVoiceCapture,
  VOICE_RMS_THRESHOLD,
  evaluateVoiceActivity,
  type VoiceActivityState,
} from '../voice/localVoiceCapture.ts';

function state(overrides: Partial<VoiceActivityState> = {}): VoiceActivityState {
  return {
    speechDetected: false,
    lastSpeechAt: 0,
    startedAt: 0,
    ...overrides,
  };
}

test('localVoiceCapture: fala acima do limiar reinicia a janela de silêncio', () => {
  const activity = state({ startedAt: 0 });
  const decision = evaluateVoiceActivity(activity, VOICE_RMS_THRESHOLD + 0.01, 1_000, 1_500);
  assert.equal(decision, 'continue');
  assert.equal(activity.speechDetected, true);
  assert.equal(activity.lastSpeechAt, 1_000);
});

test('localVoiceCapture: silêncio só encerra depois da pausa configurada', () => {
  const activity = state({ speechDetected: true, lastSpeechAt: 1_000 });
  assert.equal(evaluateVoiceActivity(activity, 0, 2_000, 1_500), 'continue');
  assert.equal(evaluateVoiceActivity(activity, 0, 2_500, 1_500), 'silence');
});

test('localVoiceCapture: sem fala nenhuma encerra no limite máximo', () => {
  const activity = state({ startedAt: 0 });
  assert.equal(evaluateVoiceActivity(activity, 0, 5_000, 1_500), 'continue');
  assert.equal(evaluateVoiceActivity(activity, 0, 12_001, 1_500), 'idle');
});

test('localVoiceCapture: não liga sem AudioWorklet no ambiente de teste', () => {
  assert.equal(LocalVoiceCapture.isSupported(), false);
});
