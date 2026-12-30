export interface DesktopAction {
  type?: string;
  target?: string;
  direction?: string;
  key?: string;
}

interface TauriInternals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

/** Interpreta o resultado real do comando nativo; não confunde IPC concluído com ação executada. */
function nativeCommandSucceeded(result: unknown): boolean {
  if (typeof result !== 'object' || result === null || !('ok' in result)) return false;
  return (result as { ok?: unknown }).ok === true;
}

/** Executa ações nativas permitidas pelo backend através do shell Tauri. */
export async function executeDesktopAction(action: DesktopAction): Promise<boolean> {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return false;

  if (action.type === 'openApp' && action.target) {
    const result = await invoke('open_allowed_app', { target: action.target });
    return nativeCommandSucceeded(result);
  }
  if (action.type === 'volume' && action.direction) {
    const result = await invoke('set_system_volume', { direction: action.direction });
    return nativeCommandSucceeded(result);
  }
  if (action.type === 'mediaKey' && action.key) {
    const aliases: Record<string, string> = {
      nexttrack: 'next',
      prevtrack: 'prev',
      playpause: 'play_pause',
    };
    const key = aliases[action.key] ?? action.key;
    if (!['next', 'prev', 'play_pause'].includes(key)) return false;
    const result = await invoke('media_key', { key });
    return nativeCommandSucceeded(result);
  }
  return false;
}
