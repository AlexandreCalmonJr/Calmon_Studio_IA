import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthLoginScreen, normalizeDeploymentMode } from './AuthLoginScreen';

function renderScreen(
  props: Partial<React.ComponentProps<typeof AuthLoginScreen>> = {}
): string {
  return renderToStaticMarkup(
    React.createElement(AuthLoginScreen, {
      mode: 'local',
      localLoginAvailable: true,
      verifySession: async () => true,
      ...props,
    })
  );
}

/** Verifica se o botão que contém o texto está desabilitado no markup SSR. */
function buttonWithTextIsDisabled(html: string, text: string): boolean {
  const index = html.indexOf(text);
  if (index < 0) return false;
  const before = html.slice(0, index);
  const buttonStart = before.lastIndexOf('<button');
  if (buttonStart < 0) return false;
  const openingTag = before.slice(buttonStart, before.indexOf('>', buttonStart) + 1);
  return openingTag.includes('disabled');
}

test('normalizeDeploymentMode só reconhece server; resto cai em local', () => {
  assert.equal(normalizeDeploymentMode('server'), 'server');
  assert.equal(normalizeDeploymentMode(' SERVER '), 'server');
  assert.equal(normalizeDeploymentMode('local'), 'local');
  assert.equal(normalizeDeploymentMode(undefined), 'local');
  assert.equal(normalizeDeploymentMode('cluster-marciano'), 'local');
});

test('modo local: botão principal e "Entrar com conta" colapsável, sem gestão de contas', () => {
  const html = renderScreen({ mode: 'local', localLoginAvailable: true });

  assert.match(html, /data-auth-mode="local"/);
  assert.match(html, /Entrar no modo local/);
  assert.match(html, /Entrar com conta/);
  assert.match(html, /aria-expanded="false"/);
  // Conta é opção secundária fechada: formulário de senha não renderiza.
  assert.doesNotMatch(html, /id="auth-password"/);
  assert.doesNotMatch(html, /data-auth-account-section/);
  // Gestão/criação de contas fica fora do modo local.
  assert.doesNotMatch(html, /Criar conta pessoal/);
  assert.doesNotMatch(html, /Gestão de acessos/);
});

test('modo local sem loopback: aviso claro e botão principal desabilitado', () => {
  const html = renderScreen({ mode: 'local', localLoginAvailable: false });

  assert.match(html, /localhost/);
  assert.match(html, /Entrar com conta/);
  assert.equal(buttonWithTextIsDisabled(html, 'Entrar no modo local'), true);
});

test('modo servidor: login por conta como hoje, sem botão de modo local', () => {
  const html = renderScreen({ mode: 'server', localLoginAvailable: true });

  assert.match(html, /data-auth-mode="server"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, /Criar conta pessoal/);
  assert.match(html, /Continuar com Google/);
  assert.match(html, /id="auth-password"/);
  assert.match(html, /Entrar agora/);
  assert.doesNotMatch(html, /Entrar no modo local/);
  assert.doesNotMatch(html, /data-auth-account-section/);
});
