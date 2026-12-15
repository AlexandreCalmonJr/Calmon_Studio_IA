import test from 'node:test';
import assert from 'node:assert/strict';

import { createElectronAdapter, type CalmonDesktopApi } from './electronAdapter';
import { createTauriAdapter, type TauriInvoke } from './tauriAdapter';
import {
  createWebAdapter,
  detectDesktopRuntime,
  getDesktopBridge,
  type DesktopHost,
} from './desktopBridge';
import { DesktopBridgeError } from './types';

interface RecordedCall {
  method: string;
  args: unknown[];
}

function createFakeElectronApi(
  overrides: Partial<CalmonDesktopApi> = {}
): { api: CalmonDesktopApi; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const api: CalmonDesktopApi = {
    isDesktop: true,
    platform: 'win32',
    appVersion: '3.2.0',
    lockWorkstation: async () => {
      calls.push({ method: 'lockWorkstation', args: [] });
      return { ok: true };
    },
    openAllowedApp: async (appName) => {
      calls.push({ method: 'openAllowedApp', args: [appName] });
      return { ok: true, target: appName };
    },
    revealInExplorer: async (targetPath) => {
      calls.push({ method: 'revealInExplorer', args: [targetPath] });
      return { ok: true, path: targetPath };
    },
    openValidatedFile: async (targetPath) => {
      calls.push({ method: 'openValidatedFile', args: [targetPath] });
      return { ok: true, path: targetPath };
    },
    runUacUpdate: async (action) => {
      calls.push({ method: 'runUacUpdate', args: [action] });
      return { ok: true, action };
    },
    setSystemVolume: async (direction) => {
      calls.push({ method: 'setSystemVolume', args: [direction] });
      return { ok: true, direction };
    },
    setAudioDucking: async (active) => {
      calls.push({ method: 'setAudioDucking', args: [active] });
      return { ok: true, active };
    },
    sendMediaKey: async (key) => {
      calls.push({ method: 'sendMediaKey', args: [key] });
      return { ok: true, key };
    },
    readClipboardText: async () => {
      calls.push({ method: 'readClipboardText', args: [] });
      return { text: 'clip' };
    },
    runWingetInstall: async (packageId) => {
      calls.push({ method: 'runWingetInstall', args: [packageId] });
      return { ok: true, packageId };
    },
    ...overrides,
  };
  return { api, calls };
}

interface TauriCall {
  command: string;
  args: Record<string, unknown> | undefined;
}

function createFakeTauriInvoke(
  handlers: Record<string, (args?: Record<string, unknown>) => unknown> = {}
): { invoke: TauriInvoke; calls: TauriCall[] } {
  const calls: TauriCall[] = [];
  const invoke: TauriInvoke = async <T>(
    command: string,
    args?: Record<string, unknown>
  ): Promise<T> => {
    calls.push({ command, args });
    const handler = handlers[command];
    if (!handler) throw new Error(`Command ${command} not found`);
    return handler(args) as T;
  };
  return { invoke, calls };
}

test('electronAdapter expõe metadados e delega as capacidades do preload', async () => {
  const { api, calls } = createFakeElectronApi();
  const bridge = createElectronAdapter(api);

  assert.equal(bridge.runtime, 'electron');
  assert.equal(bridge.isDesktop, true);
  assert.equal(bridge.platform, 'win32');
  assert.equal(bridge.appVersion, '3.2.0');

  await bridge.lockWorkstation();
  assert.deepEqual(await bridge.openAllowedApp('calc.exe'), { ok: true, target: 'calc.exe' });
  assert.deepEqual(await bridge.revealInExplorer('C:/tmp/a.txt'), {
    ok: true,
    path: 'C:/tmp/a.txt',
  });
  await bridge.openValidatedFile('C:/tmp/a.txt');
  await bridge.runUacUpdate('sfc_scan');
  await bridge.setSystemVolume('up');
  await bridge.setAudioDucking(true);
  await bridge.sendMediaKey('next');
  assert.deepEqual(await bridge.readClipboardText(), { text: 'clip' });
  await bridge.runWingetInstall('Microsoft.PowerShell');
  assert.equal(await bridge.getBackendEndpoint(), null);

  assert.deepEqual(calls, [
    { method: 'lockWorkstation', args: [] },
    { method: 'openAllowedApp', args: ['calc.exe'] },
    { method: 'revealInExplorer', args: ['C:/tmp/a.txt'] },
    { method: 'openValidatedFile', args: ['C:/tmp/a.txt'] },
    { method: 'runUacUpdate', args: ['sfc_scan'] },
    { method: 'setSystemVolume', args: ['up'] },
    { method: 'setAudioDucking', args: [true] },
    { method: 'sendMediaKey', args: ['next'] },
    { method: 'readClipboardText', args: [] },
    { method: 'runWingetInstall', args: ['Microsoft.PowerShell'] },
  ]);
});

