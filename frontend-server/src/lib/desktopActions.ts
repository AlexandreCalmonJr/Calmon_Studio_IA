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

/** Executa ações nativas permitidas pelo backend através do shell Tauri. */
export async function executeDesktopAction(action: DesktopAction): Promise<boolean> {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals?.invoke) return false;

  if (action.type === 'openApp' && action.target) {
    await internals.invoke('open_allowed_app', { target: action.target });
    return true;
  }
  if (action.type === 'volume' && action.direction) {
    await internals.invoke('set_system_volume', { direction: action.direction });
    return true;
  }
  if (action.type === 'mediaKey' && action.key) {
    const key =
      action.key === 'nexttrack' ? 'next' :
      action.key === 'prevtrack' ? 'prev' :
      action.key === 'playpause' ? 'play_pause' : action.key;
    await internals.invoke('media_key', { key });
    return true;
  }
  return false;
}
