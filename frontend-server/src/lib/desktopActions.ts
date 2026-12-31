export interface DesktopAction {
  type?: string;
  target?: string;
  direction?: string;
  key?: string;
}

export type DesktopActionResult =
  | { status: 'executed' }
  | { status: 'unavailable' }
  | { status: 'failed'; reason: string };

interface TauriInternals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

/** Converte o retorno IPC em resultado explícito, sem confundir IPC com execução. */
function nativeCommandResult(result: unknown): DesktopActionResult {
  if (typeof result !== 'object' || result === null || !('ok' in result)) {
    return { status: 'failed', reason: 'O host não retornou um resultado válido.' };
  }
  const value = result as { ok?: unknown; reason?: unknown };
  if (value.ok === true) return { status: 'executed' };
  return {
    status: 'failed',
    reason: typeof value.reason === 'string' && value.reason.trim()
      ? value.reason
      : 'O host não confirmou a execução da ação.',
  };
}

/** Executa somente ações nativas permitidas pelo backend através do IPC Tauri. */
export async function executeDesktopAction(action: DesktopAction): Promise<DesktopActionResult> {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return { status: 'unavailable' };

  if (action.type === 'openApp' && action.target) {
    return nativeCommandResult(await invoke('open_allowed_app', { target: action.target }));
  }
  if (action.type === 'volume' && action.direction) {
    return nativeCommandResult(await invoke('set_system_volume', { direction: action.direction }));
  }
  if (action.type === 'mediaKey' && action.key) {
    const aliases: Record<string, string> = {
      nexttrack: 'next',
      prevtrack: 'prev',
      playpause: 'play_pause',
    };
    const key = aliases[action.key] ?? action.key;
    if (!['next', 'prev', 'play_pause'].includes(key)) {
      return { status: 'failed', reason: 'Tecla de mídia não permitida.' };
    }
    return nativeCommandResult(await invoke('media_key', { key }));
  }
  return { status: 'failed', reason: 'Ação desktop ausente ou não permitida.' };
}
