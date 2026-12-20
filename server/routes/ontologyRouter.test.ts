import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

/**
 * Ponte para o Ontology Anything: status (online/offline), extração multipart,
 * validação de entrada, limite de tamanho e 503 quando o sidecar cai.
 */
test('ontologyRouter: status, extract e falhas do sidecar', async (t) => {
  const { createOntologyRouter, ONTOLOGY_MAX_DECODED_BYTES, resolveOntologyUrl } = await import(
    './ontologyRouter.ts'
  );
  const { users, sessions, makeAccount } = await import('../state/authSessionManager.ts');

  assert.equal(ONTOLOGY_MAX_DECODED_BYTES, 8 * 1024 * 1024);

  users.set('admin', makeAccount('admin', 'Administrador', 'Ontologia#Teste2026', 'admin', false));
  const adminUser = users.get('admin')!;
  adminUser.must_change_password = false;
  const sessionId = `test_ontology_session_${Date.now()}`;
  sessions.set(sessionId, {
    session_id: sessionId,
    username: 'admin',
    role: 'admin',
    kind: 'human',
    created_at: Date.now(),
  });
  const headers = { 'x-calmon-session': sessionId, 'Content-Type': 'application/json' };

  // Sidecar falso: responde 404 na raiz (online), extrai em /v1/ontology/extract.
  let lastSidecarRequest: { contentType: string; body: string } | null = null;
  const sidecar = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      lastSidecarRequest = {
        contentType: String(req.headers['content-type'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
      };
      if (req.url === '/v1/ontology/extract') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            entities: [{ id: 'e1', name: 'Calmon', type: 'organizacao' }],
            relations: [{ id: 'r1', source: 'e1', target: 'e1', type: 'knows' }],
          })
        );
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ detail: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve) => sidecar.listen(0, '127.0.0.1', () => resolve()));
  const sidecarPort = (sidecar.address() as AddressInfo).port;
  const sidecarUrl = `http://127.0.0.1:${sidecarPort}`;

  const previousUrl = process.env.ONTOLOGY_ANYTHING_URL;
  process.env.ONTOLOGY_ANYTHING_URL = sidecarUrl;

  const startApi = async (router: express.Router) => {
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/v1', router);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${port}/api/v1`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  const api = await startApi(createOntologyRouter());
  // App com limite reduzido para exercitar o 413 sem enviar 8 MB no teste.
  const smallApi = await startApi(createOntologyRouter({ maxDecodedBytes: 16 }));

  try {
    await t.test('0. URL do sidecar: default local e normalização sem barra final', () => {
      const saved = process.env.ONTOLOGY_ANYTHING_URL;
      try {
        delete process.env.ONTOLOGY_ANYTHING_URL;
        assert.equal(resolveOntologyUrl(), 'http://127.0.0.1:8080');
        process.env.ONTOLOGY_ANYTHING_URL = 'http://127.0.0.1:9999///';
        assert.equal(resolveOntologyUrl(), 'http://127.0.0.1:9999');
      } finally {
        if (saved === undefined) delete process.env.ONTOLOGY_ANYTHING_URL;
        else process.env.ONTOLOGY_ANYTHING_URL = saved;
      }
    });

    await t.test('1. exige sessão (401)', async () => {
      const res = await fetch(`${api.baseUrl}/ontology/status`);
      assert.equal(res.status, 401);
    });

    await t.test('2. status online: qualquer resposta HTTP conta como disponível', async () => {
      const res = await fetch(`${api.baseUrl}/ontology/status`, { headers });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.available, true);
      assert.equal(json.url, sidecarUrl);
      assert.match(json.detail, /HTTP 404/);
    });

    await t.test('3. extract 200 repassa multipart e devolve o JSON do sidecar', async () => {
      const data = Buffer.from('olá ontologia').toString('base64');
      const res = await fetch(`${api.baseUrl}/ontology/extract`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'nota.txt', mime_type: 'text/plain', data_base64: data }),
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.deepEqual(json.entities, [{ id: 'e1', name: 'Calmon', type: 'organizacao' }]);
      assert.equal(json.relations.length, 1);

      assert.ok(lastSidecarRequest);
      assert.match(lastSidecarRequest!.contentType, /^multipart\/form-data; boundary=/);
      assert.match(lastSidecarRequest!.body, /name="file"/);
      assert.match(lastSidecarRequest!.body, /filename="nota.txt"/);
      assert.match(lastSidecarRequest!.body, /name="options"/);
      assert.match(lastSidecarRequest!.body, /"output_format":"property_graph"/);
    });

    await t.test('4. validação: filename/base64/options inválidos respondem 400', async () => {
      const valid = Buffer.from('abc').toString('base64');
      const cases = [
        { data_base64: valid },
        { filename: 'nota.txt' },
        { filename: 'nota.txt', data_base64: '###' },
        { filename: 'nota.txt', data_base64: valid, options: ['não', 'é', 'objeto'] },
      ];
      for (const body of cases) {
        const res = await fetch(`${api.baseUrl}/ontology/extract`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(typeof (await res.json()).detail, 'string');
      }
    });

    await t.test('5. arquivo acima do limite decodificado responde 413', async () => {
      const data = Buffer.alloc(32, 7).toString('base64');
      const res = await fetch(`${smallApi.baseUrl}/ontology/extract`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'grande.bin', data_base64: data }),
      });
      assert.equal(res.status, 413);
      assert.match((await res.json()).detail, /limite/i);
    });

    await t.test('6. sidecar fora do ar: status offline e extract 503', async () => {
      await new Promise<void>((resolve) => {
        sidecar.close(() => resolve());
        sidecar.closeAllConnections();
      });

      const status = await fetch(`${api.baseUrl}/ontology/status`, { headers });
      assert.equal(status.status, 200);
      const statusJson = await status.json();
      assert.equal(statusJson.available, false);
      assert.equal(statusJson.url, sidecarUrl);
      assert.match(statusJson.detail, /Sem resposta/);

      const extract = await fetch(`${api.baseUrl}/ontology/extract`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          filename: 'nota.txt',
          data_base64: Buffer.from('abc').toString('base64'),
        }),
      });
      assert.equal(extract.status, 503);
      const detail = (await extract.json()).detail;
      assert.match(detail, /indisponível/);
      assert.match(detail, /ONTOLOGY_ANYTHING_URL/);
    });
  } finally {
    if (previousUrl === undefined) delete process.env.ONTOLOGY_ANYTHING_URL;
    else process.env.ONTOLOGY_ANYTHING_URL = previousUrl;
    await api.close();
    await smallApi.close();
    if (sidecar.listening) {
      sidecar.closeAllConnections();
      await new Promise<void>((resolve) => sidecar.close(() => resolve()));
    }
    sessions.delete(sessionId);
    users.delete('admin');
  }
});
