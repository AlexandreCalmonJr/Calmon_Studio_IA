import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Contrato de caminhos da Central de Operações.
 *
 * Garante que o front continua chamando as rotas reais do backend
 * (`/api/v1/...`) e que os writes usam POST com JSON.
 */

interface CapturedCall {
  url: string;
  method: string;
  body?: string;
}

const calls: CapturedCall[] = [];

const fakeFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  calls.push({
    url: String(input),
    method: String(init.method || 'GET').toUpperCase(),
    body: typeof init.body === 'string' ? init.body : undefined,
  });
  return {
    ok: true,
    json: async () => ({}),
  } as Response;
};

(globalThis as unknown as { window: unknown }).window = { fetch: fakeFetch };
(globalThis as unknown as { document: unknown }).document = { cookie: '' };

const ops = await import('./opsCenter');

function called(url: string, method = 'GET'): CapturedCall | undefined {
  return calls.find((call) => call.url.endsWith(url) && call.method === method);
}

test('opsCenter cobre os contratos read-only do Control Plane', async () => {
  await ops.fetchControlPlaneHealth();
  await ops.fetchControlPlaneCapabilities();
  await ops.fetchControlPlaneCommands();
  await ops.fetchLiveSessions();
  await ops.fetchControlContext();
  await ops.fetchProactivity();
  await ops.fetchProactivityQueue();
  await ops.fetchMemorySummaries(5);
  await ops.fetchMetricsSummary();
  await ops.fetchMetricsCost();
  await ops.fetchUndoEntries();

  assert.ok(called('/api/v1/control-plane/health'));
  assert.ok(called('/api/v1/control-plane/capabilities'));
  assert.ok(called('/api/v1/control-plane/commands'));
  assert.ok(called('/api/v1/control-plane/live/sessions'));
  assert.ok(called('/api/v1/control-plane/context'));
  assert.ok(called('/api/v1/control-plane/proactivity'));
  assert.ok(called('/api/v1/control-plane/proactivity/queue'));
  assert.ok(called('/api/v1/control-plane/memory/summaries?limit=5'));
  assert.ok(called('/api/v1/control-plane/metrics/summary'));
  assert.ok(called('/api/v1/control-plane/metrics/cost'));
  assert.ok(called('/api/v1/control-plane/undo?limit=20'));
});

test('opsCenter usa POST com JSON nos writes do Control Plane', async () => {
  await ops.resolveControlPlaneCommand('status do sistema');
  await ops.executeControlPlaneCommand('status do sistema');
  await ops.snoozeProactivity(15);
  await ops.setLiveSessionMuted('live_1', true);

  const resolve = called('/api/v1/control-plane/commands/resolve', 'POST');
  assert.equal(resolve?.body, JSON.stringify({ text: 'status do sistema' }));

  const execute = called('/api/v1/control-plane/commands/execute', 'POST');
  assert.equal(execute?.body, JSON.stringify({ text: 'status do sistema', source: 'ui' }));

  assert.equal(called('/api/v1/control-plane/proactivity/snooze', 'POST')?.body, JSON.stringify({ minutes: 15 }));
  assert.equal(
    called('/api/v1/control-plane/live/session/live_1/mute', 'POST')?.body,
    JSON.stringify({ muted: true })
  );
});

test('opsCenter aponta para playbooks, automações, offline brain, domínios, voz e cérebro', async () => {
  await ops.fetchAssistantPlaybooks();
  await ops.fetchAutomations();
  await ops.fetchAutomationRuns();
  await ops.runAutomation('auto_1');
  await ops.fetchOfflineBrainQueue();
  await ops.syncOfflineBrain(['oq_1']);
  await ops.fetchSelicSnapshot();
  await ops.searchScience('grafeno');
  await ops.fetchHealthProduct('7891000100103');
  await ops.fetchLocalVoiceModels();
  await ops.splitTtsSentences('Olá. Tudo bem?');
  await ops.fetchBrainHealth();
  await ops.fetchBrainBackups();
  await ops.fetchBrainSchedulerStatus();

  assert.ok(called('/api/v1/assistant/playbooks'));
  assert.ok(called('/api/v1/assistant/automations'));
  assert.ok(called('/api/v1/assistant/automations/runs'));
  assert.equal(called('/api/v1/assistant/automations/auto_1/run', 'POST')?.body, JSON.stringify({}));
  assert.ok(called('/api/v1/offline-brain/queue'));
  assert.equal(called('/api/v1/offline-brain/sync', 'POST')?.body, JSON.stringify({ ids: ['oq_1'] }));
  assert.ok(called('/api/v1/domains/economy/selic'));
  assert.ok(called('/api/v1/domains/science/search?q=grafeno'));
  assert.ok(called('/api/v1/domains/health/product/7891000100103'));
  assert.ok(called('/api/v1/voice/local-models'));
  assert.equal(called('/api/v1/voice/tts/sentences', 'POST')?.body, JSON.stringify({ text: 'Olá. Tudo bem?' }));
  assert.ok(called('/api/v1/brain/health'));
  assert.ok(called('/api/v1/brain/backups'));
  assert.ok(called('/api/v1/brain/scheduler/status'));
});

test('opsCenter cobre governança, MCP, trace e operações do Cérebro', async () => {
  await ops.fetchCommandHelp();
  await ops.invokeControlPlaneCapability({ capability_id: 'studio.knowledge.search', input: { q: 'teste' } });
  await ops.fetchAutonomy();
  await ops.setAutonomyOverride('studio.knowledge.search', 'autonomous');
  await ops.fetchMcpInfo();
  await ops.callMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  await ops.fetchMetricsTrace(7);
  await ops.createBrainBackup();
  await ops.tickBrainScheduler();

  assert.ok(called('/api/v1/control-plane/commands/help'));
  assert.equal(
    called('/api/v1/control-plane/invoke', 'POST')?.body,
    JSON.stringify({ capability_id: 'studio.knowledge.search', input: { q: 'teste' }, source: 'ui' })
  );
  assert.ok(called('/api/v1/control-plane/autonomy'));
  assert.equal(
    called('/api/v1/control-plane/autonomy', 'POST')?.body,
    JSON.stringify({ capability_id: 'studio.knowledge.search', override: 'autonomous' })
  );
  assert.ok(called('/api/v1/control-plane/mcp'));
  assert.equal(
    called('/api/v1/control-plane/mcp', 'POST')?.body,
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  );
  assert.ok(called('/api/v1/control-plane/metrics/trace?limit=7'));
  assert.equal(called('/api/v1/brain/backup', 'POST')?.body, JSON.stringify({}));
  assert.equal(called('/api/v1/brain/scheduler/tick', 'POST')?.body, JSON.stringify({}));
});

test('opsCenter cria automações e opera a outbox de dispositivo', async () => {
  await ops.decideAutomation({
    id: 'auto_1',
    decision: 'approve',
    triggerType: 'cron',
    actionPt: 'resumir notas da semana',
  });
  await ops.fetchAutomationOutbox(5);
  await ops.ackAutomationOutboxItem('aout_1', 'acked');

  assert.equal(
    called('/api/v1/assistant/automations/decide', 'POST')?.body,
    JSON.stringify({
      id: 'auto_1',
      decision: 'approve',
      rule: { triggerType: 'cron', actionPt: 'resumir notas da semana' },
    })
  );
  assert.ok(called('/api/v1/assistant/automations/outbox?limit=5'));
  assert.equal(
    called('/api/v1/assistant/automations/outbox/aout_1/ack', 'POST')?.body,
    JSON.stringify({ status: 'acked' })
  );
});
