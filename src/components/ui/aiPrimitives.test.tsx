import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { registerHooks } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';

// O kit usa CSS Modules; no SSR de teste no Node, cada classe vira o próprio nome.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return {
        format: 'module',
        source:
          "const styles = new Proxy({}, { get: (_target, key) => String(key) }); export default styles;",
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { Chip, Composer, Presence, StreamingIndicator } = await import('./ai');

test('primitivas AI-native mantêm semântica, estado e ausência de estilos inline', () => {
  const chipHtml = renderToStaticMarkup(
    React.createElement(Chip, { tone: 'accent', mono: true }, 'modelo-x')
  );
  assert.match(chipHtml, /data-tone="accent"/);
  assert.match(chipHtml, /data-mono="true"/);
  assert.match(chipHtml, /modelo-x/);

  const presenceHtml = renderToStaticMarkup(
    React.createElement(Presence, { state: 'listening', size: 'lg', label: 'Calmon' })
  );
  assert.match(presenceHtml, /role="img"/);
  assert.match(presenceHtml, /aria-label="Calmon · ouvindo"/);
  assert.match(presenceHtml, /data-state="listening"/);

  const decorativeHtml = renderToStaticMarkup(
    React.createElement(Presence, { state: 'thinking' })
  );
  assert.match(decorativeHtml, /aria-hidden="true"/);
  assert.doesNotMatch(decorativeHtml, /role="img"/);

  const streamHtml = renderToStaticMarkup(
    React.createElement(StreamingIndicator, { label: 'Pensando…' })
  );
  assert.match(streamHtml, /role="status"/);
  assert.match(streamHtml, /aria-live="polite"/);
  assert.match(streamHtml, /Pensando…/);

  const composerHtml = renderToStaticMarkup(
    React.createElement(
      Composer,
      { variant: 'hero', header: React.createElement(Chip, null, 'meta') },
      React.createElement('textarea', { 'aria-label': 'Mensagem' })
    )
  );
  assert.match(composerHtml, /data-variant="hero"/);
  assert.match(composerHtml, /<textarea/);
  assert.match(composerHtml, /meta/);
  assert.doesNotMatch(composerHtml, /style="/);
});
