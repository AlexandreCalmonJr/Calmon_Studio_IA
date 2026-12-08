import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskManagerView } from './TaskManagerView';

test('TaskManagerView renderiza o shell do Design System em SSR', () => {
  const html = renderToStaticMarkup(React.createElement(TaskManagerView));

  assert.match(html, /tasks-view/);
  assert.match(html, /calmon-page-header/);
  assert.match(html, /Delegue o trabalho/);
  assert.match(html, /tasks-delegation/);
  assert.match(html, /ds-segmented/);
  assert.match(html, /ds-btn/);
});
