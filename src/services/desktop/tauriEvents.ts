/**
 * Listener de eventos Tauri 2 via contrato `window.__TAURI_INTERNALS__`.
 *
 * Espelha o que `@tauri-apps/api/event` faz, sem adicionar dependência:
 * `transformCallback` registra o handler no WebView e `plugin:event|listen`
 * devolve o id do listener no shell Rust.
 */

import { toRecord } from './types';

/** Assinatura de `__TAURI_INTERNALS__.invoke`. */
export interface TauriInvoke {
  <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

/** Registra um callback no WebView e devolve o id usado pelo IPC. */
export type TauriTransformCallback = (
  callback: (event: unknown) => void,
  once?: boolean
) => number;

/** Parte do contrato `__TAURI_INTERNALS__` necessária para ouvir eventos. */
export interface TauriEventInternals {
  invoke: TauriInvoke;
  transformCallback: TauriTransformCallback;
  /** Remove o callback do registro do WebView (evita vazar no unmount). */
  unregisterCallback?: (id: number) => void;
}

const EVENT_LISTEN = 'plugin:event|listen';
const EVENT_UNLISTEN = 'plugin:event|unlisten';

/**
 * Assina `event` e devolve a função assíncrona de cancelamento.
 *
 * O handler recebe apenas o payload; o envelope `{ event, id, payload }` do
 * Tauri é desembrulhado aqui.
 */
export async function listenTauriEvent(
  internals: TauriEventInternals,
  event: string,
  handler: (payload: unknown) => void
): Promise<() => Promise<void>> {
  const handlerId = internals.transformCallback((message) => {
    const record = toRecord(message);
    if (!record || record.event !== event) return;
    handler(record.payload);
  });

  let eventId: number;
  try {
    eventId = await internals.invoke<number>(EVENT_LISTEN, {
      event,
      // O listener já é registrado no WebView chamador; `Any` evita acoplar
      // o frontend ao label da janela.
      target: { kind: 'Any' },
      handler: handlerId,
    });
  } catch (error) {
    internals.unregisterCallback?.(handlerId);
    throw error;
  }

  return async () => {
    internals.unregisterCallback?.(handlerId);
    await internals.invoke(EVENT_UNLISTEN, { event, eventId });
  };
}
