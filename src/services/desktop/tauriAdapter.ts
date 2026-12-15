import {
  DesktopBridgeError,
  errorMessage,
  invalidResponse,
  readBooleanField,
  readClipboardResult,
  readDesktopResult,
  readStringField,
  type BackendEndpointInfo,
  type BackendEndpointStatus,
  type ClipboardTextResult,
  type DesktopBridge,
  type MediaKey,
  type UacUpdateAction,
  type VolumeDirection,
} from './types';
import {
  listenTauriEvent,
  type TauriInvoke,
  type TauriTransformCallback,
} from './tauriEvents';

export type { TauriInvoke } from './tauriEvents';

/**
 * Contrato de baixo nível do Tauri 2: `window.__TAURI_INTERNALS__`.
 * É o mesmo usado por `@tauri-apps/api`, sem depender do pacote.
 */
export interface TauriInternals {
  invoke: TauriInvoke;
  transformCallback?: TauriTransformCallback;
  unregisterCallback?: (id: number) => void;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

/**
 * Nomes estáveis combinados com o shell Rust (src-tauri/src/lib.rs). O
 * chamador nunca escolhe o comando: só estas chaves fixas são usadas.
 */
const COMMANDS = {
  getBackendEndpoint: 'get_backend_endpoint',
  isMainWindowHidden: 'is_main_window_hidden',
  lockWorkstation: 'lock_workstation',
  openAllowedApp: 'open_allowed_app',
  revealInExplorer: 'reveal_in_explorer',
  openValidatedFile: 'open_validated_file',
  runUacUpdate: 'run_uac_update',
  setSystemVolume: 'set_system_volume',
  setAudioDucking: 'set_audio_ducking',
  sendMediaKey: 'media_key',
  readClipboardText: 'read_clipboard_text',
  runWingetInstall: 'run_winget_install',
} as const;

/**
 * Evento de visibilidade da janela principal emitido pelo shell Rust.
 * Mesmo nome de `MAIN_WINDOW_VISIBILITY_EVENT` em
 * src-tauri/src/commands/window.rs.
 */
const MAIN_WINDOW_VISIBILITY_EVENT = 'calmon:main-window-visibility';

function notImplemented(operation: string, command?: string): DesktopBridgeError {
  return new DesktopBridgeError(
    'not_implemented',
    operation,
    command
      ? `O comando Tauri "${command}" ainda não existe no shell Rust.`
      : `A operação ${operation} ainda não tem comando Tauri implementado no shell Rust.`
  );
}

/** Tauri rejeita comandos não registrados com uma mensagem textual. */
function isUnknownCommand(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  if (message.includes('unknown command')) return true;
  return (
    message.includes('command') &&
    (message.includes('not found') || message.includes('not registered'))
  );
}

/**
 * Adaptador Tauri 2. Só chama comandos fixos declarados em COMMANDS; nunca
 * aceita um comando arbitrário vindo do chamador. Toda validação de entrada
 * acontece de novo no Rust (allowlist, path guard, enums, regex).
 */
export function createTauriAdapter(
  invoke?: TauriInvoke,
  transformCallback?: TauriTransformCallback,
  unregisterCallback?: (id: number) => void
): DesktopBridge {
  async function call(
    operation: string,
    command: string,
    args?: Record<string, unknown>
  ): Promise<unknown> {
    if (!invoke) {
      throw new DesktopBridgeError(
        'bridge_unavailable',
        operation,
        'window.__TAURI_INTERNALS__.invoke não está disponível.'
      );
    }
    try {
      return await invoke(command, args);
    } catch (error) {
      if (isUnknownCommand(error)) throw notImplemented(operation, command);
      throw new DesktopBridgeError(
        'invoke_failed',
        operation,
        `Falha em ${operation}: ${errorMessage(error)}`
      );
    }
  }

  return {
    runtime: 'tauri',
    isDesktop: true,
    // O shell Tauri ainda não expõe plataforma/versão por comando estável.
    platform: 'other',
    appVersion: null,

    async lockWorkstation() {
      const raw = await call('lockWorkstation', COMMANDS.lockWorkstation);
      return readDesktopResult(raw, 'lockWorkstation');
    },

    async openAllowedApp(appName) {
      const raw = await call('openAllowedApp', COMMANDS.openAllowedApp, { appName });
      const result = readDesktopResult(raw, 'openAllowedApp');
      const target = readStringField(raw, 'target');
      return target ? { ...result, target } : result;
    },

    async revealInExplorer(targetPath) {
      const raw = await call('revealInExplorer', COMMANDS.revealInExplorer, { targetPath });
      const result = readDesktopResult(raw, 'revealInExplorer');
      const path = readStringField(raw, 'path');
      return path ? { ...result, path } : result;
    },

    async openValidatedFile(targetPath) {
      const raw = await call('openValidatedFile', COMMANDS.openValidatedFile, { targetPath });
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
      const raw = await call('runUacUpdate', COMMANDS.runUacUpdate, { action });
      const result = readDesktopResult(raw, 'runUacUpdate');
      const reported = readStringField(raw, 'action');
      return reported === undefined ? result : { ...result, action: reported };
    },

    async setSystemVolume(direction: VolumeDirection) {
      const raw = await call('setSystemVolume', COMMANDS.setSystemVolume, { direction });
      const result = readDesktopResult(raw, 'setSystemVolume');
      const reported = readStringField(raw, 'direction');
      return reported === undefined ? result : { ...result, direction: reported };
    },

    async setAudioDucking(active: boolean) {
      const raw = await call('setAudioDucking', COMMANDS.setAudioDucking, { active });
      const result = readDesktopResult(raw, 'setAudioDucking');
      const reported = readBooleanField(raw, 'active');
      return reported === undefined ? result : { ...result, active: reported };
    },

    async sendMediaKey(key: MediaKey) {
      const raw = await call('sendMediaKey', COMMANDS.sendMediaKey, { key });
      const result = readDesktopResult(raw, 'sendMediaKey');
      const reported = readStringField(raw, 'key');
      return reported === undefined ? result : { ...result, key: reported };
    },

    async readClipboardText(): Promise<ClipboardTextResult> {
      const raw = await call('readClipboardText', COMMANDS.readClipboardText);
      return readClipboardResult(raw, 'readClipboardText');
    },

    async runWingetInstall(packageId: string) {
      const raw = await call('runWingetInstall', COMMANDS.runWingetInstall, { packageId });
      const result = readDesktopResult(raw, 'runWingetInstall');
      const reported = readStringField(raw, 'packageId');
      return reported === undefined ? result : { ...result, packageId: reported };
    },

    async getBackendEndpoint(): Promise<BackendEndpointInfo | null> {
      const raw = await call('getBackendEndpoint', COMMANDS.getBackendEndpoint);
      if (raw === null || raw === undefined) return null;
      if (typeof raw === 'string') return { url: raw, status: 'ready' };
      const url = readStringField(raw, 'url') ?? readStringField(raw, 'endpoint') ?? null;
      const rawStatus = readStringField(raw, 'status');
      const status: BackendEndpointStatus =
        rawStatus === 'ready' ||
        rawStatus === 'starting' ||
        rawStatus === 'failed' ||
        rawStatus === 'stopped'
          ? rawStatus
          : 'unknown';
      if (url === null && status === 'unknown') {
        throw invalidResponse('getBackendEndpoint', 'esperado { url, status }');
      }
      return { url, status };
    },

    onMainWindowVisibilityChange(listener) {
      if (!invoke || !transformCallback) return () => {};

      let disposed = false;
      let unlisten: (() => Promise<void>) | null = null;

      void (async () => {
        const off = await listenTauriEvent(
          { invoke, transformCallback, unregisterCallback },
          MAIN_WINDOW_VISIBILITY_EVENT,
          (payload) => {
            const hidden = readBooleanField(payload, 'hidden');
            if (hidden !== undefined) listener(hidden);
          }
        );
        if (disposed) {
          await off();
          return;
        }
        unlisten = off;

        // O hide do setup/benchmark pode ter acontecido antes do WebView
        // carregar; consulta o estado atual para não perder o sinal inicial.
        const hidden = await call('onMainWindowVisibilityChange', COMMANDS.isMainWindowHidden);
        if (!disposed && typeof hidden === 'boolean') listener(hidden);
      })().catch((error: unknown) => {
        // Sem evento nativo, `visibilitychange` do documento continua valendo.
        console.warn(
          `[desktop] visibilidade nativa indisponível: ${errorMessage(error)}`
        );
      });

      return () => {
        disposed = true;
        const off = unlisten;
        unlisten = null;
        if (off) void off();
      };
    },
  };
}
