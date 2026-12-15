import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';

// Token definido antes de carregar os módulos de autenticação (lidos no import).
process.env.calmon_ADMIN_TOKEN = 'assistant-route-tests-admin-token';
process.env.calmon_BOOTSTRAP_TOKEN = 'assistant-route-tests-bootstrap-token';
process.env.ADMIN_PASSWORD = 'AssistantRoute@Admin#2026';

const { buildApiRouter } = await import('../../server.ts');
const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
const { createAssistantStreamGate } = await import('../security/assistantRateLimit.ts');
const { serverState, users, sessions, makeAccount } = await import('../state/serverState.ts');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('rotas do assistente: limite de comandos, 3º stream, dashboard truncado e devices', async (t) => {
  const tempDir = makeTempDir('calmon-assistant-routes-');
  const tempStore = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Rotas Assistente',
    assistantName: 'calmon',
  });
  tempStore.upsertAuthUser(
    makeAccount('admin', 'Administrador', 'AssistantRoute@Admin#2026', 'admin', false)
  );

  const app = express();
  app.use('/api/v1', buildApiRouter({ store: tempStore }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const adminUser = users.get('admin')!;
  adminUser.must_change_password = false;
  let adminSessionId = '';
  for (const [sid, session] of sessions.entries()) {
    if (session.username === 'admin') {
      adminSessionId = sid;
      break;
    }
  }
  if (!adminSessionId) {
    adminSessionId = `test_admin_session_${Date.now()}`;
    sessions.set(adminSessionId, {
      session_id: adminSessionId,
      username: 'admin',
      role: 'admin',
      kind: 'human',
      created_at: Date.now(),
    });
  }
  const authHeaders = {
    'x-calmon-session': adminSessionId,
    'Content-Type': 'application/json',
  };

  try {
    await t.test('métricas: admin recebe contadores e texto Prometheus', async () => {
      const denied = await fetch(`${baseUrl}/assistant/metrics`);
      assert.equal(denied.status, 401, 'rota exige sessão');

      const res = await fetch(`${baseUrl}/assistant/metrics`, { headers: authHeaders });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        commandTotal: Record<string, number>;
        prometheus: string;
      };
      assert.equal(typeof body.commandTotal, 'object');
      assert.match(body.prometheus, /assistant_command_total|assistant_stream_active/);
    });

    await t.test('dashboard: 60 linhas viram 50 com truncated explícito', async () => {
      const rows = Array.from({ length: 60 }, (_, i) => ({ label: `Item ${i + 1}`, valor: i + 1 }));
      const res = await fetch(`${baseUrl}/assistant/excel-dashboard`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ title: 'Planilha longa', rows, labelKey: 'label', valueKey: 'valor' }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        dashboard?: { rowCount?: number; title?: string };
        truncated?: boolean;
        inputRowCount?: number;
      };
      assert.equal(body.dashboard?.rowCount, 50);
      assert.equal(body.truncated, true);
      assert.equal(body.inputRowCount, 60);
    });

    await t.test('dashboard: 10 linhas não são truncadas', async () => {
      const rows = Array.from({ length: 10 }, (_, i) => ({ label: `Item ${i + 1}`, valor: i + 1 }));
      const res = await fetch(`${baseUrl}/assistant/excel-dashboard`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ title: 'Planilha curta', rows }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { truncated?: boolean; dashboard?: { rowCount?: number } };
      assert.equal(body.truncated, false);
      assert.equal(body.dashboard?.rowCount, 10);
    });

    await t.test('dashboard: bordas 0, 1, 50 e 501 linhas', async () => {
      const cases: Array<{ count: number; rowCount: number; truncated: boolean }> = [
        { count: 0, rowCount: 0, truncated: false },
        { count: 1, rowCount: 1, truncated: false },
        { count: 50, rowCount: 50, truncated: false },
        { count: 501, rowCount: 50, truncated: true },
      ];
      for (const item of cases) {
        const rows = Array.from({ length: item.count }, (_, i) => ({
          label: `Linha ${i + 1}`,
          valor: i + 1,
        }));
        const res = await fetch(`${baseUrl}/assistant/excel-dashboard`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: `Borda ${item.count}`, rows }),
        });
        assert.equal(res.status, 200, `status para ${item.count} linhas`);
        const body = (await res.json()) as {
          dashboard?: { rowCount?: number };
          truncated?: boolean;
          inputRowCount?: number;
        };
        assert.equal(body.dashboard?.rowCount, item.rowCount, `rowCount para ${item.count}`);
        assert.equal(body.truncated, item.truncated, `truncated para ${item.count}`);
        assert.equal(body.inputRowCount, item.count, `inputRowCount para ${item.count}`);
      }
    });

    await t.test('devices: pareia, lista sem token, autentica e revoga', async () => {
      const ticketRes = await fetch(`${baseUrl}/assistant/mobile/pair/ticket`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hostUrl: `http://127.0.0.1:${port}` }),
      });
      assert.equal(ticketRes.status, 201);
      const { ticket } = (await ticketRes.json()) as {
        ticket: { pairingToken: string; code: string };
      };

      const exchangeRes = await fetch(`${baseUrl}/assistant/mobile/pair/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingToken: ticket.pairingToken, deviceName: 'Celular de Teste' }),
      });
      assert.equal(exchangeRes.status, 200);
      const paired = (await exchangeRes.json()) as { deviceToken: string; deviceId: string };
      assert.ok(paired.deviceToken && paired.deviceId);

      const listRes = await fetch(`${baseUrl}/assistant/mobile/devices`, { headers: authHeaders });
      assert.equal(listRes.status, 200);
      const listText = await listRes.text();
      assert.ok(!listText.includes(paired.deviceToken), 'a lista não pode expor o token');
      const list = JSON.parse(listText) as {
        devices: Array<{ deviceId: string; deviceName: string; ownerUserId?: string }>;
      };
      const pairedDevice = list.devices.find((device) => device.deviceId === paired.deviceId);
      assert.ok(pairedDevice);
      assert.equal(pairedDevice.ownerUserId, 'admin', 'pareamento grava o dono que autorizou');

      const companionHeaders = {
        'x-companion-device-token': paired.deviceToken,
        'Content-Type': 'application/json',
      };

      // Companion não herda admin: rota administrativa continua negando.
      const adminOnly = await fetch(`${baseUrl}/assistant/metrics`, { headers: companionHeaders });
      assert.equal(adminOnly.status, 401, 'companion não acessa rota admin-only');

      // Fluxo normal do assistente continua funcionando via companion.
      const companionCommand = await fetch(`${baseUrl}/assistant/command`, {
        method: 'POST',
        headers: companionHeaders,
        body: JSON.stringify({ prompt: 'gastei 20 reais no mercado' }),
      });
      assert.equal(companionCommand.status, 200);
      await companionCommand.text();

      // Auditoria registra quem/device/rota sem vazar o token.
      const companionAudit = serverState.auditLogs.find(
        (entry) =>
          entry.action === 'assistant.companion.auth' && entry.details.includes(paired.deviceId)
      );
      assert.ok(companionAudit, 'auditoria do companion registra o deviceId');
      assert.equal(companionAudit.actor, 'companion:admin');
      assert.ok(companionAudit.resource?.includes('/assistant/command'));
      assert.ok(!JSON.stringify(companionAudit).includes(paired.deviceToken), 'auditoria não vaza o token');

      // Dono inativo recusa o token, mesmo com TTL válido.
      const adminAccount = users.get('admin')!;
      adminAccount.is_active = false;
      try {
        const inactiveOwner = await fetch(`${baseUrl}/assistant/mobile/upload-to-folder`, {
          method: 'POST',
          headers: companionHeaders,
          body: JSON.stringify({ filename: 'captura.txt', content: 'texto do celular' }),
        });
        assert.equal(inactiveOwner.status, 401, 'dono inativo não autentica');
      } finally {
        adminAccount.is_active = true;
      }

      const uploadOk = await fetch(`${baseUrl}/assistant/mobile/upload-to-folder`, {
        method: 'POST',
        headers: companionHeaders,
        body: JSON.stringify({ filename: 'captura.txt', content: 'texto do celular' }),
      });
      assert.equal(uploadOk.status, 201);

      const revokeRes = await fetch(`${baseUrl}/assistant/mobile/devices/revoke`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ deviceId: paired.deviceId }),
      });
      assert.equal(revokeRes.status, 200);
      assert.deepEqual(await revokeRes.json(), { revoked: true });

      const afterRevoke = (await (
        await fetch(`${baseUrl}/assistant/mobile/devices`, { headers: authHeaders })
      ).json()) as { devices: Array<{ deviceId: string }> };
      assert.equal(afterRevoke.devices.length, 0);

      const uploadDenied = await fetch(`${baseUrl}/assistant/mobile/upload-to-folder`, {
        method: 'POST',
        headers: companionHeaders,
        body: JSON.stringify({ filename: 'captura.txt', content: 'texto do celular' }),
      });
      assert.equal(uploadDenied.status, 401, 'token revogado não autentica');

      const missing = await fetch(`${baseUrl}/assistant/mobile/devices/revoke`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ deviceId: 'mob_inexistente' }),
      });
      assert.equal(missing.status, 404);
    });

    await t.test('streams: 2 abertos aceitam, o 3º recebe 429 e fechar libera slot', async () => {
      // Mesmo portão de concorrência usado pelo router, com um handler que
      // segura o stream aberto para testar a contagem de forma determinística.
      const gateApp = express();
      const gate = createAssistantStreamGate({
        maxConcurrentStreams: 2,
        resolveKey: () => 'user:stream-test',
      });
      const openResponses: Array<() => void> = [];
      gateApp.post('/stream', gate, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"start"}\n\n');
        res.flushHeaders?.();
        openResponses.push(() => res.end('data: {"type":"final"}\n\n'));
      });
      const gateServer = http.createServer(gateApp);
      await new Promise<void>((resolve) => gateServer.listen(0, '127.0.0.1', () => resolve()));
      const gatePort = (gateServer.address() as AddressInfo).port;
      const streamUrl = `http://127.0.0.1:${gatePort}/stream`;

      try {
        const first = await fetch(streamUrl, { method: 'POST' });
        const second = await fetch(streamUrl, { method: 'POST' });
        assert.equal(first.status, 200);
        assert.equal(second.status, 200);
        assert.equal(openResponses.length, 2);

        const third = await fetch(streamUrl, { method: 'POST' });
        assert.equal(third.status, 429);
        const thirdBody = (await third.json()) as { code?: string };
        assert.equal(thirdBody.code, 'STREAM_LIMIT');

        openResponses[0]();
        await first.text();
        await new Promise((resolve) => setTimeout(resolve, 60));

        const fourth = await fetch(streamUrl, { method: 'POST' });
        assert.equal(fourth.status, 200, 'fechar um stream libera o slot');

        openResponses[1]();
        openResponses[2]();
        await second.text();
        await fourth.text();
      } finally {
        await new Promise<void>((resolve) => gateServer.close(() => resolve()));
      }
    });

    await t.test('comandos: 20 chamadas passam e a 21ª recebe 429', async () => {
      const prompt = 'gastei 20 reais no mercado';
      const body = JSON.stringify({ prompt });
      for (let i = 1; i <= 20; i += 1) {
        const res = await fetch(`${baseUrl}/assistant/command`, {
          method: 'POST',
          headers: authHeaders,
          body,
        });
        assert.equal(res.status, 200, `chamada ${i} deveria ser aceita`);
        await res.text();
      }

      const blocked = await fetch(`${baseUrl}/assistant/command`, {
        method: 'POST',
        headers: authHeaders,
        body,
      });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) >= 1, '429 deve trazer Retry-After');
      const blockedBody = (await blocked.json()) as { code?: string };
      assert.equal(blockedBody.code, 'RATE_LIMITED');
    });

    await t.test('pareamento: troca de token aceita bilhete e depois limita por IP', async () => {
      // Fica por último: consome o limite de 10 tentativas/min do IP do teste.
      const ticket = await fetch(`${baseUrl}/assistant/mobile/pair/ticket`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hostUrl: `http://127.0.0.1:${port}` }),
      });
      assert.equal(ticket.status, 201);

      let limited = false;
      for (let attempt = 0; attempt < 12 && !limited; attempt += 1) {
        const res = await fetch(`${baseUrl}/assistant/mobile/pair/exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pairingToken: `token-errado-${attempt}`, deviceName: 'Teste' }),
        });
        await res.text();
        if (res.status === 429) limited = true;
        else assert.equal(res.status, 401, 'token inválido é recusado com 401');
      }
      assert.equal(limited, true, 'troca de pareamento tem limite por IP');
    });

    assert.ok(serverState.agentsList.length > 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    tempStore.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
