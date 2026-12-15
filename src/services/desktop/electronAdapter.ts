import {
  DesktopBridgeError,
  invokeFailed,
  normalizeDesktopPlatform,
  readBooleanField,
  readClipboardResult,
  readDesktopResult,
  readStringField,
  type ClipboardTextResult,
  type DesktopBridge,
  type DesktopPlatform,
  type MediaKey,
  type UacUpdateAction,
  type VolumeDirection,
} from './types';

/**
 * Superfície exposta por electron/preload.cjs em `window.calmonDesktop`.
 * Métodos são opcionais para tolerar builds antigos do preload.
 */
export interface CalmonDesktopApi {
  readonly isDesktop: boolean;
  readonly platform: string;
  readonly appVersion: string;
  lockWorkstation?: () => Promise<unknown>;
  openAllowedApp?: (appName: string) => Promise<unknown>;
  revealInExplorer?: (targetPath: string) => Promise<unknown>;
  openValidatedFile?: (targetPath: string) => Promise<unknown>;
  runUacUpdate?: (action: string) => Promise<unknown>;
  setSystemVolume?: (direction: string) => Promise<unknown>;
  setAudioDucking?: (active: boolean) => Promise<unknown>;
  sendMediaKey?: (key: string) => Promise<unknown>;
  readClipboardText?: () => Promise<unknown>;
  runWingetInstall?: (packageId: string) => Promise<unknown>;
}

declare global {
  interface Window {
    calmonDesktop?: CalmonDesktopApi;
  }
}

function unavailable(operation: string): DesktopBridgeError {
  return new DesktopBridgeError(
    'bridge_unavailable',
    operation,
    `window.calmonDesktop.${operation} não está disponível nesta versão do app.`
  );
}

/** Adaptador do preload Electron. Não executa nada além dos métodos expostos. */
export function createElectronAdapter(api: CalmonDesktopApi): DesktopBridge {
  const platform: DesktopPlatform = normalizeDesktopPlatform(api.platform);
  const appVersion =
    typeof api.appVersion === 'string' && api.appVersion.trim() ? api.appVersion : null;

  async function call(operation: string, run: () => Promise<unknown>): Promise<unknown> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof DesktopBridgeError) throw error;
      throw invokeFailed(operation, error);
    }
  }

  return {
    runtime: 'electron',
    isDesktop: true,
    platform,
    appVersion,

    async lockWorkstation() {
      const method = api.lockWorkstation;
      if (!method) throw unavailable('lockWorkstation');
      return readDesktopResult(await call('lockWorkstation', () => method()), 'lockWorkstation');
    },

    async openAllowedApp(appName) {
      const method = api.openAllowedApp;
      if (!method) throw unavailable('openAllowedApp');
      const raw = await call('openAllowedApp', () => method(appName));
      const result = readDesktopResult(raw, 'openAllowedApp');
      const target = readStringField(raw, 'target');
      return target ? { ...result, target } : result;
    },

    async revealInExplorer(targetPath) {
      const method = api.revealInExplorer;
      if (!method) throw unavailable('revealInExplorer');
      const raw = await call('revealInExplorer', () => method(targetPath));
      const result = readDesktopResult(raw, 'revealInExplorer');
      const path = readStringField(raw, 'path');
      return path ? { ...result, path } : result;
    },

    async openValidatedFile(targetPath) {
      const method = api.openValidatedFile;
      if (!method) throw unavailable('openValidatedFile');
      const raw = await call('openValidatedFile', () => method(targetPath));
      const result = readDesktopResult(raw, 'openValidatedFile');
      const path = readStringField(raw, 'path');
      const error = readStringField(raw, 'error');
      return {
        ...result,
        ...(path === undefined ? {} : { path }),
        ...(error === undefined ? {} : { error }),
      };
    },

    async runUacUpdate(action: UacUpdateAction) {
      const method = api.runUacUpdate;
      if (!method) throw unavailable('runUacUpdate');
      const raw = await call('runUacUpdate', () => method(action));
      const result = readDesktopResult(raw, 'runUacUpdate');
      const reported = readStringField(raw, 'action');
      return reported === undefined ? result : { ...result, action: reported };
    },

    async setSystemVolume(direction: VolumeDirection) {
      const method = api.setSystemVolume;
      if (!method) throw unavailable('setSystemVolume');
      const raw = await call('setSystemVolume', () => method(direction));
      const result = readDesktopResult(raw, 'setSystemVolume');
      const reported = readStringField(raw, 'direction');
      return reported === undefined ? result : { ...result, direction: reported };
    },

    async setAudioDucking(active: boolean) {
      const method = api.setAudioDucking;
      if (!method) throw unavailable('setAudioDucking');
      const raw = await call('setAudioDucking', () => method(active));
      const result = readDesktopResult(raw, 'setAudioDucking');
      const reported = readBooleanField(raw, 'active');
      return reported === undefined ? result : { ...result, active: reported };
    },

    async sendMediaKey(key: MediaKey) {
      const method = api.sendMediaKey;
      if (!method) throw unavailable('sendMediaKey');
      const raw = await call('sendMediaKey', () => method(key));
      const result = readDesktopResult(raw, 'sendMediaKey');
      const reported = readStringField(raw, 'key');
      return reported === undefined ? result : { ...result, key: reported };
    },

    async readClipboardText(): Promise<ClipboardTextResult> {
      const method = api.readClipboardText;
      if (!method) throw unavailable('readClipboardText');
      return readClipboardResult(await call('readClipboardText', () => method()), 'readClipboardText');
    },

    async runWingetInstall(packageId: string) {
      const method = api.runWingetInstall;
      if (!method) throw unavailable('runWingetInstall');
      const raw = await call('runWingetInstall', () => method(packageId));
      const result = readDesktopResult(raw, 'runWingetInstall');
      const reported = readStringField(raw, 'packageId');
      return reported === undefined ? result : { ...result, packageId: reported };
    },

    async getBackendEndpoint(): Promise<string | null> {
      // O endpoint do backend é interno ao processo principal do Electron.
      return null;
    },

    onMainWindowVisibilityChange() {
      // No Electron o hide da BrowserWindow já atualiza visibilityState.
      return () => {};
    },
  };
}
