import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assistantStreamEnded,
  assistantStreamStarted,
  createAssistantMetricsMiddleware,
  recordAssistantCommand,
  recordAssistantRateLimited,
  renderAssistantMetricsPrometheus,
  resetAssistantMetrics,
  snapshotAssistantMetrics,
} from './assistantMetrics.ts';

test('comandos: conta por status e calcula p50/p95', () => {
  resetAssistantMetrics();
  for (let i = 1; i <= 100; i += 1) recordAssistantCommand('ok', i);
  recordAssistantCommand('error', 500);
  recordAssistantCommand('rate_limited', 3);

  const snapshot = snapshotAssistantMetrics();
  assert.equal(snapshot.commandTotal.ok, 100);
  assert.equal(snapshot.commandTotal.error, 1);
  assert.equal(snapshot.commandTotal.rate_limited, 1);
  assert.equal(snapshot.commandDurationMs.count, 102, 'todas as amostras válidas entram');
  assert.equal(snapshot.commandDurationMs.p50, 50);
  assert.equal(snapshot.commandDurationMs.p95, 96);
});

test('duração: valores inválidos são ignorados e o buffer é limitado', () => {
  resetAssistantMetrics();
  recordAssistantCommand('ok', Number.NaN);
  recordAssistantCommand('ok', -5);
  assert.equal(snapshotAssistantMetrics().commandDurationMs.count, 0);
  for (let i = 0; i < 600; i += 1) recordAssistantCommand('ok', i);
  assert.equal(snapshotAssistantMetrics().commandDurationMs.count, 500);
});

test('rate limit e gauge de streams', () => {
  resetAssistantMetrics();
  recordAssistantRateLimited('assistant/command');
  recordAssistantRateLimited('assistant/command');
  recordAssistantRateLimited('assistant/command/stream');
  assert.deepEqual(snapshotAssistantMetrics().rateLimitedTotal, {
    'assistant/command': 2,
    'assistant/command/stream': 1,
  });

  assistantStreamStarted();
  assistantStreamStarted();
  assert.equal(snapshotAssistantMetrics().streamActive, 2);
  assistantStreamEnded();
  assistantStreamEnded();
  assistantStreamEnded();
  assert.equal(snapshotAssistantMetrics().streamActive, 0, 'gauge nunca fica negativo');
});

test('texto Prometheus usa os nomes do plano', () => {
  resetAssistantMetrics();
  recordAssistantCommand('ok', 12);
  recordAssistantRateLimited('assistant/command');
  assistantStreamStarted();
  const text = renderAssistantMetricsPrometheus();
  assert.match(text, /assistant_command_total\{status="ok"\} 1/);
  assert.match(text, /assistant_command_duration_ms\{quantile="0\.5"\}/);
  assert.match(text, /assistant_command_duration_ms\{quantile="0\.95"\}/);
  assert.match(text, /assistant_rate_limited_total\{route="assistant_command"\} 1/);
  assert.match(text, /assistant_stream_active 1/);
});

test('middleware mede a resposta sem tocar no corpo', () => {
  resetAssistantMetrics();
  const middleware = createAssistantMetricsMiddleware();
  const makeRes = (statusCode: number) => {
    const handlers: Array<() => void> = [];
    return {
      statusCode,
      on(event: string, handler: () => void) {
        if (event === 'finish') handlers.push(handler);
      },
      finish() {
        handlers.forEach((handler) => handler());
      },
    };
  };

  const ok = makeRes(200);
  let nextCalls = 0;
  middleware({}, ok, () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 1);
  ok.finish();
  assert.equal(snapshotAssistantMetrics().commandTotal.ok, 1);

  const limited = makeRes(429);
  middleware({}, limited, () => {});
  limited.finish();
  assert.equal(snapshotAssistantMetrics().commandTotal.rate_limited, 1);
});
