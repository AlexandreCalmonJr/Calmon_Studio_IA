import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLiveCapability,
  LIVE_VOICE_FLAG_KEY,
  readLiveVoicePreference,
} from '../voice/liveCapability.ts';

const base = {
  hasWindow: true,
  isSecureContext: true,
  hostname: 'app.local',
  hasWebSocket: true,
  hasMediaDevices: true,
  preference: 'auto' as const,
};

test('capacidade Live: ambiente completo está disponível', () => {
  assert.deepEqual(evaluateLiveCapability(base), { available: true });
});

test('capacidade Live: flag “off” desliga a tentativa', () => {
  assert.deepEqual(evaluateLiveCapability({ ...base, preference: 'off' }), {
    available: false,
    reason: 'disabled_by_flag',
  });
});

test('capacidade Live: loopback é permitido sem HTTPS', () => {
  assert.equal(
    evaluateLiveCapability({ ...base, isSecureContext: false, hostname: '127.0.0.1' }).available,
    true
  );
  assert.equal(
    evaluateLiveCapability({ ...base, isSecureContext: false, hostname: 'localhost' }).available,
    true
  );
  assert.deepEqual(
    evaluateLiveCapability({ ...base, isSecureContext: false, hostname: '10.0.0.5' }),
    { available: false, reason: 'insecure_context' }
  );
});

test('capacidade Live: sem WebSocket ou microfone não tenta', () => {
  assert.deepEqual(evaluateLiveCapability({ ...base, hasWebSocket: false }), {
    available: false,
    reason: 'no_websocket',
  });
  assert.deepEqual(evaluateLiveCapability({ ...base, hasMediaDevices: false }), {
    available: false,
    reason: 'no_media_devices',
  });
  assert.deepEqual(evaluateLiveCapability({ ...base, hasWindow: false }), {
    available: false,
    reason: 'no_window',
  });
});

test('preferência: lê a flag do localStorage e assume “auto”', () => {
  const storage = (value: string | null) => ({ getItem: () => value });
  assert.equal(readLiveVoicePreference(storage('off')), 'off');
  assert.equal(readLiveVoicePreference(storage('ON')), 'on');
  assert.equal(readLiveVoicePreference(storage(null)), 'auto');
  assert.equal(readLiveVoicePreference(storage('qualquer')), 'auto');
  assert.equal(readLiveVoicePreference(null), 'auto');
  assert.equal(LIVE_VOICE_FLAG_KEY, 'calmon_live_voice_enabled');
});
