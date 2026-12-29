import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerCssModuleHook } from '../../../features/chat/cssModuleTestHook';

registerCssModuleHook();
const { AssistantHudView } = await import('../../../features/assistant/hud/AssistantHudView');

function renderHud(): string {
  return renderToStaticMarkup(
    React.createElement(AssistantHudView, {
      systemResources: null,
      pendingApprovalsCount: 0,
      onSwitchToStudio: () => {},
    })
  );
}

test('AssistantHudView renderiza em SSR no Modo Foco com o dock essencial', () => {
  const html = renderHud();

  assert.match(html, /aria-label="Modo Assistente/);
  assert.match(html, />Mais</);
  assert.match(html, /Converse com/);
  assert.match(html, />Enviar</);
  assert.match(html, />Conversas</);
});

test('AssistantHudView mantém telemetria e cartões fora do Modo Foco por padrão', () => {
  const html = renderHud();

  assert.doesNotMatch(html, /Telemetria rápida/);
  assert.doesNotMatch(html, /Cadernos &amp; Aulas/);
});
