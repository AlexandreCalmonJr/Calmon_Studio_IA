import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ANDROID_CAPABILITIES,
  buildAndroidMobileProjectFiles,
  buildPairingQrPayload,
  normalizeAndroidAppId,
  validateBrainServerUrl,
} from './androidAppEngine.ts';

test('normalizeAndroidAppId enforces valid reverse-domain Android package IDs', () => {
  assert.equal(normalizeAndroidAppId('BR.calmon.Mobile!'), 'br.calmon.mobile');
  assert.equal(normalizeAndroidAppId('meuapp'), 'br.calmon.mobile');
  assert.equal(normalizeAndroidAppId('com.empresa.123calmon'), 'com.empresa.app123calmon');
});

test('validateBrainServerUrl allows HTTPS and local LAN HTTP while blocking external HTTP and unsafe schemes', () => {
  assert.equal(validateBrainServerUrl('https://meu-calmon.ts.net/api'), 'https://meu-calmon.ts.net');
  assert.equal(validateBrainServerUrl('http://192.168.1.50:3000'), 'http://192.168.1.50:3000');
  assert.equal(validateBrainServerUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.throws(() => validateBrainServerUrl('http://public-server.example.com:3000'));
  assert.throws(() => validateBrainServerUrl('javascript:alert(1)'));
  assert.throws(() => validateBrainServerUrl('https://user:secret@meu-calmon.ts.net'));
});

test('buildPairingQrPayload produces structured zero-typing JSON payload', () => {
  const payload = JSON.parse(
    buildPairingQrPayload({
      brainName: 'Casa Docker',
      serverUrl: 'https://calmon.ts.net',
      pairingCode: 'A1B2-C3D4',
      expiresAt: '2026-11-21T14:00:00Z',
      assistantName: 'Luna',
    })
  );
  assert.equal(payload.protocol, 'calmon-mobile-pair/v1');
  assert.equal(payload.code, 'A1B2-C3D4');
  assert.equal(payload.assistant, 'Luna');
});

test('buildAndroidMobileProjectFiles generates complete Capacitor 6 + native Kotlin/XML Android artifacts', () => {
  const files = buildAndroidMobileProjectFiles({
    appName: 'Luna Mobile',
    assistantName: 'Luna',
    packageId: 'br.calmon.luna',
    serverUrl: 'https://luna.ts.net',
    brainName: 'Cérebro Docker',
    accentColor: '#f97316',
    capabilities: DEFAULT_ANDROID_CAPABILITIES,
  });

  assert.equal(files.length, 10);
  const byPath = new Map(files.map((f) => [f.path, f.content]));

  const manifest = byPath.get('android-overlay/app/src/main/AndroidManifest.xml')!;
  assert.ok(manifest.includes('android.permission.RECORD_AUDIO'));
  assert.ok(manifest.includes('android.permission.CAMERA'));
  assert.ok(manifest.includes('android.permission.POST_NOTIFICATIONS'));
  assert.ok(manifest.includes('android.permission.USE_BIOMETRIC'));
  assert.ok(manifest.includes('android.intent.action.SEND'));
  assert.ok(manifest.includes('calmonVoiceWidgetProvider'));

  const netSec = byPath.get('android-overlay/app/src/main/res/xml/network_security_config.xml')!;
  assert.ok(netSec.includes('cleartextTrafficPermitted="false"'));

  const kotlinWidget = byPath.get('android-overlay/app/src/main/java/br/calmon/luna/calmonVoiceWidgetProvider.kt')!;
  assert.ok(kotlinWidget.includes('package br.calmon.luna'));
  assert.ok(kotlinWidget.includes('calmon://voice/listen'));

  const ci = byPath.get('.github/workflows/android-release.yml')!;
  assert.ok(ci.includes('secrets.ANDROID_KEYSTORE_BASE64'));
  assert.ok(ci.includes('assembleRelease bundleRelease'));
});