test('electronAdapter normaliza plataforma, métodos ausentes e falhas de IPC', async () => {
  const { api } = createFakeElectronApi({ platform: 'freebsd' });
  assert.equal(createElectronAdapter(api).platform, 'other');

  const bare = createElectronAdapter({ isDesktop: true, platform: 'win32', appVersion: '' });
  assert.equal(bare.appVersion, null);
  await assert.rejects(
    bare.lockWorkstation(),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'bridge_unavailable'
  );

  const failing = createElectronAdapter({
    isDesktop: true,
    platform: 'win32',
    appVersion: '3.2.0',
    openAllowedApp: async () => {
      throw new Error('Aplicativo não autorizado');
    },
  });
  await assert.rejects(
    failing.openAllowedApp('evil.exe'),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'invoke_failed'
  );
});

test('tauriAdapter delega todos os comandos nativos endurecidos', async () => {
  const { invoke, calls } = createFakeTauriInvoke({
    open_allowed_app: (args) => ({ ok: true, target: args?.appName }),
    reveal_in_explorer: (args) => ({ ok: true, path: args?.targetPath }),
    open_validated_file: (args) => ({ ok: true, path: args?.targetPath }),
    run_uac_update: (args) => ({ ok: true, action: args?.action }),
    set_system_volume: (args) => ({ ok: true, direction: args?.direction }),
    set_audio_ducking: (args) => ({ ok: true, active: args?.active }),
    media_key: (args) => ({ ok: true, key: args?.key }),
    read_clipboard_text: () => ({ text: 'clip' }),
    run_winget_install: (args) => ({ ok: true, packageId: args?.packageId }),
    lock_workstation: () => ({ ok: true }),
    get_backend_endpoint: () => 'http://127.0.0.1:4317',
  });
  const bridge = createTauriAdapter(invoke);

  assert.equal((await bridge.openAllowedApp('calc.exe')).target, 'calc.exe');
  assert.equal((await bridge.revealInExplorer('C:/tmp')).path, 'C:/tmp');
  assert.equal((await bridge.openValidatedFile('C:/tmp/a.txt')).path, 'C:/tmp/a.txt');
  assert.equal((await bridge.runUacUpdate('sfc_scan')).action, 'sfc_scan');
  assert.equal((await bridge.setSystemVolume('up')).direction, 'up');
  assert.equal((await bridge.setAudioDucking(true)).active, true);
  assert.equal((await bridge.sendMediaKey('next')).key, 'next');
  assert.deepEqual(await bridge.readClipboardText(), { text: 'clip' });
  assert.equal(
    (await bridge.runWingetInstall('Microsoft.PowerShell')).packageId,
    'Microsoft.PowerShell'
  );
  assert.deepEqual(await bridge.lockWorkstation(), { ok: true });
  assert.deepEqual(await bridge.getBackendEndpoint(), {
    url: 'http://127.0.0.1:4317',
    status: 'ready',
  });

  assert.deepEqual(calls, [
    { command: 'open_allowed_app', args: { appName: 'calc.exe' } },
    { command: 'reveal_in_explorer', args: { targetPath: 'C:/tmp' } },
    { command: 'open_validated_file', args: { targetPath: 'C:/tmp/a.txt' } },
    { command: 'run_uac_update', args: { action: 'sfc_scan' } },
    { command: 'set_system_volume', args: { direction: 'up' } },
    { command: 'set_audio_ducking', args: { active: true } },
    { command: 'media_key', args: { key: 'next' } },
    { command: 'read_clipboard_text', args: undefined },
    { command: 'run_winget_install', args: { packageId: 'Microsoft.PowerShell' } },
    { command: 'lock_workstation', args: undefined },
    { command: 'get_backend_endpoint', args: undefined },
  ]);
});

test('tauriAdapter converte rejeição tipada do Rust em invoke_failed legível', async () => {
  const { invoke } = createFakeTauriInvoke({
    open_allowed_app: () => {
      throw {
        code: 'app_not_allowed',
        message: 'Aplicativo não autorizado pela política de segurança.',
      };
    },
  });

  await assert.rejects(
    createTauriAdapter(invoke).openAllowedApp('evil.exe'),
    (error: unknown) =>
      error instanceof DesktopBridgeError &&
      error.code === 'invoke_failed' &&
      error.message.includes('não autorizado')
  );
});


test('tauriAdapter normaliza o snapshot { url, status } do backend', async () => {
  const { invoke } = createFakeTauriInvoke({
    get_backend_endpoint: () => ({ url: 'http://127.0.0.1:4317', status: 'starting' }),
  });
  assert.deepEqual(await createTauriAdapter(invoke).getBackendEndpoint(), {
    url: 'http://127.0.0.1:4317',
    status: 'starting',
  });

  const { invoke: unknownStatusInvoke } = createFakeTauriInvoke({
    get_backend_endpoint: () => ({ url: 'http://127.0.0.1:4317', status: 'weird' }),
  });
  assert.deepEqual(await createTauriAdapter(unknownStatusInvoke).getBackendEndpoint(), {
    url: 'http://127.0.0.1:4317',
    status: 'unknown',
  });
});

