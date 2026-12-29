import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const here = dirname(fileURLToPath(import.meta.url));

test('AssistantIdentityContext não importa o UserProfileModal estaticamente (chunk fora do boot)', () => {
  const source = readFileSync(resolve(here, 'AssistantIdentityContext.tsx'), 'utf8');
  const staticImportFromModal = /^\s*import[\s\S]*?from\s+['"][^'"]*UserProfileModal['"];?/m.test(source);

  assert.equal(staticImportFromModal, false);
  // O storage do perfil vem do módulo dedicado, que é leve e não puxa o modal.
  assert.match(source, /from '\.\.\/services\/security\/userProfile'/);
});

test('UserProfileModal carrega sob demanda e abre quando pedido', async () => {
  // Import dinâmico = mesmo caminho que o lazy() de App.tsx usa.
  const { UserProfileModal } = await import('../shared/common/UserProfileModal');
  assert.equal(typeof UserProfileModal, 'function');

  const closed = renderToStaticMarkup(
    React.createElement(UserProfileModal, { isOpen: false, onClose: () => {} })
  );
  assert.equal(closed, '');

  const open = renderToStaticMarkup(
    React.createElement(UserProfileModal, { isOpen: true, onClose: () => {} })
  );
  assert.match(open, /role="dialog"/);
  assert.match(open, /Meu Perfil/);
});
