import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDeliverableKind,
  detectInvokedAgents,
  planMultiAgentExecution,
  parseWorkflowPromptToGraph,
  resolveSessionAgent,
  selectSecondaryAgents,
  validateCronSchedule,
  type OrchestratorAgentRef,
} from './multiOrchestrator';

const SAMPLE_CATALOG: OrchestratorAgentRef[] = [
  { role: 'calmon_master', name: 'calmon Maestro', proper_name: 'calmon', handle: '@calmon' },
  { role: 'sentinel_security', name: 'Sentinela & Segurança', proper_name: 'Kira', handle: '@kira' },
  { role: 'presentation_creator', name: 'Slides & Apresentações', proper_name: 'Dante', handle: '@dante' },
  { role: 'research_analyst', name: 'Pesquisador Web', proper_name: 'Atlas', handle: '@atlas' },
  { role: 'english_tutor', name: 'Professora de Inglês', proper_name: 'Clara', handle: '@clara' },
  { role: 'ux_ui_designer', name: 'Designer UX/UI', proper_name: 'Vega', handle: '@vega' },
  { role: 'software_architect', name: 'Arquiteto de Software', proper_name: 'Orion', handle: '@orion' },
];

test('detectInvokedAgents resolves multiple specialists invoked naturally by proper name', () => {
  const found = detectInvokedAgents(
    'João, chama a Kira para checar esse PDF e o Dante para montar slides executivos',
    SAMPLE_CATALOG
  );
  const roles = found.map((a) => a.role);
  assert.deepEqual(roles, ['sentinel_security', 'presentation_creator']);
});

test('planMultiAgentExecution classifies sequential multi-agent flow and pptx deliverable', () => {
  const plan = planMultiAgentExecution(
    'Chama o Atlas para pesquisar o mercado e o Dante para montar uma apresentação PowerPoint',
    SAMPLE_CATALOG,
    'João'
  );
  assert.equal(plan.mode, 'sequential');
  assert.equal(plan.deliverable, 'pptx');
  assert.equal(plan.enable_web_search, true);
  assert.equal(plan.invoked_agents.length, 2);
});

test('planMultiAgentExecution activates roundtable mode with at least 3 specialists', () => {
  const plan = planMultiAgentExecution(
    '/debate Mesa redonda sobre arquitetura local vs nuvem',
    SAMPLE_CATALOG,
    'calmon'
  );
  assert.equal(plan.mode, 'roundtable');
  assert.ok(plan.invoked_agents.length >= 3);
});

const CLARA = SAMPLE_CATALOG.find((a) => a.role === 'english_tutor')!;
const rolesOf = (plan: ReturnType<typeof planMultiAgentExecution>) =>
  plan.invoked_agents.map((a) => a.role);

test('resolveSessionAgent reconhece agent_english_tutor e ignora sessão genérica', () => {
  assert.equal(resolveSessionAgent('agent_english_tutor', SAMPLE_CATALOG)?.role, 'english_tutor');
  assert.equal(resolveSessionAgent('agent-english_tutor', SAMPLE_CATALOG)?.role, 'english_tutor');
  assert.equal(resolveSessionAgent('sess_123', SAMPLE_CATALOG), null);
  assert.equal(resolveSessionAgent('agent_desconhecido', SAMPLE_CATALOG), null);
});

test('sessão dedicada à Clara com pergunta simples → 1 agente e nenhuma inferência secundária', () => {
  const sessionAgent = resolveSessionAgent('agent_english_tutor', SAMPLE_CATALOG);
  const plan = planMultiAgentExecution('Como se diz bom dia em inglês?', SAMPLE_CATALOG, 'calmon', {
    activeAgent: sessionAgent,
  });
  assert.equal(plan.mode, 'single');
  assert.deepEqual(rolesOf(plan), ['english_tutor']);
  assert.equal(selectSecondaryAgents(plan, 'english_tutor').length, 0);
});

