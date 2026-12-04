import test from 'node:test';
import assert from 'node:assert/strict';
import { listCommands, matchCommand, matchCommands, normalizeUtterance } from './commandRegistry.ts';

/**
 * Golden set de intenções PT-BR.
 *
 * Serve como avaliação de regressão do registry: qualquer ajuste de regex que
 * quebre uma frase real falha aqui antes de chegar ao usuário. Os casos cobrem
 * navegação, criativo, mídia, Live, memória, governança e frases negativas.
 */
const GOLDEN_CASES: Array<{
  text: string;
  id?: string;
  args?: Record<string, unknown>;
  disambiguation?: boolean;
  noMatch?: boolean;
}> = [
  // Navegação
  { text: 'Abre o Design Studio', id: 'nav.open', args: { module_id: 'design' } },
  { text: 'Vai para Agentes', id: 'nav.open', args: { module_id: 'agents' } },
  { text: 'Mostra o Backend Studio', id: 'nav.open', args: { module_id: 'backend_studio' } },
  { text: 'Fecha o módulo', id: 'nav.close' },
  { text: 'Voltar para o assistente', id: 'nav.back' },
  { text: 'Quais módulos existem?', id: 'nav.list' },

  // Criativo e design
  { text: 'Gera uma imagem de um gato', id: 'creative.image' },
  { text: 'Cria um vídeo de 10 segundos sobre o mar', id: 'creative.video' },
  { text: 'Cria uma planilha de despesas', id: 'creative.spreadsheet' },
  { text: 'Verifica o contraste entre #fff e #000', id: 'design.contrast', args: { foreground: '#fff', background: '#000' } },
  { text: 'Aplica a identidade visual', id: 'design.tokens' },

  // App Builder e agentes
  { text: 'Cria um app de finanças', id: 'app.create' },
  { text: 'Gera o APK do app', id: 'app.build' },
  { text: 'Lista os agentes', id: 'agents.list' },
  { text: 'Cria um agente de contratos', id: 'agents.create' },

  // Mídia e Live
  { text: 'Toca lofi', id: 'media.play', args: { query: 'lofi' } },
  { text: 'Pausa a música', id: 'media.pause' },
  { text: 'Abre o modo live', id: 'live.open' },
  { text: 'Muta o microfone', id: 'live.mute' },
  { text: 'Fica discreto', id: 'live.discreet' },

  // Memória e conhecimento
  { text: 'Lembra que prefiro respostas curtas', id: 'memory.remember' },
  { text: 'O que você lembra?', id: 'memory.read' },
  { text: 'Esquece isso', id: 'memory.forget' },
  { text: 'Busca nos meus documentos sobre LGPD', id: 'knowledge.search', args: { query: 'lgpd' } },
  { text: 'Esquece esse fato', id: 'knowledge.forget' },

  // Governança, métricas e universais
  { text: 'Para tudo', id: 'governance.kill', args: { active: true } },
  { text: 'Interrompe tudo', id: 'universal.stop_all' },
  { text: 'O que está pendente?', id: 'governance.approvals' },
  { text: 'Quanto custou essa sessão?', id: 'metrics.cost' },
  { text: 'Mostra a latência', id: 'metrics.latency' },
  { text: 'Desfaz', id: 'universal.undo' },
  { text: 'Cancela', id: 'universal.cancel' },
  { text: 'Repete isso', id: 'universal.repeat' },
  { text: 'Ajuda', id: 'universal.help' },

  // Desambiguação e frases que NÃO são comando
  { text: 'Abre o módulo secreto', id: 'nav.open', disambiguation: true },
  { text: 'Qual a capital da Austrália?', noMatch: true },
  { text: 'Me explica GraphQL', noMatch: true },
  { text: 'Bom dia, tudo bem?', noMatch: true },
];

test('golden set: frases reais resolvem para a intenção canônica', () => {
  for (const item of GOLDEN_CASES) {
    const top = matchCommand(item.text);
    if (item.noMatch) {
      assert.equal(top, null, `"${item.text}" não deveria casar com ${top?.command.id}`);
      continue;
    }
    assert.ok(top, `"${item.text}" deveria casar com ${item.id}`);
    assert.equal(top?.command.id, item.id, `"${item.text}" casou com ${top?.command.id}`);
    if (item.args) {
      for (const [key, value] of Object.entries(item.args)) {
        assert.deepEqual(top?.args[key], value, `${item.text} → args.${key}`);
      }
    }
    if (item.disambiguation) {
      assert.equal(top?.needsDisambiguation, true, `${item.text} deveria desambiguar`);
    } else {
      assert.ok((top?.confidence || 0) >= 0.75, `${item.text} tem confiança baixa`);
    }
  }
});

test('golden set: todo comando tem ao menos um exemplo reconhecido por ele mesmo', () => {
  const failures: string[] = [];
  for (const command of listCommands()) {
    const recognized = command.examples.some((example) => matchCommands(example)[0]?.command.id === command.id);
    if (!recognized) failures.push(command.id);
  }
  assert.deepEqual(failures, [], `comandos sem exemplo funcional: ${failures.join(', ')}`);
});

test('golden set: aliases de módulo continuam estáveis', () => {
  const cases: Array<[string, string]> = [
    ['design studio', 'design'],
    ['criativo', 'creative_studio'],
    ['estúdio criativo', 'creative_studio'],
    ['segundo cérebro', 'knowledge'],
    ['construtor de apps', 'app_builder'],
    ['modo studio', 'studios_hub'],
  ];
  for (const [alias, expected] of cases) {
    assert.equal(normalizeUtterance(alias), alias.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
    const match = matchCommand(`abre ${alias}`);
    assert.equal(match?.command.id, 'nav.open');
    assert.equal(match?.args.module_id, expected, `alias ${alias}`);
    assert.equal(match?.needsDisambiguation, false, `alias ${alias} não deve desambiguar`);
  }
});
