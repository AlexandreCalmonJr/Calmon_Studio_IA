import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueOfflinePrompt,
  flushOfflineQueue,
  readOfflineQueue,
  writeOfflineQueue,
  type OfflinePendingEntry,
  type OfflineQueueStorage,
} from '../offline/offlineQueue';

class MemoryStorage implements OfflineQueueStorage {
  private store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  has(key: string): boolean {
    return this.store.has(key);
  }
}

const KEY = 'calmon_offline_pending_queue:admin';

test('readOfflineQueue ignora conteúdo inválido e entradas malformadas', () => {
  const storage = new MemoryStorage();

  assert.deepEqual(readOfflineQueue(storage, KEY), []);

  storage.setItem(KEY, 'não é json');
  assert.deepEqual(readOfflineQueue(storage, KEY), []);

  storage.setItem(KEY, JSON.stringify({ prompt: 'x', ts: 1 }));
  assert.deepEqual(readOfflineQueue(storage, KEY), []);

  storage.setItem(
    KEY,
    JSON.stringify([{ prompt: 'válido', ts: 2 }, { prompt: 123, ts: 3 }, null, { ts: 4 }])
  );
  assert.deepEqual(readOfflineQueue(storage, KEY), [{ prompt: 'válido', ts: 2 }]);
});

test('enqueueOfflinePrompt acumula pedidos e remove a chave quando a fila esvazia', () => {
  const storage = new MemoryStorage();

  enqueueOfflinePrompt(storage, KEY, 'primeiro', 10);
  const entries = enqueueOfflinePrompt(storage, KEY, 'segundo', 20);

  assert.deepEqual(entries, [
    { prompt: 'primeiro', ts: 10 },
    { prompt: 'segundo', ts: 20 },
  ]);
  assert.deepEqual(readOfflineQueue(storage, KEY), entries);

  writeOfflineQueue(storage, KEY, []);
  assert.equal(storage.has(KEY), false);
});

test('flushOfflineQueue sincroniza tudo e limpa a fila local', async () => {
  const storage = new MemoryStorage();
  writeOfflineQueue(storage, KEY, [
    { prompt: 'a', ts: 1 },
    { prompt: 'b', ts: 2 },
  ]);

  const enqueued: OfflinePendingEntry[] = [];
  const marked: string[][] = [];

  const result = await flushOfflineQueue({
    storage,
    storageKey: KEY,
    enqueue: async (entry) => {
      enqueued.push(entry);
      return `id_${entry.prompt}`;
    },
    markSynced: async (ids) => {
      marked.push(ids);
    },
  });

  assert.deepEqual(result, { synced: 2, remaining: 0 });
  assert.deepEqual(enqueued, [
    { prompt: 'a', ts: 1 },
    { prompt: 'b', ts: 2 },
  ]);
  assert.deepEqual(marked, [['id_a', 'id_b']]);
  assert.equal(storage.has(KEY), false);
});

test('flushOfflineQueue preserva itens que falharam e remove só os sincronizados', async () => {
  const storage = new MemoryStorage();
  writeOfflineQueue(storage, KEY, [
    { prompt: 'ok', ts: 1 },
    { prompt: 'rejeitado', ts: 2 },
    { prompt: 'sem-id', ts: 3 },
  ]);

  const marked: string[][] = [];
  const result = await flushOfflineQueue({
    storage,
    storageKey: KEY,
    enqueue: async (entry) => {
      if (entry.prompt === 'rejeitado') throw new Error('offline');
      if (entry.prompt === 'sem-id') return null;
      return 'id_ok';
    },
    markSynced: async (ids) => {
      marked.push(ids);
    },
  });

  assert.deepEqual(result, { synced: 1, remaining: 2 });
  assert.deepEqual(marked, [['id_ok']]);
  assert.deepEqual(readOfflineQueue(storage, KEY), [
    { prompt: 'rejeitado', ts: 2 },
    { prompt: 'sem-id', ts: 3 },
  ]);
});

test('flushOfflineQueue sem itens não chama backend nem markSynced', async () => {
  const storage = new MemoryStorage();
  let calls = 0;

  const result = await flushOfflineQueue({
    storage,
    storageKey: KEY,
    enqueue: async () => {
      calls += 1;
      return 'id';
    },
    markSynced: async () => {
      calls += 1;
    },
  });

  assert.deepEqual(result, { synced: 0, remaining: 0 });
  assert.equal(calls, 0);
});

test('flushOfflineQueue considera falha de markSynced como sincronização concluída', async () => {
  const storage = new MemoryStorage();
  writeOfflineQueue(storage, KEY, [{ prompt: 'a', ts: 1 }]);

  const result = await flushOfflineQueue({
    storage,
    storageKey: KEY,
    enqueue: async () => 'id_a',
    markSynced: async () => {
      throw new Error('falha de rede');
    },
  });

  assert.deepEqual(result, { synced: 1, remaining: 0 });
  assert.equal(storage.has(KEY), false);
});
