import { createElectronAdapter, type CalmonDesktopApi } from './electronAdapter';
import { createTauriAdapter, type TauriInternals } from './tauriAdapter';
import { DesktopBridgeError, type DesktopBridge, type DesktopRuntime } from './types';

/** Janela mínima necessária para detectar o runtime (facilita fakes em teste). */
export interface DesktopHost {
  calmonDesktop?: CalmonDesktopApi;
  __TAURI_INTERNALS__?: TauriInternals;
}

function defaultHost(): DesktopHost | undefined {
  return typeof window === 'undefined' ? undefined : window;
}

function unsupported(operation: string): DesktopBridgeError {
  return new DesktopBridgeError(
    'unsupported_in_web',
    operation,
    `${operation} só está disponível no app desktop.`
  );
}

/** Fallback para navegador: informa que não é desktop e recusa operações nativas. */
export function createWebAdapter(): DesktopBridge {
  return {
    runtime: 'web',
    isDesktop: false,
    platform: 'other',
    appVersion: null,

    async lockWorkstation() {
      throw unsupported('lockWorkstation');
    },
    async openAllowedApp() {
      throw unsupported('openAllowedApp');
    },
    async revealInExplorer() {
      throw unsupported('revealInExplorer');
    },
    async openValidatedFile() {
      throw unsupported('openValidatedFile');
    },
    async runUacUpdate() {
      throw unsupported('runUacUpdate');
    },
    async setSystemVolume() {
      throw unsupported('setSystemVolume');
    },
    async setAudioDucking() {
      throw unsupported('setAudioDucking');
    },
    async sendMediaKey() {
      throw unsupported('sendMediaKey');
    },
    async readClipboardText() {
      throw unsupported('readClipboardText');
    },
    async runWingetInstall() {
      throw unsupported('runWingetInstall');
    },
    async getBackendEndpoint() {
      return null;
    },
    onMainWindowVisibilityChange() {
      // Navegador usa `visibilitychange` do documento (ver usePageVisibility).
      return () => {};
    },
  };
}

/** Ordem de detecção: Tauri, Electron, web. */
export function detectDesktopRuntime(
  host: DesktopHost | undefined = defaultHost()
): DesktopRuntime {
  if (host && '__TAURI_INTERNALS__' in host) return 'tauri';
  if (host?.calmonDesktop) return 'electron';
  return 'web';
}

export function getDesktopBridge(
  host: DesktopHost | undefined = defaultHost()
): DesktopBridge {
  const runtime = detectDesktopRuntime(host);
  if (runtime === 'tauri') {
    return createTauriAdapter(
      host?.__TAURI_INTERNALS__?.invoke,
      host?.__TAURI_INTERNALS__?.transformCallback,
      host?.__TAURI_INTERNALS__?.unregisterCallback
    );
  }
  if (runtime === 'electron' && host?.calmonDesktop) {
    return createElectronAdapter(host.calmonDesktop);
  }
  return createWebAdapter();
}
