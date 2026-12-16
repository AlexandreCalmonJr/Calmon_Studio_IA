import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sourcePath = fileURLToPath(new URL('./MessageBubble.tsx', import.meta.url));
const stylesPath = fileURLToPath(new URL('../../styles/chat.css', import.meta.url));
const moduleStylesPath = fileURLToPath(new URL('./MessageBubble.module.css', import.meta.url));
const source = readFileSync(sourcePath, 'utf8');
const styles = readFileSync(stylesPath, 'utf8');
const moduleStyles = readFileSync(moduleStylesPath, 'utf8');

test('MessageBubble usa classes para estrutura, metadados e balões de mensagem', () => {
  const renderedShell = source.slice(source.indexOf('  return ('), source.indexOf('{/* Aviso explícito'));

  for (const className of [
    'chat-message',
    'chat-message__avatar',
    'chat-message__content',
    'chat-message__meta',
    'chat-message__bubble',
    'chat-message__execution-mode',
  ]) {
    assert.ok(renderedShell.includes(className), `classe ausente: ${className}`);
  }

  assert.doesNotMatch(renderedShell, /style=\{\{/);
});

test('estilos estruturais de MessageBubble usam tokens e estados semânticos', () => {
  for (const selector of [
    '.chat-message {',
    '.chat-message__content {',
    '.chat-message__meta {',
    '.chat-message__bubble--user {',
  ]) {
    assert.ok(styles.includes(selector), `seletor ausente: ${selector}`);
  }

  for (const selector of ['.assistantBubble {', '.userBubble', '.telemetry {']) {
    assert.ok(moduleStyles.includes(selector), `seletor ausente no módulo: ${selector}`);
  }

  const messageStyles = styles.slice(styles.indexOf('.chat-message {'));
  assert.doesNotMatch(messageStyles, /#[\da-f]{3,8}\b|rgba?\(/i);
  assert.doesNotMatch(moduleStyles, /#[\da-f]{3,8}\b|rgba?\(/i);
});
