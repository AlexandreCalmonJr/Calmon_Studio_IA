import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssistantRateKey,
  createAssistantStreamGate,
  createStreamSlots,
  hashCompanionToken,
  readAssistantRateLimits,
} from './assistantRateLimit.ts';
import { expressRateLimitWithKey } from './rateLimiter.ts';

function makeRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as unknown,
    setHeader(name: string, value: string) {
      res.headers[name] = value;
    },
    on() {
      // eventos de ciclo de vida do Express são ignorados no fake
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

test('limites: defaults do produto (20/min, 10/min, 2 streams)', () => {
  const limits = readAssistantRateLimits({});
  assert.equal(limits.commandLimit, 20);
  assert.equal(limits.streamLimit, 10);
  assert.equal(limits.maxConcurrentStreams, 2);
});

test('limites: env define valor e é limitada por clamp', () => {
  assert.equal(readAssistantRateLimits({ ASSISTANT_CMD_LIMIT_PER_MIN: '1' }).commandLimit, 1);
  assert.equal(readAssistantRateLimits({ ASSISTANT_CMD_LIMIT_PER_MIN: '9999' }).commandLimit, 120);
  assert.equal(readAssistantRateLimits({ ASSISTANT_STREAM_LIMIT_PER_MIN: '0' }).streamLimit, 1);
  assert.equal(
    readAssistantRateLimits({ ASSISTANT_MAX_CONCURRENT_STREAMS: '99' }).maxConcurrentStreams,
    8
  );
  assert.equal(
    readAssistantRateLimits({ ASSISTANT_CMD_LIMIT_PER_MIN: 'abc' }).commandLimit,
    20
  );
});

test('chave: usuário tem prioridade; companion usa hash; sem identidade cai no IP', () => {
  const user = buildAssistantRateKey({ userId: 'alice', companionToken: 'tok', ip: '1.1.1.1' });
  assert.deepEqual(user, { key: 'user:alice', keyType: 'user' });

  const companion = buildAssistantRateKey({ companionToken: 'tok', ip: '1.1.1.1' });
  assert.equal(companion.keyType, 'companion');
  assert.ok(companion.key.includes(hashCompanionToken('tok')));
  assert.ok(!companion.key.includes('tok'), 'a chave não pode conter o token cru');

  const ip = buildAssistantRateKey({ ip: '1.1.1.1' });
  assert.deepEqual(ip, { key: 'ip:1.1.1.1', keyType: 'ip' });
});

test('hash do token de companion é estável e não reversível', () => {
  const a = hashCompanionToken('device-token-123');
  const b = hashCompanionToken('device-token-123');
  assert.equal(a, b);
  assert.equal(a.length, 16);
  assert.notEqual(a, 'device-token-123');
});

test('streams: limita por chave e libera slot ao fechar', () => {
  const slots = createStreamSlots(2);
  assert.equal(slots.tryAcquire('user:a'), true);
  assert.equal(slots.tryAcquire('user:a'), true);
  assert.equal(slots.tryAcquire('user:a'), false);
  assert.equal(slots.active('user:a'), 2);
  // Outra chave não é afetada.
  assert.equal(slots.tryAcquire('user:b'), true);

  slots.release('user:a');
  assert.equal(slots.active('user:a'), 1);
  assert.equal(slots.tryAcquire('user:a'), true);

  // Liberação repetida não deixa contador negativo.
  slots.release('user:a');
  slots.release('user:a');
  slots.release('user:a');
  slots.release('user:a');
  assert.equal(slots.active('user:a'), 0);
});

test('middleware: 429 com Retry-After e code RATE_LIMITED após o limite', () => {
  const middleware = expressRateLimitWithKey(
    `assistant-test-${Date.now()}`,
    (req) => String(req.userId || ''),
    2,
    60_000
  );
  const req = { userId: `user-${Date.now()}` };

  const res1 = makeRes();
  let nextCalls = 0;
  middleware(req, res1, () => {
    nextCalls += 1;
  });
  const res2 = makeRes();
  middleware(req, res2, () => {
    nextCalls += 1;
  });
  const res3 = makeRes();
  middleware(req, res3, () => {
    nextCalls += 1;
  });

  assert.equal(nextCalls, 2);
  assert.equal(res3.statusCode, 429);
  assert.equal(res3.body.code, 'RATE_LIMITED');
  assert.ok(Number(res3.headers['Retry-After']) >= 1);
});

test('middleware: buckets independentes por identidade', () => {
  const middleware = expressRateLimitWithKey(
    `assistant-test-${Date.now()}-b`,
    (req) => String(req.userId || ''),
    1,
    60_000
  );
  const resA1 = makeRes();
  const resB1 = makeRes();
  let allowed = 0;
  middleware({ userId: 'a' }, resA1, () => {
    allowed += 1;
  });
  middleware({ userId: 'b' }, resB1, () => {
    allowed += 1;
  });
  const resA2 = makeRes();
  const resB2 = makeRes();
  middleware({ userId: 'a' }, resA2, () => {
    allowed += 1;
  });
  middleware({ userId: 'b' }, resB2, () => {
    allowed += 1;
  });
  assert.equal(allowed, 2, 'cada identidade tem o próprio bucket');
  assert.equal(resA2.statusCode, 429);
  assert.equal(resB2.statusCode, 429);
});

function captureWarnings<T>(run: () => T): { events: Array<Record<string, unknown>>; result: T } {
  const events: Array<Record<string, unknown>> = [];
  const original = console.warn;
  console.warn = (line?: unknown) => {
    try {
      events.push(JSON.parse(String(line)) as Record<string, unknown>);
    } catch {
      // linha não estruturada: ignora
    }
  };
  try {
    return { events, result: run() };
  } finally {
    console.warn = original;
  }
}

test('observabilidade: 429 emite assistant.rate_limited e assistant.stream_rejected', () => {
  const middleware = expressRateLimitWithKey(
    `assistant-test-${Date.now()}-events`,
    (req) => String(req.key || ''),
    1,
    60_000,
    { event: 'assistant.rate_limited', extraEvent: 'assistant.stream_rejected' }
  );
  const { events } = captureWarnings(() => {
    middleware({ key: 'user:teste' }, makeRes(), () => {});
    middleware({ key: 'user:teste' }, makeRes(), () => {});
  });
  const rateLimited = events.find((entry) => entry.event === 'assistant.rate_limited');
  const streamRejected = events.find((entry) => entry.event === 'assistant.stream_rejected');
  assert.equal(rateLimited?.key_type, 'user');
  assert.equal(streamRejected?.reason, 'rate');
  assert.ok(!JSON.stringify(events).includes('teste'), 'chave do usuário não aparece no log');
});

test('observabilidade: portão de streams emite assistant.stream_rejected por concorrência', () => {
  const gate = createAssistantStreamGate({ maxConcurrentStreams: 1, resolveKey: () => 'user:x' });
  const first = makeRes();
  const { events } = captureWarnings(() => {
    gate({}, first, () => {});
    const second = makeRes();
    gate({}, second, () => {});
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 429);
    assert.equal((second.body as { code: string }).code, 'STREAM_LIMIT');
  });
  const rejected = events.find((entry) => entry.event === 'assistant.stream_rejected');
  assert.equal(rejected?.reason, 'concurrency');
  assert.equal(rejected?.key_type, 'user');
});