test('sessão dedicada à Clara sem match no prompt não anexa o Maestro', () => {
  const plan = planMultiAgentExecution('Qual a capital da França?', SAMPLE_CATALOG, 'calmon', {
    activeAgent: CLARA,
  });
  assert.equal(plan.mode, 'single');
  assert.deepEqual(rolesOf(plan), ['english_tutor']);
  assert.equal(selectSecondaryAgents(plan, 'english_tutor').length, 0);
});

test('sessão genérica sem especialista mantém o Maestro como primário', () => {
  const plan = planMultiAgentExecution('Qual a capital da França?', SAMPLE_CATALOG, 'calmon');
  assert.equal(plan.mode, 'single');
  assert.deepEqual(rolesOf(plan), ['calmon_master']);
});

test('sessão dedicada à Clara mantém Clara primária quando 2+ especialistas são citados', () => {
  const plan = planMultiAgentExecution(
    'Kira revisa esse PDF e Dante monta os slides',
    SAMPLE_CATALOG,
    'calmon',
    { activeAgent: CLARA }
  );
  assert.equal(plan.mode, 'sequential');
  assert.equal(plan.invoked_agents[0].role, 'english_tutor');
  assert.ok(plan.invoked_agents.some((a) => a.role === 'sentinel_security'));
  assert.ok(plan.invoked_agents.some((a) => a.role === 'presentation_creator'));
});

test('/debate em sessão da Clara continua roundtable, com Clara abrindo a mesa', () => {
  const plan = planMultiAgentExecution(
    '/debate Mesa redonda sobre arquitetura local vs nuvem',
    SAMPLE_CATALOG,
    'calmon',
    { activeAgent: CLARA }
  );
  assert.equal(plan.mode, 'roundtable');
  assert.equal(plan.invoked_agents[0].role, 'english_tutor');
  assert.equal(plan.invoked_agents.length, 3);
});

test('intenção do Maestro (ex.: mídia) mantém o Maestro no plano como secundário', () => {
  const plan = planMultiAgentExecution('toca uma música', SAMPLE_CATALOG, 'calmon', {
    activeAgent: CLARA,
    maestroOwnedIntent: true,
  });
  assert.equal(plan.invoked_agents[0].role, 'english_tutor');
  assert.ok(plan.invoked_agents.some((a) => a.role === 'calmon_master'));
});

test('HUD/genérico: pedido multi-agente sem sessão dedicada permanece inalterado', () => {
  const plan = planMultiAgentExecution(
    'Chama o Atlas para pesquisar o mercado e o Dante para montar uma apresentação PowerPoint',
    SAMPLE_CATALOG,
    'João'
  );
  assert.equal(plan.mode, 'sequential');
  assert.deepEqual(rolesOf(plan), ['presentation_creator', 'research_analyst']);
});

test('detectDeliverableKind distinguishes pptx, pdf, and png requests cleanly', () => {
  assert.equal(detectDeliverableKind('Gere uma apresentação em slides'), 'pptx');
  assert.equal(detectDeliverableKind('Monte um relatório em PDF'), 'pdf');
  assert.equal(detectDeliverableKind('Crie uma imagem PNG de banner'), 'png');
  assert.equal(detectDeliverableKind('Explique o teorema de Pitágoras'), null);
});

test('parseWorkflowPromptToGraph extracts daily cron schedule and specialist nodes', () => {
  const draft = parseWorkflowPromptToGraph(
    'Todo dia às 8h quero que a Clara prepare uma aula curta de inglês e salve no cérebro'
  );
  assert.equal(draft.schedule_enabled, true);
  assert.equal(draft.schedule_cron, '0 8 * * *');
  assert.equal(validateCronSchedule(draft.schedule_cron), true);
  assert.equal(validateCronSchedule('invalid cron'), false);
  assert.ok(draft.nodes.some((n) => n.agentRole === 'english_tutor'));
  assert.equal(draft.connections.length, draft.nodes.length - 1);
});
