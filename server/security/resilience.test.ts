import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CircuitBreaker,
  ProviderRequestError,
  computeFullJitterBackoff,
  isRetryableStatus,
  parseRetryAfterMs,
  withRetry,
} from './resilience.ts';
import { redactDeep, redactSecrets } from './redaction.ts';
import { compactHistory, estimateHistoryTokens, estimateTokens } from '../agents/contextBudget.ts';
import { IterationBudget } from '../agents/iterationBudget.ts';
import { buildAgentRuntimeContext } from '../agents/agentRuntime.ts';
import { reasoningEffortForComplexity } from '../providers/hybridAiEngine.ts';

test('Circuit breaker: CLOSED abre em falhas, HALF_OPEN sonda e volta a CLOSED', () => {
  let now = 1_000;
  const breaker = new CircuitBreaker('nvidia', { failureThreshold: 2, openMs: 5_000, now: () => now });

  assert.equal(breaker.canRequest(), true);
  breaker.onFailure();
  assert.equal(breaker.state, 'CLOSED');
  breaker.onFailure();
  assert.equal(breaker.state, 'OPEN');
  assert.equal(breaker.canRequest(), false);
  assert.equal(breaker.retryInMs(), 5_000);

  now += 4_999;
  assert.equal(breaker.canRequest(), false);

  now += 1;
  assert.equal(breaker.canRequest(), true);
  assert.equal(breaker.state, 'HALF_OPEN');
  // A segunda sondagem concorrente é bloqueada
  assert.equal(breaker.canRequest(), false);

  breaker.onSuccess();
  assert.equal(breaker.state, 'CLOSED');
  assert.equal(breaker.canRequest(), true);
});

test('Circuit breaker: falha em HALF_OPEN reabre imediatamente', () => {
  let now = 0;
  const breaker = new CircuitBreaker('gemini', { failureThreshold: 1, openMs: 1_000, now: () => now });
  breaker.onFailure();
  assert.equal(breaker.state, 'OPEN');
  now += 1_000;
  assert.equal(breaker.canRequest(), true);
  breaker.onFailure();
  assert.equal(breaker.state, 'OPEN');
  assert.equal(breaker.retryInMs(), 1_000);
});

test('Full jitter respeita teto exponencial e usa aleatoriedade injetada', () => {
  assert.equal(computeFullJitterBackoff(0, 100, 10_000, () => 1), 100);
  assert.equal(computeFullJitterBackoff(1, 100, 10_000, () => 1), 200);
  assert.equal(computeFullJitterBackoff(2, 100, 250, () => 1), 250);
  assert.equal(computeFullJitterBackoff(5, 100, 10_000, () => 0), 0);
});

test('parseRetryAfterMs aceita segundos e data HTTP, rejeitando lixo', () => {
  assert.equal(parseRetryAfterMs('3'), 3_000);
  assert.equal(parseRetryAfterMs('0'), 0);
  assert.equal(parseRetryAfterMs(null), null);
  assert.equal(parseRetryAfterMs('not-a-date'), null);
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:02 GMT', now), 2_000);
});

test('isRetryableStatus marca apenas transitórios (429/5xx)', () => {
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(403), false);
  assert.equal(isRetryableStatus(undefined), false);
});

test('withRetry repete erros transitórios e respeita Retry-After sem esperar timers reais', async () => {
  const delays: number[] = [];
  let calls = 0;
  const result = await withRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new ProviderRequestError('HTTP 503', { status: 503, retryable: true });
      }
      if (calls === 2) {
        throw new ProviderRequestError('HTTP 429', { status: 429, retryable: true, retryAfterMs: 1_200 });
      }
      return 'ok';
    },
    {
      maxRetries: 3,
      random: () => 1,
      sleep: async (ms) => {
        delays.push(ms);
      },
    }
  );

  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.equal(delays[0], 350);
  assert.equal(delays[1], 1_200);
});

