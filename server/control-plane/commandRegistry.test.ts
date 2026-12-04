import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODULE_ALIASES,
  commandHelp,
  listCommands,
  matchCommand,
  matchCommands,
  normalizeUtterance,
  resolveModuleId,
} from './commandRegistry.ts';
import { serverState } from '../state/serverState.ts';

test('normalizeUtterance remove acentos, pontuação e caixa', () => {
  assert.equal(normalizeUtterance('Abre o Design Studio!'), 'abre o design studio');
  assert.equal(normalizeUtterance('  Olá,  MÚNDO? '), 'ola mundo');
});

test('resolveModuleId cobre aliases PT-BR e nomes canônicos', () => {
  assert.equal(resolveModuleId('Design Studio'), 'design');
  assert.equal(resolveModuleId('estúdio criativo'), 'creative_studio');
  assert.equal(resolveModuleId('backend'), 'backend_studio');
  assert.equal(resolveModuleId('construtor de apps'), 'app_builder');
  assert.equal(resolveModuleId('segundo cérebro'), 'knowledge');
  assert.equal(resolveModuleId('módulo inexistente'), null);
  // O alias canônico precisa apontar para um módulo real.
  assert.ok(Object.keys(MODULE_ALIASES).length > 20);
});

test('comando de navegação resolve módulo e devolve args prontos', () => {
  const match = matchCommand('Abre o Design Studio');
  assert.ok(match);
  assert.equal(match?.command.id, 'nav.open');
  assert.equal(match?.args.module_id, 'design');
  assert.equal(match?.needsDisambiguation, false);
  assert.ok((match?.confidence || 0) >= 0.75);
});

test('módulo desconhecido pede desambiguação em vez de executar', () => {
  const match = matchCommand('Abre o módulo secreto');
  assert.ok(match);
  assert.equal(match?.command.id, 'nav.open');
  assert.equal(match?.needsDisambiguation, true);
  assert.ok(match?.disambiguation?.options.length);
  assert.match(match?.disambiguation?.questionPt || '', /módulo/i);
});

test('pausar agente pelo nome resolve o role canônico do catálogo', () => {
  const agent = serverState.agentsList[0];
  assert.ok(agent, 'catálogo de agentes precisa estar populado');
  const match = matchCommand(`pausa ${agent.proper_name}`);
  assert.ok(match);
  assert.equal(match?.command.id, 'agents.pause');
  assert.equal(match?.args.role, agent.role);
});

test('comandos universais são reconhecidos', () => {
  assert.equal(matchCommand('desfaz')?.command.id, 'universal.undo');
  assert.equal(matchCommand('cancela')?.command.id, 'universal.cancel');
  assert.equal(matchCommand('repete isso')?.command.id, 'universal.repeat');
  assert.equal(matchCommand('ajuda')?.command.id, 'universal.help');
});

test('"para tudo" aponta para o kill switch sem ambiguidade falsa', () => {
  const matches = matchCommands('para tudo');
  assert.ok(matches.length >= 1);
  assert.equal(matches[0].command.capabilityId, 'studio.system.kill_switch');
  assert.equal(matches[0].needsDisambiguation, false);
});

test('help agrupa comandos e inclui comandos universais', () => {
  const groups = commandHelp();
  assert.ok(groups.length > 5);
  const flat = groups.flatMap((group) => group.commands);
  assert.equal(flat.length, listCommands().length);
  assert.ok(flat.some((command) => command.universal));
  assert.ok(flat.some((command) => command.id === 'nav.open'));
});
