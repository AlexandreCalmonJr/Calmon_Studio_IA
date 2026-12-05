import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStoredAssistantSessionId,
  generateAssistantSessionId,
  getOrCreateAssistantSessionId,
  isValidAssistantSessionId,
  readStoredAssistantSessionId,
  storeAssistantSessionId,
} from '../sessions/assistantSessions.ts';

const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key: string) => memory.get(key) ?? null,
  key: (index: number) => Array.from(memory.keys())[index] ?? null,
  removeItem: (key: string) => {
    memory.delete(key);
  },
  setItem: (key: string, value: string) => {
    memory.set(key, String(value));
  },
} as Storage;

test('isValidAssistantSessionId aceita ids do backend e rejeita lixo', () => {
  assert.equal(isValidAssistantSessionId('asst_123-abc'), true);
  assert.equal(isValidAssistantSessionId('  asst_x  '), true);
  assert.equal(isValidAssistantSessionId('asst/../x'), false);
  assert.equal(isValidAssistantSessionId('<img>'), false);
  assert.equal(isValidAssistantSessionId(''), false);
  assert.equal(isValidAssistantSessionId(null), false);
});

test('generateAssistantSessionId produz ids válidos e únicos', () => {
  const ids = new Set(Array.from({ length: 50 }, () => generateAssistantSessionId()));
  assert.equal(ids.size, 50);
  for (const id of ids) {
    assert.match(id, /^asst_[A-Za-z0-9_-]+$/);
    assert.equal(isValidAssistantSessionId(id), true);
  }
});

test('getOrCreateAssistantSessionId persiste e reutiliza o mesmo id', () => {
  memory.clear();
  const first = getOrCreateAssistantSessionId();
  const second = getOrCreateAssistantSessionId();
  assert.equal(first, second);
  assert.equal(readStoredAssistantSessionId(), first);
});

test('store/clear ignoram ids inválidos e limpam o storage', () => {
  memory.clear();
  storeAssistantSessionId('asst_valid');
  assert.equal(readStoredAssistantSessionId(), 'asst_valid');

  storeAssistantSessionId('../invasao');
  assert.equal(readStoredAssistantSessionId(), 'asst_valid');

  clearStoredAssistantSessionId();
  assert.equal(readStoredAssistantSessionId(), null);

  // Id legado (`assistant_hud_main`) é válido, mas um valor corrompido não.
  memory.set('calmon_assistant_session_id:anonymous', '<script>');
  assert.equal(readStoredAssistantSessionId(), null);
  memory.clear();
});
