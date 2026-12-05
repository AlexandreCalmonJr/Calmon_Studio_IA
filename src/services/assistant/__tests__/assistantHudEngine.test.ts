import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_STATE_LABELS_PT,
  DEFAULT_BRIEFING_STEPS,
  advanceBriefingStep,
  detectModeSwitchIntent,
  dockCenterCardToGrid,
  formatPomodoroClock,
  getAssistantStateLabelPt,
  resolveLedRingColors,
  stageCardToCenter,
  type AssistantCoreState,
} from '../hud/assistantHudEngine.ts';

test('ASSISTANT_STATE_LABELS_PT traduz todos os 9 estados para português sem rótulos em inglês', () => {
  const states: AssistantCoreState[] = [
    'IDLE',
    'LISTENING',
    'THINKING',
    'PLANNING',
    'EXECUTING',
    'SPEAKING',
    'WAITING_APPROVAL',
    'ERROR',
    'OFFLINE',
  ];

  assert.equal(Object.keys(ASSISTANT_STATE_LABELS_PT).length, 9);
  for (const state of states) {
    const label = getAssistantStateLabelPt(state);
    assert.ok(label.length > 0);
    assert.notEqual(label, state);
  }
  assert.equal(getAssistantStateLabelPt('IDLE'), 'Em repouso');
  assert.equal(getAssistantStateLabelPt('LISTENING'), 'Ouvindo');
  assert.equal(getAssistantStateLabelPt('SPEAKING'), 'Falando');
  assert.equal(getAssistantStateLabelPt('WAITING_APPROVAL'), 'Aguardando autorização');
});

test('resolveLedRingColors aplica semântica (ciano ao ouvir, verde ao falar, roxo ao pensar)', () => {
  const listening = resolveLedRingColors('LISTENING', 'semantic');
  const speaking = resolveLedRingColors('SPEAKING', 'semantic');
  const thinking = resolveLedRingColors('THINKING', 'semantic');
  const cyanHud = resolveLedRingColors('SPEAKING', 'cyan_hud');

  assert.equal(listening.primary, '#00f2fe');
  assert.equal(speaking.primary, '#00ff87');
  assert.equal(thinking.primary, '#9b51e0');
  assert.equal(cyanHud.primary, '#00e5ff');
});

test('stageCardToCenter e dockCenterCardToGrid executam coreografia Centro -> Grade Inferior', () => {
  let stage = stageCardToCenter(
    { spotlightCard: null, dockedCards: [] },
    { id: 'c1', kind: 'clima', title: 'Clima', summary: '26°C' }
  );
  assert.equal(stage.spotlightCard?.id, 'c1');
  assert.equal(stage.dockedCards.length, 0);

  stage = stageCardToCenter(stage, {
    id: 'c2',
    kind: 'agenda',
    title: 'Agenda',
    summary: 'Livre hoje',
  });
  assert.equal(stage.spotlightCard?.id, 'c2');
  assert.deepEqual(
    stage.dockedCards.map((c) => c.id),
    ['c1']
  );

  stage = dockCenterCardToGrid(stage);
  assert.equal(stage.spotlightCard, null);
  assert.deepEqual(
    stage.dockedCards.map((c) => c.id),
    ['c1', 'c2']
  );
});

test('advanceBriefingStep ilumina etapas anteriores como concluídas e atual como ativa', () => {
  const updated = advanceBriefingStep(DEFAULT_BRIEFING_STEPS, 'noticias');
  assert.equal(updated[0].status, 'done');
  assert.equal(updated[1].status, 'done');
  assert.equal(updated[2].status, 'active');
  assert.equal(updated[3].status, 'pending');
  assert.equal(updated[4].status, 'pending');
});

test('detectModeSwitchIntent reconhece comandos de voz para alternar entre Modo Assistente e Studio', () => {
  assert.equal(detectModeSwitchIntent('Abrir modo Studio', 'Calmon'), 'studio');
  assert.equal(detectModeSwitchIntent('Voltar para o Calmon', 'Calmon'), 'assistant');
  assert.equal(detectModeSwitchIntent('Abrir modo assistente', 'Kira'), 'assistant');
  assert.equal(detectModeSwitchIntent('Quais as notícias de hoje?', 'Calmon'), null);
});

test('formatPomodoroClock formata segundos em MM:SS e resolveLedRingColors aceita cor da pasta ativa', () => {
  assert.equal(formatPomodoroClock(25 * 60), '25:00');
  assert.equal(formatPomodoroClock(65), '01:05');
  assert.equal(formatPomodoroClock(-10), '00:00');

  const withFolder = resolveLedRingColors('IDLE', 'semantic', '#22c55e');
  assert.equal(withFolder.primary, '#22c55e');
});
