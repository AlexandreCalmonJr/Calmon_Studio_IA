import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const { AssistantIdentityProvider } = await import('./AssistantIdentityContext');

/**
 * Harness mínimo de hooks para exercitar o `useMemo` do provider fora do DOM:
 * reexecuta o componente mantendo os slots entre "renders", como o React faria.
 */
function createHookHarness() {
  interface HookSlot {
    value?: unknown;
    deps?: unknown[];
  }

  const slots: HookSlot[] = [];
  let index = 0;

  const sameDeps = (a?: unknown[], b?: unknown[]) =>
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((value, i) => Object.is(value, b[i]));

  const dispatcher = {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const slotIndex = index++;
      const slot = (slots[slotIndex] ??= {
        value: typeof initial === 'function' ? (initial as () => T)() : initial,
      });
      const set = (next: T | ((prev: T) => T)) => {
        slot.value = typeof next === 'function' ? (next as (prev: T) => T)(slot.value as T) : next;
      };
      return [slot.value as T, set];
    },
    useEffect() {
      index += 1;
    },
    useCallback<T>(fn: T): T {
      const slotIndex = index++;
      const slot = (slots[slotIndex] ??= { value: fn });
      return slot.value as T;
    },
    useMemo<T>(factory: () => T, deps: unknown[]): T {
      const slotIndex = index++;
      const previous = slots[slotIndex];
      if (previous && sameDeps(previous.deps, deps)) return previous.value as T;
      const value = factory();
      slots[slotIndex] = { value, deps };
      return value;
    },
  };

  return {
    dispatcher,
    slots,
    reset: () => {
      index = 0;
    },
  };
}

const internals = (
  React as unknown as Record<string, { H: unknown }>
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

function renderValue(harness: ReturnType<typeof createHookHarness>): unknown {
  harness.reset();
  const element = AssistantIdentityProvider({ children: null }) as unknown as React.ReactElement<{
    value: unknown;
  }>;
  return element.props.value;
}

test('AssistantIdentityContext reutiliza o value entre renders sem mudança de dependências', () => {
  const harness = createHookHarness();
  const previousDispatcher = internals.H;
  internals.H = harness.dispatcher;
  try {
    const first = renderValue(harness);
    const second = renderValue(harness);
    assert.equal(first, second);

    // Muda uma dependência (syncedWithCloud, 5º useState) → nova referência.
    harness.slots[4].value = true;
    const third = renderValue(harness);
    assert.notEqual(third, second);
    assert.equal((third as { syncedWithCloud: boolean }).syncedWithCloud, true);
  } finally {
    internals.H = previousDispatcher;
  }
});