test('withRetry nunca repete 400/401/403 e encerra imediatamente', async () => {
  for (const status of [400, 401, 403]) {
    let calls = 0;
    await assert.rejects(
      () =>
        withRetry(
          async () => {
            calls += 1;
            throw new ProviderRequestError(`HTTP ${status}`, { status, retryable: false });
          },
          { maxRetries: 3, sleep: async () => {} }
        ),
      /HTTP/
    );
    assert.equal(calls, 1);
  }
});

test('withRetry interrompe imediatamente quando o cliente cancela', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          calls += 1;
          return 'nunca';
        },
        { maxRetries: 3, signal: controller.signal }
      ),
    /cancelada/
  );
  assert.equal(calls, 0);
});

test('redactSecrets remove chaves de API e tokens Bearer sem mascarar texto comum', () => {
  const input =
    'Falha nvapi-abcdefghijklmnop e sk-proj-1234567890abcdef e Bearer abcdefghijklmnop.qrs; api_key: super-segredo-123';
  const output = redactSecrets(input);
  assert.ok(!output.includes('nvapi-abcdefghijklmnop'));
  assert.ok(!output.includes('sk-proj-1234567890abcdef'));
  assert.ok(!output.includes('abcdefghijklmnop.qrs'));
  assert.ok(!output.includes('super-segredo-123'));
  assert.ok(output.includes('[REDACTED]'));
  assert.equal(redactSecrets('resposta normal em português'), 'resposta normal em português');
});

test('redactDeep mascara valores de chaves sensíveis sem mutar o objeto original', () => {
  const original = { apiKey: 'sk-1234567890abcdef', nested: { token: 'xyz', label: 'ok' } };
  const redacted = redactDeep(original);
  assert.equal(redacted.apiKey, '[REDACTED]');
  assert.equal(redacted.nested.token, '[REDACTED]');
  assert.equal(redacted.nested.label, 'ok');
  assert.equal(original.apiKey, 'sk-1234567890abcdef');
});

test('compactHistory trunca mensagens gigantes e preserva âncoras e turnos recentes', () => {
  const history = Array.from({ length: 20 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `turno ${i} ` + 'x'.repeat(i === 0 ? 9_000 : 200),
  }));

  const result = compactHistory(history, { maxTokens: 800, keepRecentTurns: 4, anchorTurns: 2, maxCharsPerMessage: 500 });
  assert.equal(result.compacted, true);
  assert.ok(result.omittedTurns > 0);
  assert.ok(result.estimatedTokensAfter < result.estimatedTokensBefore);
  assert.equal(result.history[0].content.startsWith('turno 0'), true);
  assert.ok(result.history[0].content.length < 9_000);
  assert.equal(result.history[result.history.length - 1].content, history[history.length - 1].content);
  assert.ok(result.history.some((turn) => turn.content.includes('Contexto compactado')));
});

test('compactHistory mantém histórico curto intacto', () => {
  const history = [
    { role: 'user' as const, content: 'oi' },
    { role: 'assistant' as const, content: 'olá' },
  ];
  const result = compactHistory(history, { maxTokens: 6_000 });
  assert.equal(result.compacted, false);
  assert.deepEqual(result.history, history);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateHistoryTokens(history), 2);
});

test('IterationBudget limita passos, profundidade de handoff e emite avisos 70/90/100%', () => {
  const budget = new IterationBudget({ maxSteps: 10, maxDelegationDepth: 2 });
  assert.equal(budget.tryConsume(6), true);
  assert.deepEqual(budget.warnings().length, 0);

  budget.tryConsume(1);
  const warn70 = budget.warnings();
  assert.equal(warn70.length, 1);
  assert.match(warn70[0], /70%/);

  budget.tryConsume(2);
  const warn90 = budget.warnings();
  assert.equal(warn90.length, 1);
  assert.match(warn90[0], /90%/);

  budget.tryConsume(1);
  assert.equal(budget.exhausted, true);
  assert.equal(budget.enterDelegation(), false, 'orçamento esgotado bloqueia handoff');
  const exhausted = budget.warnings();
  assert.ok(exhausted.some((line) => /ORÇAMENTO ESGOTADO/.test(line)));
  assert.equal(budget.exhausted, true);
  assert.equal(budget.snapshot().usagePercent, 100);
});

