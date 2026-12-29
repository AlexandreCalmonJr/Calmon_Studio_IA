/**
 * Fila local de pedidos feitos em modo offline no Modo Assistente.
 *
 * O HUD grava os pedidos quando está sem rede e os reenvia ao Cérebro assim
 * que a conexão volta. Este módulo concentra a leitura/escrita no storage e o
 * algoritmo de flush para que o comportamento seja testável fora do React.
 *
 * A chave usada deve chegar já escopada por conta (getAccountStorageKey) —
 * assim uma fila de um usuário nunca vaza para outro no mesmo dispositivo.
 */

export const OFFLINE_QUEUE_STORAGE_KEY = 'calmon_offline_pending_queue';

export interface OfflinePendingEntry {
  prompt: string;
  ts: number;
}

export interface OfflineQueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OfflineQueueFlushDeps {
  storage: OfflineQueueStorage;
  /** Chave já escopada por conta. */
  storageKey: string;
  /** Enfileira um item no backend e devolve o id gerado (ou null em falha). */
  enqueue: (entry: OfflinePendingEntry) => Promise<string | null>;
  /** Marca os itens como sincronizados no backend. */
  markSynced?: (ids: string[]) => Promise<void>;
}

export interface OfflineQueueFlushResult {
  synced: number;
  remaining: number;
}

function isOfflinePendingEntry(value: unknown): value is OfflinePendingEntry {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<OfflinePendingEntry>;
  return typeof candidate.prompt === 'string' && typeof candidate.ts === 'number';
}

export function readOfflineQueue(
  storage: OfflineQueueStorage,
  storageKey: string
): OfflinePendingEntry[] {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isOfflinePendingEntry).map((entry) => ({
      prompt: entry.prompt,
      ts: entry.ts,
    }));
  } catch {
    return [];
  }
}

export function writeOfflineQueue(
  storage: OfflineQueueStorage,
  storageKey: string,
  entries: OfflinePendingEntry[]
): void {
  try {
    if (entries.length === 0) {
      storage.removeItem(storageKey);
      return;
    }
    storage.setItem(storageKey, JSON.stringify(entries));
  } catch {
    // Storage indisponível (modo privado/cota): a fila segue só em memória.
  }
}

export function enqueueOfflinePrompt(
  storage: OfflineQueueStorage,
  storageKey: string,
  prompt: string,
  ts: number = Date.now()
): OfflinePendingEntry[] {
  const entries = readOfflineQueue(storage, storageKey);
  entries.push({ prompt, ts });
  writeOfflineQueue(storage, storageKey, entries);
  return entries;
}

/**
 * Reenvia a fila local. Itens que falharem permanecem salvos para a próxima
 * tentativa — nunca descartamos dados do usuário por uma falha momentânea.
 */
export async function flushOfflineQueue(
  deps: OfflineQueueFlushDeps
): Promise<OfflineQueueFlushResult> {
  const { storage, storageKey, enqueue, markSynced } = deps;
  const pending = readOfflineQueue(storage, storageKey);
  if (pending.length === 0) return { synced: 0, remaining: 0 };

  const remaining: OfflinePendingEntry[] = [];
  const syncedIds: string[] = [];

  for (const entry of pending) {
    try {
      const id = await enqueue(entry);
      if (id) syncedIds.push(id);
      else remaining.push(entry);
    } catch {
      remaining.push(entry);
    }
  }

  if (syncedIds.length > 0 && markSynced) {
    try {
      await markSynced(syncedIds);
    } catch {
      // O backend já recebeu os itens; seguem pendentes lá até o próximo sync.
    }
  }

  writeOfflineQueue(storage, storageKey, remaining);
  return { synced: syncedIds.length, remaining: remaining.length };
}
