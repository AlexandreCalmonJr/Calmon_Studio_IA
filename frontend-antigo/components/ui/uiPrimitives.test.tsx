import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Button,
  IconButton,
  Input,
  Textarea,
  Select,
  Card,
  CardHeader,
  CardBody,
  Badge,
  StatusIndicator,
  Tabs,
  Skeleton,
  Drawer,
  Checkbox,
  Radio,
  Switch,
  Avatar,
  Divider,
  Tooltip,
  Dropdown,
  Breadcrumb,
  Alert,
  EmptyState,
  Section,
  Segmented,
  Stat,
  StatGrid,
  SearchField,
  TableWrap,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
} from './index';

test('Design System UI primitives render with expected semantics and ARIA attributes', () => {
  const btnHtml = renderToStaticMarkup(
    React.createElement(Button, { variant: 'primary', loading: true }, 'Salvar')
  );
  assert.match(btnHtml, /ds-btn--primary/);
  assert.match(btnHtml, /aria-busy="true"/);
  assert.match(btnHtml, /disabled=""/);

  const iconBtnHtml = renderToStaticMarkup(
    React.createElement(IconButton, {
      'aria-label': 'Fechar painel',
      icon: React.createElement('span', null, 'X'),
    })
  );
  assert.match(iconBtnHtml, /aria-label="Fechar painel"/);
  assert.match(iconBtnHtml, /ds-btn--icon/);

  const inputHtml = renderToStaticMarkup(
    React.createElement(Input, {
      label: 'Nome do agente',
      error: 'Campo obrigatório',
      defaultValue: '',
    })
  );
  assert.match(inputHtml, /<label[^>]*>Nome do agente<\/label>/);
  assert.match(inputHtml, /aria-invalid="true"/);
  assert.match(inputHtml, /role="alert"/);

  const selectHtml = renderToStaticMarkup(
    React.createElement(Select, {
      label: 'Tema',
      options: [
        { value: 'light', label: 'Claro' },
        { value: 'dark', label: 'Escuro' },
      ],
      defaultValue: 'light',
    })
  );
  assert.match(selectHtml, /<option[^>]*value="light"/);

  const textareaHtml = renderToStaticMarkup(
    React.createElement(Textarea, { label: 'Descrição', hint: 'Máx 500 caracteres' })
  );
  assert.match(textareaHtml, /Máx 500 caracteres/);

  const cardHtml = renderToStaticMarkup(
    React.createElement(
      Card,
      { interactive: true },
      React.createElement(CardHeader, { title: 'Resumo', subtitle: 'Estado atual' }),
      React.createElement(CardBody, null, 'Conteúdo')
    )
  );
  assert.match(cardHtml, /ds-card--interactive/);
  assert.match(cardHtml, /Resumo/);

  const statusHtml = renderToStaticMarkup(
    React.createElement(StatusIndicator, { tone: 'success', label: 'Operacional' })
  );
  assert.match(statusHtml, /ds-badge--success/);
  assert.match(statusHtml, /Operacional/);

  const badgeHtml = renderToStaticMarkup(
    React.createElement(Badge, { tone: 'accent' }, 'RPG')
  );
  assert.match(badgeHtml, /ds-badge--accent/);

  const tabsHtml = renderToStaticMarkup(
    React.createElement(Tabs, {
      'aria-label': 'Seções',
      value: 'a',
      onChange: () => {},
      items: [
        { id: 'a', label: 'Geral' },
        { id: 'b', label: 'Avançado' },
      ],
    })
  );
  assert.match(tabsHtml, /role="tablist"/);
  assert.match(tabsHtml, /aria-selected="true"/);

  const skelHtml = renderToStaticMarkup(React.createElement(Skeleton, { width: 120, height: 16 }));
  assert.match(skelHtml, /ds-skeleton/);

  const drawerHtml = renderToStaticMarkup(
    React.createElement(Drawer, {
      isOpen: true,
      onClose: () => {},
      title: 'Detalhes',
      children: 'Conteúdo do drawer',
    })
  );
  assert.match(drawerHtml, /role="dialog"/);
  assert.match(drawerHtml, /aria-modal="true"/);

  const controlsHtml = renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(Checkbox, { label: 'Ativo', defaultChecked: true }),
      React.createElement(Radio, { label: 'Opção 1', name: 'opt', defaultChecked: true }),
      React.createElement(Switch, { checked: true, onChange: () => {}, label: 'Modo RPG' }),
      React.createElement(Avatar, { name: 'Calmon' }),
      React.createElement(Divider, { label: 'ou' }),
      React.createElement(Tooltip, {
        content: 'Ajuda',
        children: React.createElement('span', null, '?'),
      }),
      React.createElement(Dropdown, {
        trigger: 'Ações',
        items: [{ id: '1', label: 'Editar', onSelect: () => {} }],
      }),
      React.createElement(Breadcrumb, {
        items: [{ label: 'Início', onClick: () => {} }, { label: 'Assistente' }],
      })
    )
  );
  assert.match(controlsHtml, /role="switch"/);
  assert.match(controlsHtml, /aria-checked="true"/);
  assert.match(controlsHtml, /aria-label="Breadcrumb"/);
});

