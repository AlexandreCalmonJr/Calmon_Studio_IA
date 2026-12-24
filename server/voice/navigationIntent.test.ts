import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVoiceNavigationAction } from './navigationIntent.ts';

test('resolveVoiceNavigationAction mapeia os módulos principais do Studio', () => {
  const cases: Array<[string, string | null]> = [
    ['abre o chat', 'chat'],
    ['vai para tarefas', 'tasks'],
    ['mostra os fluxos', 'workflows'],
    ['abrir agentes', 'agents'],
    ['ir para configurações', 'settings'],
    ['abrir a loja', 'store'],
    ['mostra projetos', 'workspace'],
    ['voltar para o início', 'overview'],
    ['abrir o estúdio de mídias', 'media_studio'],
    ['abrir o estúdio de vídeo', 'video_studio'],
    ['mostra as apresentações', 'presentation_studio'],
    ['abrir o estúdio de voz e áudio', 'voice_studio'],
    ['abre o estúdio de aplicativos', 'app_builder'],
    ['abrir o backend studio', 'backend_studio'],
    ['abrir o estúdio de pacotes', 'pack_studio'],
    ['abre o escritório', 'office'],
    ['abrir o conhecimento', 'knowledge'],
    ['mostrar as skills', 'skills'],
    ['abrir as aprovações', 'approvals'],
    ['abrir os arquivos', 'files'],
    ['abrir o git', 'git'],
    ['abrir a biblioteca de prompts', 'prompts'],
    ['abrir o modo comparar', 'compare'],
    ['abrir o workspace de artefatos', 'artifacts'],
    ['abrir a ajuda', 'learning'],
    ['qual o clima?', null],
    ['', null],
  ];
  for (const [command, expected] of cases) {
    assert.equal(resolveVoiceNavigationAction(command)?.tab ?? null, expected, command);
  }
});

test('resolveVoiceNavigationAction devolve o rótulo em português e dobra acentos', () => {
  assert.equal(resolveVoiceNavigationAction('abre o chat')?.label, 'o Chat');
  assert.equal(resolveVoiceNavigationAction('Abrir a configuração')?.tab, 'settings');
  assert.equal(resolveVoiceNavigationAction('Abrir o Estúdio de Mídias')?.label, 'o Estúdio de Mídias');
});
