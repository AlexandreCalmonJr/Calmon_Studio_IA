/**
 * Fila offline de comandos do Modo Live.
 *
 * Quando o comando não pode ir ao backend (sem rede ou WS indisponível), ele
 * fica no localStorage e é reenviado quando a conexão volta. Mantém o formato
 * do app antigo (`calmon_offline_queue_v1`) para não perder itens já gravados.
 */

export interface OfflineCommandItem {
  id: string;
  text: string;
  createdAt: string;
}

const STORAGE_KEY = 'calmon_offline_queue_v1';

function makeId(): string {
  try {
    return `off_${crypto.randomUUID()}`;
  } catch {
    return `off_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

export function readOfflineQueue(): OfflineCommandItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineCommandItem =>
        Boolean(item) && typeof (item as OfflineCommandItem).text === 'string'
    );
  } catch {
    return [];
  }
}

function persist(items: OfflineCommandItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // storage cheio/indisponível: a fila vale só para esta sessão em memória
  }
}

export function enqueueOfflineCommand(text: string): OfflineCommandItem[] {
  const clean = String(text || '').trim();
  if (!clean) return readOfflineQueue();
  const next: OfflineCommandItem[] = [
    ...readOfflineQueue(),
    { id: makeId(), text: clean, createdAt: new Date().toISOString() },
  ];
  persist(next);
  return next;
}

export function removeOfflineCommand(id: string): OfflineCommandItem[] {
  const next = readOfflineQueue().filter((item) => item.id !== id);
  persist(next);
  return next;
}