test('Design System extended primitives follow semantic and accessible contracts', () => {
  const alertHtml = renderToStaticMarkup(
    React.createElement(Alert, { tone: 'danger', title: 'Falha' }, 'Tente novamente')
  );
  assert.match(alertHtml, /role="alert"/);
  assert.match(alertHtml, /ds-alert--danger/);
  assert.match(alertHtml, /Falha/);

  const statusHtml = renderToStaticMarkup(
    React.createElement(Alert, { tone: 'success' }, 'Salvo')
  );
  assert.match(statusHtml, /role="status"/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(EmptyState, {
      title: 'Nada aqui',
      description: 'Crie o primeiro item.',
      compact: true,
    })
  );
  assert.match(emptyHtml, /ds-empty--compact/);
  assert.match(emptyHtml, /Nada aqui/);

  const sectionHtml = renderToStaticMarkup(
    React.createElement(
      Section,
      { title: 'Filtros', subtitle: 'Refine a lista', actions: React.createElement('span', null, 'Ação') },
      'Conteúdo'
    )
  );
  assert.match(sectionHtml, /ds-section__title/);
  assert.match(sectionHtml, /ds-section__actions/);

  const segmentedHtml = renderToStaticMarkup(
    React.createElement(Segmented, {
      'aria-label': 'Modos',
      value: 'a',
      onChange: () => {},
      size: 'sm',
      options: [
        { id: 'a', label: 'Lista' },
        { id: 'b', label: 'Quadro' },
      ],
    })
  );
  assert.match(segmentedHtml, /role="tablist"/);
  assert.match(segmentedHtml, /ds-segmented--sm/);
  assert.match(segmentedHtml, /aria-selected="true"/);

  const statHtml = renderToStaticMarkup(
    React.createElement(
      StatGrid,
      null,
      React.createElement(Stat, { label: 'Total', value: 12, hint: 'este mês' })
    )
  );
  assert.match(statHtml, /ds-stat-grid/);
  assert.match(statHtml, /ds-stat__value/);

  const searchHtml = renderToStaticMarkup(
    React.createElement(SearchField, {
      value: 'abc',
      onChange: () => {},
      onClear: () => {},
      'aria-label': 'Buscar',
    })
  );
  assert.match(searchHtml, /ds-search/);
  assert.match(searchHtml, /aria-label="Limpar busca"/);

  const tableHtml = renderToStaticMarkup(
    React.createElement(
      TableWrap,
      { label: 'Tarefas' },
      React.createElement(
        Table,
        null,
        React.createElement(
          TableHead,
          null,
          React.createElement(
            TableRow,
            null,
            React.createElement(TableHeaderCell, null, 'Nome')
          )
        ),
        React.createElement(
          TableBody,
          null,
          React.createElement(
            TableRow,
            { interactive: true, selected: true },
            React.createElement(TableCell, { truncate: true }, 'Item')
          )
        )
      )
    )
  );
  assert.match(tableHtml, /role="region"/);
  assert.match(tableHtml, /aria-label="Tarefas"/);
  assert.match(tableHtml, /ds-table__row--interactive/);
  assert.match(tableHtml, /ds-table__row--active/);
  assert.match(tableHtml, /ds-table__truncate/);
});

