import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { acceptsGzip, jsonGzip } from './httpCompression.ts';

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

test('acceptsGzip reconhece o cabeçalho', () => {
  assert.equal(acceptsGzip('gzip, deflate, br'), true);
  assert.equal(acceptsGzip('GZIP'), true);
  assert.equal(acceptsGzip('deflate'), false);
  assert.equal(acceptsGzip(undefined), false);
});

test('comprime JSON grande e deixa JSON pequeno intacto', async () => {
  await withServer(
    (app) => {
      app.use(jsonGzip({ threshold: 512 }));
      app.get('/big', (_req, res) => res.json({ data: 'x'.repeat(4000) }));
      app.get('/small', (_req, res) => res.json({ ok: true }));
    },
    async (baseUrl) => {
      const big = await fetch(`${baseUrl}/big`, { headers: { 'accept-encoding': 'gzip' } });
      assert.equal(big.headers.get('content-encoding'), 'gzip');
      assert.match(big.headers.get('vary') || '', /Accept-Encoding/i);
      const bigBody = (await big.json()) as { data: string };
      assert.equal(bigBody.data.length, 4000);

      const small = await fetch(`${baseUrl}/small`, { headers: { 'accept-encoding': 'gzip' } });
      assert.equal(small.headers.get('content-encoding'), null);
      assert.deepEqual(await small.json(), { ok: true });
    }
  );
});

test('sem accept-encoding não comprime', async () => {
  await withServer(
    (app) => {
      app.use(jsonGzip({ threshold: 0 }));
      app.get('/big', (_req, res) => res.json({ data: 'y'.repeat(4000) }));
    },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/big`, { headers: { 'accept-encoding': 'identity' } });
      assert.equal(response.headers.get('content-encoding'), null);
      assert.equal(((await response.json()) as { data: string }).data.length, 4000);
    }
  );
});