test('IterationBudget bloqueia handoff acima da profundidade máxima', () => {
  const budget = new IterationBudget({ maxSteps: 10, maxDelegationDepth: 1 });
  assert.equal(budget.enterDelegation(), true);
  assert.equal(budget.enterDelegation(), false);
  budget.exitDelegation();
  assert.equal(budget.enterDelegation(), true);
});

test('IterationBudget impõe teto de tokens e emite avisos 70/90/100%', () => {
  const budget = new IterationBudget({ maxSteps: 10, maxTokens: 1_000 });
  assert.equal(budget.consumeTokens(600), true);
  assert.equal(budget.warnings().length, 0);
  assert.equal(budget.consumeTokens(150), true); // 75%
  const warn70 = budget.warnings();
  assert.equal(warn70.length, 1);
  assert.match(warn70[0], /TOKENS \(70%/);
  assert.equal(budget.consumeTokens(150), true); // 90%
  const warn90 = budget.warnings();
  assert.equal(warn90.length, 1);
  assert.match(warn90[0], /TOKENS \(90%/);
  assert.equal(budget.consumeTokens(500), false);
  assert.equal(budget.tokensExhausted, true);
  assert.equal(budget.snapshot().tokenUsagePercent, 100);
  assert.ok(budget.warnings().some((line) => /TETO DE TOKENS/.test(line)));
});

test('IterationBudget sem maxTokens mantém comportamento anterior', () => {
  const budget = new IterationBudget({ maxSteps: 5 });
  assert.equal(budget.consumeTokens(999_999), true);
  assert.equal(budget.tokensExhausted, false);
  assert.equal(budget.snapshot().maxTokens, 0);
});

test('reasoningEffortForComplexity mapeia complexidade para low/medium/high', () => {
  assert.equal(reasoningEffortForComplexity('simple'), 'low');
  assert.equal(reasoningEffortForComplexity('standard'), 'medium');
  assert.equal(reasoningEffortForComplexity('complex'), 'high');
});

test('buildAgentRuntimeContext mantém prefixo estático idêntico entre turnos para maximizar KV-cache', () => {
  const agent = {
    role: 'engineer',
    name: 'Engenheiro',
    proper_name: 'Engenheiro Sênior',
    system_prompt: 'Você é um engenheiro pragmático.',
    mission: 'Resolver bugs com clareza.',
    preferred_model: 'gpt-5',
  };
  const agentCore = {
    soul_markdown: '# Identidade\nPreciso e objetivo.',
    memory_markdown: '- Prefira TypeScript estrito.',
  };

  const turn1 = buildAgentRuntimeContext({
    agent,
    agentCore,
    skillsList: [],
    history: [{ role: 'user', content: 'Pergunta 1' }],
    extraNotes: ['Nota dinâmica do turno 1'],
  });

  const turn2 = buildAgentRuntimeContext({
    agent,
    agentCore,
    skillsList: [],
    history: [
      { role: 'user', content: 'Pergunta 1' },
      { role: 'assistant', content: 'Resposta 1' },
      { role: 'user', content: 'Pergunta 2' },
    ],
    extraNotes: ['Nota dinâmica totalmente diferente do turno 2'],
  });

  const staticPrefix = turn1.systemInstruction.split('Nota dinâmica')[0];
  assert.ok(staticPrefix.length > 50);
  assert.equal(
    turn2.systemInstruction.startsWith(staticPrefix),
    true,
    'Prefixo estático (persona + SOUL + MEMORY) deve permanecer byte-a-byte idêntico entre turnos'
  );
});

