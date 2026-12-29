import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatModelMenu } from './components/ChatModelMenu';
import { registerCssModuleHook } from './cssModuleTestHook';

registerCssModuleHook();
const { OpenBotChatHeader } = await import('./OpenBotChatHeader');

const options = [
  { id: 'auto-x', label: 'Modelo X', provider: 'Gemini Online', badge: 'Rápido', isCloud: true },
  { id: 'local-y', label: 'Modelo Y', provider: 'Local Ollama', badge: 'Local', isCloud: false },
];

test('ChatModelMenu aberto expõe listbox, opções e estado selecionado', () => {
  const html = renderToStaticMarkup(
    React.createElement(ChatModelMenu, {
      options,
      selectedId: 'local-y',
      open: true,
      onToggle: () => {},
      onSelect: () => {},
    })
  );

  assert.match(html, /chat-model__trigger/);
  assert.match(html, /aria-haspopup="listbox"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /Modelo Y/);
  assert.match(html, /Automático \(Agente\)/);
  assert.doesNotMatch(html, /style="/);
});

test('ChatModelMenu fechado não renderiza o popover', () => {
  const html = renderToStaticMarkup(
    React.createElement(ChatModelMenu, {
      options,
      selectedId: null,
      open: false,
      onToggle: () => {},
      onSelect: () => {},
    })
  );

  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /role="listbox"/);
});

test('OpenBotChatHeader usa o kit de layout sem estilos inline', () => {
  const html = renderToStaticMarkup(
    React.createElement(OpenBotChatHeader, {
      tabs: [
        { id: 't1', title: 'Conversa 1' },
        { id: 't2', title: 'Conversa 2' },
      ],
      activeTabId: 't1',
      onSelectTab: () => {},
      onCloseTab: () => {},
      onNewTab: () => {},
      onToggleRail: () => {},
      isRailOpen: false,
      selectedModel: 'auto',
      onSelectModel: () => {},
      onOpenPromptLibrary: () => {},
      onToggleWorkspace: () => {},
      workspaceStepCount: 2,
    })
  );

  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Abas de conversa"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /Conversa 1/);
  assert.match(html, /data-testid="chat-toggle-workspace-btn"/);
  assert.match(html, /ds-btn/);
  assert.match(html, /chat-model__trigger/);
  assert.match(html, /Workspace/);
  assert.doesNotMatch(html, /style="/);
});
