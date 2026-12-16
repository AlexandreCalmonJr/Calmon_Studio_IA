import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

/**
 * Os testes SSR rodam no Node, que não importa CSS. Este hook resolve
 * `.module.css` como um objeto de classes legível, para o componente poder
 * ser renderizado sem um bundler.
 */
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return {
        format: 'module',
        source: 'export default new Proxy({}, { get: (_, key) => String(key) });',
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

test('TaskManagerView renderiza o shell do Design System em SSR', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { TaskManagerView } = await import('./TaskManagerView');

  const html = renderToStaticMarkup(React.createElement(TaskManagerView));

  assert.match(html, /data-view="tasks"/);
  assert.match(html, /<h1[^>]*>Tarefas<\/h1>/);
  assert.match(html, /Delegue o trabalho/);
  assert.match(html, /class="delegation"/);
  assert.match(html, /ds-segmented/);
  assert.match(html, /ds-btn/);
});
