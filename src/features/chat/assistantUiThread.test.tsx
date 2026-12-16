import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerCssModuleHook } from './cssModuleTestHook';

registerCssModuleHook();
const { AssistantUiThread } = await import('./assistantUi/AssistantUiThread');

test('AssistantUiThread renderiza no SSR com a11y básica e sem estilos inline', () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantUiThread, {
      sessionId: 'sess_ssr',
      assistantName: 'Calmon',
      onClose: () => {},
    })
  );

  assert.match(html, /Nova thread/);
  assert.match(html, /beta · assistant-ui/);
  assert.match(html, /aria-label="Thread AI-native do Calmon Studio"/);
  assert.match(html, /aria-label="Histórico de conversas"/);
  assert.match(html, /aria-label="Nova conversa"/);
  assert.match(html, /aria-label="Mensagens da thread"/);
  assert.match(html, /aria-label="Mensagem para o assistente"/);
  assert.match(html, /placeholder="Escreva sua mensagem…"/);
  assert.match(html, /Anexar/);
  assert.match(html, /Enviar/);
  assert.match(html, /Parar/);
  assert.match(html, /aria-label="Fechar nova thread beta"/);
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /style="/);
});
