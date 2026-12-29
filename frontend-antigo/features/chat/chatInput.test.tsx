import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerCssModuleHook } from './cssModuleTestHook';

registerCssModuleHook();
const { ChatInput } = await import('./ChatInput');

test('ChatInput renderiza em SSR com classes do Design System e sem estilos inline', () => {
  const html = renderToStaticMarkup(
    React.createElement(ChatInput, {
      input: '',
      onInputChange: () => {},
      onSubmit: () => {},
      loading: false,
      onStopGeneration: () => {},
      isListening: false,
      onToggleVoiceInput: () => {},
      activeProjectId: null,
      activeProjectName: null,
      onDetachProject: () => {},
      onOpenProjectModal: () => {},
      onOpenPromptLibrary: () => {},
      onExportChat: () => {},
    })
  );

  assert.match(html, /data-variant="dock"/);
  assert.match(html, /capsuleInput/);
  assert.match(html, /capsuleToolbar/);
  assert.match(html, /chat-model__trigger/);
  assert.match(html, /ds-btn/);
  assert.match(html, /aria-label=/);
  assert.doesNotMatch(html, /style="/);
});

test('ChatInput exibe banner de projeto ativo sem cores literais', () => {
  const html = renderToStaticMarkup(
    React.createElement(ChatInput, {
      input: '',
      onInputChange: () => {},
      onSubmit: () => {},
      loading: false,
      onStopGeneration: () => {},
      isListening: false,
      onToggleVoiceInput: () => {},
      activeProjectId: 'proj-1',
      activeProjectName: 'Meu Projeto',
      onDetachProject: () => {},
      onOpenProjectModal: () => {},
      onOpenPromptLibrary: () => {},
      onExportChat: () => {},
    })
  );

  assert.match(html, /Projeto ativo/);
  assert.match(html, /Meu Projeto/);
  assert.match(html, /Desanexar/);
  assert.match(html, /projectBanner/);
  assert.doesNotMatch(html, /style="/);
});

test('ChatInput aplica o contrato visual das sugestões por classes e tokens', () => {
  const source = readFileSync(fileURLToPath(new URL('./ChatInput.tsx', import.meta.url)), 'utf8');
  assert.match(source, /styles\.suggestionAvatar/);
  assert.match(source, /agentColorStyle\(agent\.color\)/);
  assert.match(source, /--agent-color/);
});
