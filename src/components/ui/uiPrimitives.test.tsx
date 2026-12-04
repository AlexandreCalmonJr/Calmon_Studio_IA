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

