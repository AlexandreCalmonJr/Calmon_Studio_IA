import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  DEFAULT_JSON_LIMIT,
  LARGE_JSON_LIMIT,
  jsonBodyLimits,
  payloadErrorHandler,
  resolveJsonLimit,
} from './bodyLimits.ts';

async function withServer(
  configure: (app: express.Express) => void,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  configure(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const bigJson = (bytes: number) => JSON.stringify({ data: 'x'.repeat(bytes) });

test('resolveJsonLimit separa rotas grandes das demais', () => {
  assert.equal(resolveJsonLimit('/voice/transcribe'), LARGE_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/media/images'), LARGE_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/assistant/excel-dashboard'), LARGE_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/ontology/extract'), LARGE_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/ontology'), LARGE_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/ontologyx'), DEFAULT_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/agents'), DEFAULT_JSON_LIMIT);
  assert.equal(resolveJsonLimit('/voicechat'), DEFAULT_JSON_LIMIT);
});

test('rota comum recusa payload acima de 2 MB com 413 JSON', async () => {
  await withServer(
    (app) => {
      app.use(jsonBodyLimits());
      app.post('/agents', (req, res) => res.json({ size: req.body?.data?.length ?? 0 }));
      app.use(payloadErrorHandler);
    },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: bigJson(3 * 1024 * 1024),
      });
      assert.equal(response.status, 413);
      const payload = (await response.json()) as { code: string };
      assert.equal(payload.code, 'payload_too_large');
    }
  );
});

test('rota de áudio aceita payload que a rota comum recusaria', async () => {
  await withServer(
    (app) => {
      app.use(jsonBodyLimits());
      app.post('/voice/transcribe', (req, res) => res.json({ size: req.body?.data?.length ?? 0 }));
      app.use(payloadErrorHandler);
    },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/voice/transcribe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: bigJson(3 * 1024 * 1024),
      });
      assert.equal(response.status, 200);
      const payload = (await response.json()) as { size: number };
      assert.equal(payload.size, 3 * 1024 * 1024);
    }
  );
});

test('JSON inválido responde 400 estruturado', async () => {
  await withServer(
    (app) => {
      app.use(jsonBodyLimits());
      app.post('/agents', (_req, res) => res.json({ ok: true }));
      app.use(payloadErrorHandler);
    },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"quebrado":',
      });
      assert.equal(response.status, 400);
      const payload = (await response.json()) as { code: string };
      assert.equal(payload.code, 'invalid_json');
    }
  );
});
