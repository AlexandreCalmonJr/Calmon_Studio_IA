import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ackAutomationOutbox,
  drainAutomationOutbox,
  getCalmonDesktopBridge,
  isDesktopBridgeAvailable,
  isValidOutboxPayload,
  listAutomationOutbox,
} from '../automation/automationOutbox.ts';

test('isValidOutboxPayload aceita apenas comandos conhecidos', () => {
  assert.equal(isValidOutboxPayload({ type: 'lockWorkstation' }), true);
  assert.equal(isValidOutboxPayload({ type: 'volume', direction: 'up' }), true);
  assert.equal(isValidOutboxPayload({ type: 'volume', direction: 'loud' }), false);
  assert.equal(isValidOutboxPayload({ type: 'mediaKey', key: 'play_pause' }), true);
  assert.equal(isValidOutboxPayload({ type: 'mediaKey', key: 'eject' }), false);
  assert.equal(isValidOutboxPayload({ type: 'openApp', target: 'calc.exe' }), true);
  assert.equal(isValidOutboxPayload({ type: 'openApp', target: '../evil.exe' }), false);
  assert.equal(isValidOutboxPayload({ type: 'openApp' }), false);
  assert.equal(isValidOutboxPayload({ type: 'shell', command: 'calc' }), false);
  assert.equal(isValidOutboxPayload(null), false);
  assert.equal(isValidOutboxPayload('lockWorkstation'), false);
});

test('ackAutomationOutbox rejeita ids inválidos sem chamar a rede', async () => {
  assert.equal(await ackAutomationOutbox('id-invalido', 'acked'), false);
  assert.equal(await ackAutomationOutbox('aout_ok_123', 'invalido' as never), false);
});

test('listAutomationOutbox devolve lista vazia quando a rede falha', async () => {
  assert.deepEqual(await listAutomationOutbox(), []);
});

test('sem bridge desktop: outbox não executa nada e avisa que o desktop falta', async () => {
  assert.equal(isDesktopBridgeAvailable(), false);
  assert.deepEqual(await drainAutomationOutbox(), {
    executed: 0,
    failed: 0,
    desktopUnavailable: true,
  });
});

test('getCalmonDesktopBridge usa a ponte tipada e devolve null fora do desktop', () => {
  assert.equal(getCalmonDesktopBridge({}), null);
  const electron = getCalmonDesktopBridge({
    calmonDesktop: { isDesktop: true, platform: 'win32', appVersion: '3.2.0' },
  });
  assert.equal(electron?.runtime, 'electron');
  assert.equal(electron?.platform, 'win32');
  const tauri = getCalmonDesktopBridge({
    __TAURI_INTERNALS__: { invoke: async <T,>() => null as T },
  });
  assert.equal(tauri?.runtime, 'tauri');
});
