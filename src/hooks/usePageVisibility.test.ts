import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_HIDDEN_CLASS,
  isDocumentVisible,
  subscribeDocumentVisibility,
  syncDocumentVisibilityClass,
} from './usePageVisibility';

interface FakeDocument {
  visibilityState: 'visible' | 'hidden';
  documentElement: {
    classList: {
      toggle: (token: string, force?: boolean) => boolean;
      contains: (token: string) => boolean;
    };
  };
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  setVisibility: (next: 'visible' | 'hidden') => void;
  listenerCount: () => number;
}

function createFakeDocument(initial: 'visible' | 'hidden' = 'visible'): FakeDocument {
  const listeners = new Set<() => void>();
  const classes = new Set<string>();

  const fake: FakeDocument = {
    visibilityState: initial,
    documentElement: {
      classList: {
        toggle(token, force) {
          const shouldAdd = force ?? !classes.has(token);
          if (shouldAdd) classes.add(token);
          else classes.delete(token);
          return shouldAdd;
        },
        contains: (token) => classes.has(token),
      },
    },
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
    setVisibility(next) {
      fake.visibilityState = next;
      listeners.forEach((listener) => listener());
    },
    listenerCount: () => listeners.size,
  };

  return fake;
}

function asDocument(fake: FakeDocument): Document {
  return fake as unknown as Document;
}

test('isDocumentVisible só é falso quando o documento está oculto', () => {
  assert.equal(isDocumentVisible(asDocument(createFakeDocument('visible'))), true);
  assert.equal(isDocumentVisible(asDocument(createFakeDocument('hidden'))), false);
});

test('syncDocumentVisibilityClass alterna a classe global de forma idempotente', () => {
  const fake = createFakeDocument('visible');
  const doc = asDocument(fake);

  syncDocumentVisibilityClass(doc, false);
  assert.equal(fake.documentElement.classList.contains(PAGE_HIDDEN_CLASS), true);

  syncDocumentVisibilityClass(doc, false);
  assert.equal(fake.documentElement.classList.contains(PAGE_HIDDEN_CLASS), true);

  syncDocumentVisibilityClass(doc, true);
  assert.equal(fake.documentElement.classList.contains(PAGE_HIDDEN_CLASS), false);
});

test('subscribeDocumentVisibility notifica mudanças e remove o listener no cleanup', () => {
  const fake = createFakeDocument('visible');
  const seen: boolean[] = [];

  const unsubscribe = subscribeDocumentVisibility(asDocument(fake), (visible) => seen.push(visible));

  assert.equal(fake.listenerCount(), 1);

  fake.setVisibility('hidden');
  fake.setVisibility('visible');
  assert.deepEqual(seen, [false, true]);

  unsubscribe();
  assert.equal(fake.listenerCount(), 0);

  fake.setVisibility('hidden');
  assert.deepEqual(seen, [false, true]);
});