test('tauriAdapter devolve not_implemented quando o comando não existe no Rust', async () => {
  const { invoke, calls } = createFakeTauriInvoke();
  const bridge = createTauriAdapter(invoke);

  await assert.rejects(
    bridge.openAllowedApp('calc.exe'),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'not_implemented'
  );
  await assert.rejects(
    bridge.lockWorkstation(),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'not_implemented'
  );
  assert.deepEqual(calls, [
    { command: 'open_allowed_app', args: { appName: 'calc.exe' } },
    { command: 'lock_workstation', args: undefined },
  ]);
});

test('tauriAdapter distingue falha de invocação de comando ausente', async () => {
  const { invoke } = createFakeTauriInvoke({
    reveal_in_explorer: () => {
      throw new Error('permission denied');
    },
  });
  const bridge = createTauriAdapter(invoke);

  await assert.rejects(
    bridge.revealInExplorer('C:/tmp'),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'invoke_failed'
  );
  await assert.rejects(
    createTauriAdapter().revealInExplorer('C:/tmp'),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'bridge_unavailable'
  );
});

test('adapter web informa isDesktop false e recusa operações nativas', async () => {
  const bridge = createWebAdapter();

  assert.equal(bridge.runtime, 'web');
  assert.equal(bridge.isDesktop, false);
  assert.equal(bridge.appVersion, null);
  assert.equal(await bridge.getBackendEndpoint(), null);
  await assert.rejects(
    bridge.setSystemVolume('up'),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'unsupported_in_web'
  );
  await assert.rejects(
    bridge.readClipboardText(),
    (error: unknown) => error instanceof DesktopBridgeError && error.code === 'unsupported_in_web'
  );
});

test('getDesktopBridge seleciona tauri, electron ou web', () => {
  const { api } = createFakeElectronApi();
  const { invoke } = createFakeTauriInvoke();

  const bothHosts: DesktopHost = { __TAURI_INTERNALS__: { invoke }, calmonDesktop: api };
  assert.equal(detectDesktopRuntime(bothHosts), 'tauri');
  assert.equal(getDesktopBridge(bothHosts).runtime, 'tauri');

  assert.equal(detectDesktopRuntime({ calmonDesktop: api }), 'electron');
  assert.equal(getDesktopBridge({ calmonDesktop: api }).runtime, 'electron');
  assert.equal(getDesktopBridge({ calmonDesktop: api }).platform, 'win32');

  assert.equal(detectDesktopRuntime({}), 'web');
  assert.equal(getDesktopBridge({}).runtime, 'web');
  assert.equal(detectDesktopRuntime(undefined), 'web');
  assert.equal(getDesktopBridge(undefined).runtime, 'web');
});

test('tauriAdapter assina a visibilidade da janela e consulta o estado atual', async () => {
  const calls: TauriCall[] = [];
  let registered: ((message: unknown) => void) | undefined;
  let callbackId = 0;
  const callbackIds: number[] = [];

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === 'plugin:event|listen') return 7;
    if (command === 'is_main_window_hidden') return true;
    if (command === 'plugin:event|unlisten') return undefined;
    throw new Error(`Command ${command} not found`);
  }) as TauriInvoke;
  const transformCallback = (callback: (message: unknown) => void) => {
    registered = callback;
    callbackId += 1;
    return callbackId;
  };

  const bridge = createTauriAdapter(invoke, transformCallback, (id) => callbackIds.push(id));
  const hidden: boolean[] = [];
  const unsubscribe = bridge.onMainWindowVisibilityChange((value) => hidden.push(value));

  // Deixa o listen e a consulta inicial resolverem.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(hidden, [true]);
  assert.deepEqual(calls[0], {
    command: 'plugin:event|listen',
    args: {
      event: 'calmon:main-window-visibility',
      target: { kind: 'Any' },
      handler: 1,
    },
  });

  registered?.({
    event: 'calmon:main-window-visibility',
    id: 7,
    payload: { hidden: false },
  });
  assert.deepEqual(hidden, [true, false]);

  unsubscribe();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(callbackIds, [1]);
  assert.deepEqual(calls[calls.length - 1], {
    command: 'plugin:event|unlisten',
    args: { event: 'calmon:main-window-visibility', eventId: 7 },
  });
});

test('tauriAdapter sem transformCallback não assina visibilidade', () => {
  const { invoke } = createFakeTauriInvoke();
  const bridge = createTauriAdapter(invoke);
  const off = bridge.onMainWindowVisibilityChange(() => {});
  assert.equal(typeof off, 'function');
  off();
});
