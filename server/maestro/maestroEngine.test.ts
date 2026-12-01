import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENRICHED_AGENT_PLAYBOOKS,
  HEALTH_INFO_DISCLAIMER_PT,
  adaptMaestroPlanOnFailure,
  buildExcelGenUiDashboard,
  buildProfessorLesson,
  evaluateQuickMathOrConversion,
  extractScheduledHourMinute,
  parseAutomationRule,
  reflectBeforeDelivery,
  routeMaestroCommand,
  selectCascadeTier,
  shouldAgentTriggerWebFallback,
  shouldCronRuleFireNow,
} from './maestroEngine.ts';

test('routeMaestroCommand delega para especialistas (Excel, Professor, Economia, Ciência, Saúde, Alexa, TI)', () => {
  const excel = routeMaestroCommand('Calmon, monta um dashboard desse Excel de vendas');
  assert.equal(excel.domain, 'dados_excel');
  assert.equal(excel.actionKind, 'excel_dashboard');

  const prof = routeMaestroCommand('Me ensine matemática com gráficos e quiz');
  assert.equal(prof.domain, 'professor');
  assert.equal(prof.actionKind, 'professor');

  const eco = routeMaestroCommand('Como está o dólar e a Selic hoje?');
  assert.equal(eco.domain, 'economia');

  const sci = routeMaestroCommand('Pesquise artigos científicos no arXiv sobre IA');
  assert.equal(sci.domain, 'ciencia');

  const health = routeMaestroCommand('Analisa os ingredientes e calorias desse alimento');
  assert.equal(health.domain, 'saude');
  assert.equal(health.healthDisclaimer, HEALTH_INFO_DISCLAIMER_PT);

  const autoDraft = routeMaestroCommand('Cria uma automação: todo dia às 7h toca minha playlist');
  assert.equal(autoDraft.actionKind, 'automacao_rascunho');
  assert.equal(autoDraft.requiresApproval, true);
  assert.ok(autoDraft.dryRunPreviewPt?.includes('autorização'));

  const driver = routeMaestroCommand('Atualizar driver de vídeo e Windows Update');
  assert.equal(driver.domain, 'ti_sistema');
  assert.equal(driver.requiresApproval, true);
});

test('buildExcelGenUiDashboard calcula KPIs e série numérica exata sem LLM', () => {
  const dash = buildExcelGenUiDashboard(
    'Vendas Q1',
    [
      { mes: 'Jan', valor: 100 },
      { mes: 'Fev', valor: 250 },
      { mes: 'Mar', valor: 150 },
    ],
    'mes',
    'valor'
  );
  assert.equal(dash.rowCount, 3);
  assert.equal(dash.kpis[0].value, '500.00');
  assert.equal(dash.kpis[2].value, '250.00');
  assert.equal(dash.chartSeries.length, 3);
});

test('shouldAgentTriggerWebFallback aciona busca web e catálogo possui 18+ playbooks enriquecidos', () => {
  assert.equal(
    shouldAgentTriggerWebFallback({ hasLocalEvidence: false, requiresFreshData: false }),
    true
  );
  assert.ok(ENRICHED_AGENT_PLAYBOOKS.length >= 18);
  assert.ok(ENRICHED_AGENT_PLAYBOOKS.every((p) => p.tools.length > 0 && p.validationCriteriaPt.length > 0));
});

test('routeMaestroCommand suporta desambiguação inline, convocação explícita e buildProfessorLesson', () => {
  const ambig = routeMaestroCommand('Gera um relatório para mim');
  assert.ok(ambig.disambiguation);
  assert.ok(ambig.disambiguation.options.length >= 2);

  const explicit = routeMaestroCommand('Chama o agente de arquitetura e segurança');
  assert.ok(explicit.explicitAgents.includes('arquitetura'));
  assert.ok(explicit.explicitAgents.includes('seguranca'));

  const lesson = buildProfessorLesson('Me ensine matemática sobre função linear');
  assert.equal(lesson.subjectPt, 'Matemática');
  assert.ok(lesson.scaffoldingSteps.length === 3);
  assert.ok(lesson.chartSeries.length > 0);
  assert.ok(lesson.youtubeSearchUrl.includes('youtube.com'));
  assert.ok(lesson.quiz.options.length === 3);
  assert.ok(lesson.quiz.reinforcementHintPt.length > 0);
});

test('cascata, planejamento adaptativo, reflexão e cálculos rápidos da Fase 4', () => {
  assert.equal(selectCascadeTier('Quanto é 25 + 17?'), 'local_fast');
  assert.equal(selectCascadeTier('Como está a Selic hoje?'), 'hybrid_specialist');

  const adapted = adaptMaestroPlanOnFailure('BCB', 'network timeout');
  assert.equal(adapted.fallbackStrategy, 'semantic_cache');

  const reflected = reflectBeforeDelivery('saude', 'Beba mais água ao longo do dia.');
  assert.equal(reflected.valid, true);
  assert.ok(reflected.refinedText.includes('profissional de saúde'));

  assert.equal(evaluateQuickMathOrConversion('Quanto é 25 + 17?'), 'Resultado: 42.');
  assert.ok(evaluateQuickMathOrConversion('Converter 10 km para milhas')?.includes('6.21 milhas'));

  const rule = parseAutomationRule('Todo dia às 7h tocar música no Spotify');
  assert.equal(rule.triggerType, 'cron');
  assert.ok(rule.dryRunPreviewPt.includes('CRON'));

  const ws = routeMaestroCommand('Calmon, cria um projeto chamado Loja Virtual');
  assert.equal(ws.actionKind, 'criar_workspace');
  assert.ok(ws.explicitAgents.includes('arquitetura'));
});

test('extractScheduledHourMinute e shouldCronRuleFireNow avaliam HH:MM sem repetição no mesmo dia', () => {
  assert.deepEqual(extractScheduledHourMinute('Todo dia às 7h tocar música'), { hour: 7, minute: 0 });
  assert.deepEqual(extractScheduledHourMinute('Lembrete diário 08:35 abrir painel'), { hour: 8, minute: 35 });

  const targetNow = new Date(2026, 11, 1, 8, 35, 10);
  const wrongTime = new Date(2026, 11, 1, 9, 10, 0);
  const ranEarlierSameDay = new Date(2026, 11, 1, 8, 35, 1).toISOString();
  const ranYesterday = new Date(2026, 10, 30, 8, 35, 5).toISOString();

  assert.equal(shouldCronRuleFireNow('Lembrete diário 08:35', null, targetNow), true);
  assert.equal(shouldCronRuleFireNow('Lembrete diário 08:35', null, wrongTime), false);
  assert.equal(shouldCronRuleFireNow('Lembrete diário 08:35', ranEarlierSameDay, targetNow), false);
  assert.equal(shouldCronRuleFireNow('Lembrete diário 08:35', ranYesterday, targetNow), true);
});
