/**
 * Fase 5 — Barramento Tipado e Cache Unificado de Eventos do Frontend (`appBus`).
 *
 * Substitui `window.dispatchEvent(new CustomEvent(...))` e `window.addEventListener(...)`
 * soltos por um pub/sub tipado em memória com unsubscribe automático e zero vazamento global.
 */

export interface AppEventMap {
  'calmon:agents-updated': void;
  'calmon:open-agent-chat': { agentId: string; agentName?: string };
  'calmon:session-deleted': { sessionId: string };
  'calmon:brain-switched': { id?: string; name?: string; mode?: string; profileId?: string; baseUrl?: string };
  'calmon:open-android-pairing': void;
  'calmon:open-access-management': void;
  'calmon_ui_preferences_changed': void;
  'calmon_voice_prefs_changed': void;
  'calmon_rail_agents_mode_changed': void;
}

export type AppEventName = keyof AppEventMap;
type Listener<T> = (detail: T) => void;

class TypedAppEventBus {
  private readonly listeners = new Map<AppEventName, Set<Listener<any>>>();

  public emit<K extends AppEventName>(
    event: K,
    ...args: AppEventMap[K] extends void ? [] : [AppEventMap[K]]
  ): void {
    const detail = args[0] as AppEventMap[K];
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try {
        fn(detail);
      } catch (err) {
        console.warn(`[appBus] Erro no listener de ${String(event)}:`, err);
      }
    }
  }

  public on<K extends AppEventName>(event: K, handler: Listener<AppEventMap[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) {
        this.listeners.delete(event);
      }
    };
  }
}

export const appBus = new TypedAppEventBus();

export function emitAppEvent<K extends AppEventName>(
  event: K,
  ...args: AppEventMap[K] extends void ? [] : [AppEventMap[K]]
): void {
  appBus.emit(event, ...args);
}

export function subscribeAppEvent<K extends AppEventName>(
  event: K,
  handler: Listener<AppEventMap[K]>
): () => void {
  return appBus.on(event, handler);
}
