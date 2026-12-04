/**
 * Ledger de undo em memória (bounded).
 *
 * Cada escrita reversível registra a operação inversa. O histórico serve para
 * `desfazer` por voz, para a UI de trilha de passos e para auditoria.
 */
import crypto from 'node:crypto';
import { nowIso } from '../state/serverState.ts';
import type { UndoRegistration } from './types.ts';

const MAX_ENTRIES = 100;

export interface UndoLedgerEntryView {
  id: string;
  capabilityId: string;
  actor: string;
  label: string;
  createdAt: string;
  undoneAt?: string;
}

interface InternalUndoEntry extends UndoLedgerEntryView {
  run: () => Promise<void> | void;
}

let ledger: InternalUndoEntry[] = [];

export function registerUndo(input: {
  capabilityId: string;
  actor: string;
  registration: UndoRegistration;
}): UndoLedgerEntryView {
  const entry: InternalUndoEntry = {
    id: `undo_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    capabilityId: input.capabilityId,
    actor: input.actor,
    label: input.registration.label,
    createdAt: nowIso(),
    run: input.registration.run,
  };
  ledger.unshift(entry);
  if (ledger.length > MAX_ENTRIES) ledger.length = MAX_ENTRIES;
  return toView(entry);
}

function toView(entry: InternalUndoEntry): UndoLedgerEntryView {
  return {
    id: entry.id,
    capabilityId: entry.capabilityId,
    actor: entry.actor,
    label: entry.label,
    createdAt: entry.createdAt,
    undoneAt: entry.undoneAt,
  };
}

export function listUndo(limit = 20): UndoLedgerEntryView[] {
  return ledger.slice(0, Math.max(0, limit)).map(toView);
}

export function getUndo(id: string): UndoLedgerEntryView | null {
  const found = ledger.find((entry) => entry.id === id);
  return found ? toView(found) : null;
}

export async function performUndo(id: string): Promise<{ ok: boolean; entry?: UndoLedgerEntryView; error?: string }> {
  const entry = ledger.find((item) => item.id === id);
  if (!entry) return { ok: false, error: 'undo_not_found' };
  if (entry.undoneAt) return { ok: false, error: 'already_undone', entry: toView(entry) };
  try {
    await entry.run();
    entry.undoneAt = nowIso();
    return { ok: true, entry: toView(entry) };
  } catch (error) {
    return {
      ok: false,
      entry: toView(entry),
      error: error instanceof Error ? error.message : 'undo_failed',
    };
  }
}

export async function undoLatest(): Promise<{ ok: boolean; entry?: UndoLedgerEntryView; error?: string }> {
  const latest = ledger.find((entry) => !entry.undoneAt);
  if (!latest) return { ok: false, error: 'undo_empty' };
  return performUndo(latest.id);
}

export function clearUndoLedger(): void {
  ledger = [];
}
