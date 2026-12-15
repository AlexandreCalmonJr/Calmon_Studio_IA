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

const { DataTable, EmptyState, Grid, Page, PageHeader, Section, Toolbar } = await import('./layout');

test('kit de layout renderiza semântica, landmarks e atributos esperados', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      Page,
      { width: 'catalog' },
      React.createElement(PageHeader, {
        title: 'Título da página',
        subtitle: 'Subtítulo',
        meta: ['meta um', 'meta dois'],
        actions: React.createElement(
          Toolbar,
          { label: 'Ações da página' },
          React.createElement('button', { type: 'button' }, 'Ação')
        ),
      }),
      React.createElement(
        Section,
        { title: 'Seção de conteúdo', panel: true },
        React.createElement(
          Grid,
          { minItemWidth: 'card', gap: 'lg' },
          React.createElement(EmptyState, { title: 'Nada por aqui' }),
          React.createElement(DataTable<{ nome: string }>, {
            label: 'Tabela de exemplo',
            columns: [{ key: 'nome', header: 'Nome', render: (row) => row.nome }],
            rows: [],
          })
        )
      )
    )
  );

  assert.match(html, /data-width="catalog"/);
  assert.match(html, /<h1[^>]*>Título da página<\/h1>/);
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Ações da página"/);
  assert.match(html, /aria-labelledby="[^"]+"/);
  assert.match(html, /data-min="card"/);
  assert.match(html, /data-gap="lg"/);
  assert.match(html, /<caption[^>]*>Tabela de exemplo<\/caption>/);
  assert.match(html, /Nada por aqui/);
  assert.doesNotMatch(html, /style="/);
});
