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

/**
 * Golden set de roteamento (F4.1).
 *
 * Cada linha fixa o domínio esperado para uma frase real de usuário. O objetivo
 * é impedir regressões silenciosas: uma pergunta geral não pode cair em um
 * especialista operacional, e um pedido explícito não pode perder o domínio.
 */
test('golden set: frases reais roteiam para o domínio e a ação corretos', () => {
  const cases: Array<{
    prompt: string;
    domain: string;
    actionKind: string;
    explicitIncludes?: string[];
    explicitExcludes?: string[];
    requiresApproval?: boolean;
  }> = [
    { prompt: 'O que é o padrão WAL do SQLite?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Qual é a capital do Brasil?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Explique índices B-tree em bancos de dados', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Como otimizar uma consulta SQL lenta?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Bom dia, tudo bem?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Monte um dashboard de vendas no Excel', domain: 'dados_excel', actionKind: 'excel_dashboard' },
    { prompt: 'Crie uma planilha de despesas pessoais', domain: 'dados_excel', actionKind: 'excel_dashboard' },
    { prompt: 'Me ensine matemática básica', domain: 'professor', actionKind: 'professor' },
    { prompt: 'Como está o dólar hoje?', domain: 'economia', actionKind: 'economia' },
    {
      prompt: 'Pesquise artigos científicos sobre IA',
      domain: 'ciencia',
      actionKind: 'ciencia',
      explicitExcludes: ['design'],
    },
    {
      prompt: 'Quais os benefícios de dormir bem?',
      domain: 'saude',
      actionKind: 'saude',
    },
    { prompt: 'Toca uma música no Spotify', domain: 'midia', actionKind: 'alexa_midia' },
    { prompt: 'Coloque um lembrete para amanhã às 9h', domain: 'produtividade', actionKind: 'alexa_lista' },
    { prompt: 'Qual a previsão do tempo para amanhã?', domain: 'pesquisa', actionKind: 'clima' },
    { prompt: 'Acenda a luz da sala', domain: 'iot_casa', actionKind: 'iot_casa' },
    {
      prompt: 'Cria uma automação: todo dia às 7h toca minha playlist',
      domain: 'alexa_rotinas',
      actionKind: 'automacao_rascunho',
      requiresApproval: true,
    },
    {
      prompt: 'Atualizar driver de vídeo e Windows Update',
      domain: 'ti_sistema',
      actionKind: 'ti_sistema',
      requiresApproval: true,
    },
    {
      prompt: 'Gere uma imagem de um gato',
      domain: 'midia',
      actionKind: 'gerar_midia',
      explicitIncludes: ['midia'],
    },
    { prompt: 'Abrir o navegador', domain: 'alexa_rotinas', actionKind: 'alexa_app' },
    { prompt: 'Quanto é 15% de 200?', domain: 'alexa_rotinas', actionKind: 'alexa_calculo' },
    { prompt: 'Inicie um timer de 25 minutos', domain: 'produtividade', actionKind: 'alexa_timer' },
    {
      prompt: 'Chama o agente de arquitetura e segurança',
      domain: 'maestro',
      actionKind: 'chat',
      explicitIncludes: ['arquitetura', 'seguranca'],
      explicitExcludes: ['design'],
    },
    { prompt: 'Como funciona o protocolo HTTP/2?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Qual a diferença entre TCP e UDP?', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Escreva um poema sobre o mar', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Resuma este texto em três linhas', domain: 'maestro', actionKind: 'chat' },
    { prompt: 'Qual a melhor dieta para ganhar massa?', domain: 'saude', actionKind: 'saude' },
    { prompt: 'Quais os sintomas de desidratação?', domain: 'saude', actionKind: 'saude' },
    {
      prompt: 'Gere um vídeo de ondas',
      domain: 'midia',
      actionKind: 'gerar_midia',
      explicitIncludes: ['midia'],
    },
    { prompt: 'Calcule a raiz quadrada de 144', domain: 'alexa_rotinas', actionKind: 'alexa_calculo' },
    { prompt: 'Converta 10 km para milhas', domain: 'alexa_rotinas', actionKind: 'alexa_calculo' },
    { prompt: 'Adicione leite na lista de compras', domain: 'produtividade', actionKind: 'alexa_lista' },
    { prompt: 'Pausa a música', domain: 'midia', actionKind: 'alexa_midia' },
    { prompt: 'Aumentar o volume', domain: 'alexa_rotinas', actionKind: 'alexa_volume' },
    { prompt: 'Acender a lâmpada da cozinha', domain: 'iot_casa', actionKind: 'iot_casa' },
    { prompt: 'Pesquise notícias de tecnologia hoje', domain: 'pesquisa', actionKind: 'noticias_voz' },
    {
      prompt: 'Criar uma pasta chamada Projetos',
      domain: 'arquitetura',
      actionKind: 'criar_workspace',
      explicitIncludes: ['arquitetura'],
    },
    {
      prompt: 'Chama o designer para revisar a interface',
      domain: 'maestro',
      actionKind: 'chat',
      explicitIncludes: ['design'],
    },
    { prompt: 'Quero um resumo do artigo sobre IA', domain: 'ciencia', actionKind: 'ciencia' },
    { prompt: 'Me lembre de ligar para a mãe', domain: 'produtividade', actionKind: 'alexa_lista' },
    { prompt: 'Abrir o Spotify', domain: 'midia', actionKind: 'alexa_midia' },
    { prompt: 'Tocar uma música relaxante', domain: 'midia', actionKind: 'alexa_midia' },
    { prompt: 'Qual a cotação do Bitcoin?', domain: 'economia', actionKind: 'economia' },
    {
      prompt: 'Crie um slide sobre sustentabilidade',
      domain: 'maestro',
      actionKind: 'chat',
      explicitIncludes: ['documentos'],
    },
    {
      prompt: 'Revise meu código Python',
      domain: 'coding',
      actionKind: 'chat',
      explicitIncludes: ['coding'],
    },
    {
      prompt: 'Quero ajuda com segurança de senhas',
      domain: 'maestro',
      actionKind: 'chat',
      explicitIncludes: ['seguranca'],
    },
    { prompt: 'Qual o preço do dólar?', domain: 'economia', actionKind: 'economia' },
  ];

  for (const item of cases) {
    const decision = routeMaestroCommand(item.prompt);
    assert.equal(decision.domain, item.domain, `domínio de "${item.prompt}"`);
    assert.equal(decision.actionKind, item.actionKind, `ação de "${item.prompt}"`);
    for (const role of item.explicitIncludes ?? []) {
      assert.ok(decision.explicitAgents.includes(role), `"${item.prompt}" deve convocar ${role}`);
    }
    for (const role of item.explicitExcludes ?? []) {
      assert.ok(!decision.explicitAgents.includes(role), `"${item.prompt}" não deve convocar ${role}`);
    }
    if (typeof item.requiresApproval === 'boolean') {
      assert.equal(decision.requiresApproval, item.requiresApproval, `aprovação de "${item.prompt}"`);
    }
  }
});
