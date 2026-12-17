import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownText } from '../../components/ui/ai/MarkdownText';
import { Approval } from '../../components/ui/ai/Approval';
import { Reasoning } from '../../components/ui/ai/Reasoning';
import { Sources } from '../../components/ui/ai/Sources';
import { ThreadList } from '../../components/ui/ai/ThreadList';
import { ToolCard } from '../../components/ui/ai/ToolCard';
import { safeHref } from '../../components/ui/ai/markdownInline';

test('MarkdownText renderiza cabeçalho, lista, bloco de código e inline', () => {
  const html = renderToStaticMarkup(
    React.createElement(MarkdownText, {
      content:
        '## Título\n\n- um\n- dois\n\n```ts\nconst x = 1;\n```\n\n**forte** e `código`',
    })
  );

  assert.match(html, /<h4/);
  assert.match(html, /<ul/);
  assert.match(html, /<pre/);
  assert.match(html, /aria-label="Bloco de código ts"/);
  assert.match(html, /Copiar código/);
  assert.match(html, /<strong/);
  assert.match(html, /<code/);
});

test('MarkdownText marca cerca aberta como streaming', () => {
  const html = renderToStaticMarkup(
    React.createElement(MarkdownText, { content: '```python\nprint(1)' })
  );
  assert.match(html, /gerando…/);
  assert.match(html, /aria-label="Bloco de código python"/);
});

test('MarkdownText bloqueia links com esquema perigoso', () => {
  const html = renderToStaticMarkup(
    React.createElement(MarkdownText, {
      content: '[ok](https://calmon.dev) e [ruim](javascript:alert(1))',
    })
  );
  assert.match(html, /href="https:\/\/calmon.dev"/);
  assert.match(html, /Link bloqueado por segurança/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test('safeHref aceita http/https/mailto e rejeita o resto', () => {
  assert.equal(safeHref('https://calmon.dev/docs'), 'https://calmon.dev/docs');
  assert.equal(safeHref('mailto:time@calmon.dev'), 'mailto:time@calmon.dev');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,oi'), null);
  assert.equal(safeHref(''), null);
});

test('Reasoning abre durante o streaming e anuncia o estado', () => {
  const running = renderToStaticMarkup(
    React.createElement(Reasoning, { text: 'analisando o pedido', isRunning: true })
  );
  assert.match(running, /Raciocínio/);
  assert.match(running, /em andamento…/);
  assert.match(running, /<details[^>]*open/);

  const done = renderToStaticMarkup(React.createElement(Reasoning, { text: 'pronto' }));
  assert.match(done, /6 caracteres/);
  assert.doesNotMatch(done, /em andamento…/);
});

test('ToolCard renderiza nome, status, argumentos e resultado', () => {
  const html = renderToStaticMarkup(
    React.createElement(ToolCard, {
      toolName: 'search_docs',
      argsText: '{"query":"calmon"}',
      result: { hits: 2 },
      status: 'complete',
    })
  );
  assert.match(html, /search_docs/);
  assert.match(html, /concluída/);
  assert.match(html, /Argumentos/);
  assert.match(html, /&quot;query&quot;|&quot;hits&quot;/);
  assert.match(html, /Resultado/);
});

test('Approval mostra decisões só quando pendente e anuncia o resultado', () => {
  const pending = renderToStaticMarkup(
    React.createElement(Approval, {
      approvalId: 'apr_1',
      title: 'Excluir projeto',
      risk: 'destructive',
      onApprove: () => {},
      onReject: () => {},
    })
  );
  assert.match(pending, /Aprovação necessária/);
  assert.match(pending, /risco: destrutiva/);
  assert.match(pending, /apr_1/);
  assert.match(pending, /aguardando decisão/);
  assert.match(pending, />Aprovar</);
  assert.match(pending, />Recusar</);

  const approved = renderToStaticMarkup(
    React.createElement(Approval, { approvalId: 'apr_1', status: 'approved', message: 'Ação aprovada.' })
  );
  assert.match(approved, /aprovada/);
  assert.doesNotMatch(approved, />Aprovar</);
  assert.match(approved, /aria-live="polite"/);

  const failed = renderToStaticMarkup(
    React.createElement(Approval, { approvalId: 'apr_1', status: 'error', message: 'Sem permissão.' })
  );
  assert.match(failed, /falha ao decidir/);
  assert.match(failed, /Sem permissão\./);
});

test('Sources agrupa itens e não linka URL insegura', () => {
  const html = renderToStaticMarkup(
    React.createElement(Sources, {
      items: [
        { id: 'a', title: 'Doc seguro', url: 'https://calmon.dev/doc' },
        { id: 'b', title: 'Doc perigoso', url: 'javascript:alert(1)' },
      ],
    })
  );
  assert.match(html, /aria-label="Fontes consultadas"/);
  assert.match(html, /href="https:\/\/calmon.dev\/doc"/);
  assert.match(html, /Doc perigoso/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test('ThreadList expõe navegação, item ativo, erro e estado de carga', () => {
  const html = renderToStaticMarkup(
    React.createElement(ThreadList, {
      threads: [
        { id: 't1', title: 'Conversa antiga', updatedAt: '2026-12-01T10:00:00Z', messageCount: 4 },
      ],
      activeThreadId: 't1',
      loading: false,
      error: 'Falha de rede',
      onSelectThread: () => {},
      onNewThread: () => {},
      onRefresh: () => {},
    })
  );
  assert.match(html, /aria-label="Histórico de conversas"/);
  assert.match(html, /aria-current="page"/);
  assert.match(html, /4 mensagens/);
  assert.match(html, /2026-12-01/);
  assert.match(html, /role="alert"/);
  assert.match(html, /Tentar novamente/);

  const loading = renderToStaticMarkup(
    React.createElement(ThreadList, {
      threads: [],
      activeThreadId: null,
      loading: true,
      onSelectThread: () => {},
      onNewThread: () => {},
    })
  );
  assert.match(loading, /Carregando conversas…/);
  assert.match(loading, /aria-busy="true"/);
});
