import {
  DesktopBridgeError,
  errorMessage,
  invalidResponse,
  readDesktopResult,
  readStringField,
  type DesktopBridge,
} from './types';

/**
 * Contrato de baixo nível do Tauri 2: `window.__TAURI_INTERNALS__.invoke`.
 * É o mesmo usado por `@tauri-apps/api`, sem depender do pacote.
 */
export interface TauriInvoke {
  <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

export interface TauriInternals {
  invoke: TauriInvoke;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

/** Nomes estáveis combinados com o shell Rust (src-tauri/src/lib.rs). */
const COMMANDS = {
  getBackendEndpoint: 'get_backend_endpoint',
  openAllowedApp: 'open_allowed_app',
  revealInExplorer: 'reveal_in_explorer',
} as const;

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
 * aceita um comando arbitrário vindo do chamador.
 */
export function createTauriAdapter(invoke?: TauriInvoke): DesktopBridge {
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
      throw notImplemented('lockWorkstation');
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

    async openValidatedFile() {
      throw notImplemented('openValidatedFile');
    },

    async runUacUpdate() {
      throw notImplemented('runUacUpdate');
    },

    async setSystemVolume() {
      throw notImplemented('setSystemVolume');
    },

    async setAudioDucking() {
      throw notImplemented('setAudioDucking');
    },

    async sendMediaKey() {
      throw notImplemented('sendMediaKey');
    },

    async readClipboardText() {
      throw notImplemented('readClipboardText');
    },

    async runWingetInstall() {
      throw notImplemented('runWingetInstall');
    },

    async getBackendEndpoint() {
      const raw = await call('getBackendEndpoint', COMMANDS.getBackendEndpoint);
      if (raw === null || raw === undefined) return null;
      if (typeof raw === 'string') return raw;
      const endpoint = readStringField(raw, 'endpoint') ?? readStringField(raw, 'url');
      if (endpoint) return endpoint;
      throw invalidResponse('getBackendEndpoint', 'esperado string ou { endpoint }');
    },
  };
}
