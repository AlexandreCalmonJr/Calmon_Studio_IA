import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { createAssistantRouter } from '../routes/assistantRouter.ts';
import { users, sessions, SESSION_COOKIE } from '../state/serverState.ts';

function ensureAdminSession(): string {
  if (!users.has('admin')) {
    users.set('admin', {
      id: 'u_admin',
      username: 'admin',
      display_name: 'admin',
      role: 'admin',
      permissions: ['*'],
      is_active: true,
      password_hash: 'test_hash',
      created_at: new Date().toISOString(),
    });
  }
  const existingAdmin = users.get('admin');
  if (existingAdmin) {
    // A instalação semeia o admin com troca de senha obrigatória; o teste foca
    // nas rotas do assistente, então libera o acesso após criar a sessão.
    existingAdmin.must_change_password = false;
  }
  const sid = `test_sid_admin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  sessions.set(sid, {
    session_id: sid,
    username: 'admin',
    role: 'admin',
    kind: 'human',
    created_at: Date.now(),
  });
  return sid;
}

test('assistantRouter integra 18 playbooks, comandos Maestro, Excel .xlsx real e ciclo de automações', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-assistant-test-'));
  const store = createLocalSqliteBrainStore({
    dataDir: tmpDir,
    brainName: 'Test Brain',
    assistantName: 'Calmon',
  });

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', createAssistantRouter({ store }));

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const sid = ensureAdminSession();
  const csrfToken = 'test_csrf_token';
  const headers = {
    'Content-Type': 'application/json',
    Origin: baseUrl,
    Cookie: `${SESSION_COOKIE}=${sid}; jarvis_csrf=${csrfToken}`,
    'x-csrf-token': csrfToken,
  };

  try {
    // 1. 18+ playbooks
    const pbRes = await fetch(`${baseUrl}/api/assistant/playbooks`, { headers });
    assert.equal(pbRes.status, 200);
    const pbData = (await pbRes.json()) as { playbooks: unknown[] };
    assert.ok(pbData.playbooks.length >= 18);

    // 2. Cálculo rápido + Timer por voz + Rotina encadeada + Criação de workspace
    const calcRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Quanto é 12 + 8?' }),
    });
    const calcData = (await calcRes.json()) as { reply: string; cascadeTier: string };
    assert.equal(calcData.reply, 'Resultado: 20.');
    assert.equal(calcData.cascadeTier, 'local_fast');

    // 2b. Streaming SSE entrega o mesmo payload determinístico no evento `final`
    const streamRes = await fetch(`${baseUrl}/api/assistant/command/stream`, {
      method: 'POST',
      headers: { ...headers, Accept: 'text/event-stream' },
      body: JSON.stringify({ prompt: 'Quanto é 12 + 8?' }),
    });
    assert.equal(streamRes.status, 200);
    assert.match(String(streamRes.headers.get('content-type')), /text\/event-stream/);
    const streamText = await streamRes.text();
    const streamEvents = streamText
      .split('\n\n')
      .map((frame) => frame.trim())
      .filter(Boolean)
      .map((frame) => {
        const dataLine = frame
          .split('\n')
          .find((line) => line.startsWith('data:'));
        if (!dataLine) return null;
        try {
          return JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((event): event is Record<string, unknown> => event !== null);
    const finalEvent = streamEvents.find((event) => event.type === 'final');
    assert.ok(finalEvent, 'stream deve terminar com evento final');
    assert.equal(finalEvent.reply, 'Resultado: 20.');
    assert.equal((finalEvent.route as { actionKind?: string }).actionKind, 'alexa_calculo');

    // 2c. A3 — sessão/histórico: turnos persistidos por sessionId.
    const sessionId = 'asst_test_history_1';
    const turn1 = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Quanto é 12 + 8?', sessionId }),
    });
    const turn1Data = (await turn1.json()) as { reply: string; sessionId?: string };
    assert.equal(turn1Data.reply, 'Resultado: 20.');
    assert.equal(turn1Data.sessionId, sessionId);

    // Segundo turno via SSE usando a MESMA sessão.
    const turn2 = await fetch(`${baseUrl}/api/assistant/command/stream`, {
      method: 'POST',
      headers: { ...headers, Accept: 'text/event-stream' },
      body: JSON.stringify({ prompt: 'Quanto é 3 + 4?', sessionId }),
    });
    assert.equal(turn2.status, 200);
    const turn2Events = (await turn2.text())
      .split('\n\n')
      .map((frame) => frame.trim())
      .filter((frame) => frame.startsWith('data:'))
      .map((frame) => JSON.parse(frame.slice(5).trim()) as Record<string, unknown>);
    const turn2Final = turn2Events.find((event) => event.type === 'final');
    assert.ok(turn2Final);
    assert.equal(turn2Final.reply, 'Resultado: 7.');
    assert.equal(turn2Final.sessionId, sessionId);

    const listRes = await fetch(`${baseUrl}/api/assistant/sessions`, { headers });
    const listData = (await listRes.json()) as {
      sessions: Array<{ id: string; messageCount: number; title: string }>;
    };
    const storedSession = listData.sessions.find((s) => s.id === sessionId);
    assert.ok(storedSession, 'sessão deve aparecer na listagem');
    assert.equal(storedSession.messageCount, 4);
    assert.equal(storedSession.title, 'Quanto é 12 + 8?');

    const detailRes = await fetch(`${baseUrl}/api/assistant/sessions/${sessionId}`, { headers });
    const detailData = (await detailRes.json()) as {
      session: { id: string };
      messages: Array<{ role: string; content: string }>;
    };
    assert.equal(detailData.session.id, sessionId);
    assert.deepEqual(
      detailData.messages.map((m) => [m.role, m.content]),
      [
        ['user', 'Quanto é 12 + 8?'],
        ['assistant', 'Resultado: 20.'],
        ['user', 'Quanto é 3 + 4?'],
        ['assistant', 'Resultado: 7.'],
      ]
    );

    const delRes = await fetch(`${baseUrl}/api/assistant/sessions/${sessionId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delRes.status, 200);
    const delData = (await delRes.json()) as { deleted: boolean };
    assert.equal(delData.deleted, true);

    const afterDelete = await fetch(`${baseUrl}/api/assistant/sessions`, { headers });
    const afterDeleteData = (await afterDelete.json()) as { sessions: Array<{ id: string }> };
    assert.equal(afterDeleteData.sessions.some((s) => s.id === sessionId), false);

    // 2d. A5 — executor real de automações (dados + outbox de dispositivo).
    const reminderAutomationId = 'apr_test_reminder';
    const decideReminder = await fetch(`${baseUrl}/api/assistant/automations/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: reminderAutomationId,
        decision: 'approve',
        rule: { triggerType: 'cron', actionPt: 'todo dia às 08:00 me lembre de beber água' },
      }),
    });
    assert.equal(decideReminder.status, 200);

    const runReminder = await fetch(
      `${baseUrl}/api/assistant/automations/${reminderAutomationId}/run`,
      { method: 'POST', headers }
    );
    assert.equal(runReminder.status, 200);
    const runReminderData = (await runReminder.json()) as {
      execution: { status: string; actionKind: string };
    };
    assert.equal(runReminderData.execution.status, 'executed');
    assert.equal(runReminderData.execution.actionKind, 'lembrete');

    const lockAutomationId = 'apr_test_lock';
    await fetch(`${baseUrl}/api/assistant/automations/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: lockAutomationId,
        decision: 'approve',
        rule: { triggerType: 'cron', actionPt: 'todo dia às 23:00 bloquear o computador' },
      }),
    });
    const runLock = await fetch(`${baseUrl}/api/assistant/automations/${lockAutomationId}/run`, {
      method: 'POST',
      headers,
    });
    const runLockData = (await runLock.json()) as {
      execution: { status: string; actionKind: string; outboxId?: string; payload?: { type?: string } };
    };
    assert.equal(runLockData.execution.status, 'queued_for_client');
    assert.equal(runLockData.execution.actionKind, 'lock');
    assert.ok(runLockData.execution.outboxId);
    assert.equal(runLockData.execution.payload?.type, 'lockWorkstation');

    const runsRes = await fetch(`${baseUrl}/api/assistant/automations/runs`, { headers });
    const runsData = (await runsRes.json()) as {
      runs: Array<{ automation_id: string; status: string; action_kind: string }>;
    };
    assert.ok(
      runsData.runs.some(
        (run) => run.automation_id === reminderAutomationId && run.status === 'executed'
      )
    );
    assert.ok(
      runsData.runs.some(
        (run) => run.automation_id === lockAutomationId && run.status === 'queued_for_client'
      )
    );

    const outboxRes = await fetch(`${baseUrl}/api/assistant/automations/outbox`, { headers });
    const outboxData = (await outboxRes.json()) as {
      actions: Array<{ id: string; actionKind: string; payload: { type?: string } }>;
    };
    const pendingLock = outboxData.actions.find(
      (action) => action.id === runLockData.execution.outboxId
    );
    assert.ok(pendingLock, 'ação de bloqueio deve estar na outbox');
    assert.equal(pendingLock?.payload.type, 'lockWorkstation');

    const ackRes = await fetch(
      `${baseUrl}/api/assistant/automations/outbox/${runLockData.execution.outboxId}/ack`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'acked' }),
      }
    );
    assert.equal(ackRes.status, 200);

    const outboxAfter = await fetch(`${baseUrl}/api/assistant/automations/outbox`, { headers });
    const outboxAfterData = (await outboxAfter.json()) as { actions: Array<{ id: string }> };
    assert.equal(
      outboxAfterData.actions.some((action) => action.id === runLockData.execution.outboxId),
      false
    );

    const automationsRes = await fetch(`${baseUrl}/api/assistant/automations`, { headers });
    const automationsData = (await automationsRes.json()) as {
      automations: Array<{ id: string; status: string }>;
    };
    assert.ok(
      automationsData.automations.some(
        (item) => item.id === reminderAutomationId && item.status === 'approved'
      )
    );

    const timerRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Calmon, cria um timer de 10 minutos' }),
    });
    const timerData = (await timerRes.json()) as { timerSeconds: number };
    assert.equal(timerData.timerSeconds, 600);

    const routineRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Ativa o Modo Aula' }),
    });
    const routineData = (await routineRes.json()) as { routineTargetTab: string };
    assert.equal(routineData.routineTargetTab, 'knowledge');

    const wsRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Calmon, cria um projeto chamado Loja Teste' }),
    });
    const wsData = (await wsRes.json()) as { reply: string };
    assert.ok(wsData.reply.includes('Loja Teste'));

    // 3. Ciclo de automação (rascunho -> bloqueado no webhook -> aprovar -> dispara no webhook)
    const autoRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Cria uma automação: todo dia às 8h abrir resumo' }),
    });
    const autoData = (await autoRes.json()) as {
      pendingApproval: { id: string; rule?: { triggerType: string; actionPt: string } };
    };
    const autoId = autoData.pendingApproval.id;

    const blockedHook = await fetch(`${baseUrl}/api/assistant/automations/webhook/${autoId}`, {
      method: 'POST',
    });
    assert.equal(blockedHook.status, 403);

    const approveRes = await fetch(`${baseUrl}/api/assistant/automations/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: autoId, decision: 'approve', rule: autoData.pendingApproval.rule }),
    });
    assert.equal(approveRes.status, 200);

    const okHook = await fetch(`${baseUrl}/api/assistant/automations/webhook/${autoId}`, {
      method: 'POST',
    });
    assert.equal(okHook.status, 200);

    // 4. Dashboard GenUI com arquivo .xlsx real gerado via exceljs
    const ExcelJS = await import('exceljs');
    const WorkbookCtor =
      (ExcelJS as unknown as { Workbook?: new () => any; default?: { Workbook?: new () => any } }).Workbook ||
      (ExcelJS as unknown as { default?: { Workbook?: new () => any } }).default?.Workbook;
    assert.ok(WorkbookCtor);
    const wb = new WorkbookCtor();
    const sheet = wb.addWorksheet('Vendas');
    sheet.addRow(['Mes', 'Valor']);
    sheet.addRow(['Jan', 100]);
    sheet.addRow(['Fev', 300]);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const dashRes = await fetch(`${baseUrl}/api/assistant/excel-dashboard`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'vendas.xlsx', fileBase64: xlsxBuf.toString('base64') }),
    });
    assert.equal(dashRes.status, 200);
    const dashData = (await dashRes.json()) as {
      dashboard: { rowCount: number; kpis: Array<{ value: string }>; rows: Array<{ label: string; value: number }> };
    };
    assert.equal(dashData.dashboard.rowCount, 2);
    assert.equal(dashData.dashboard.kpis[0].value, '400.00');
    assert.equal(dashData.dashboard.rows.length, 2);

    // 5. Geração de mídia salvando na pasta ativa
    const mediaRes = await fetch(`${baseUrl}/api/assistant/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Calmon, gera uma imagem de um foguete espacial' }),
    });
    assert.equal(mediaRes.status, 200);
    const mediaData = (await mediaRes.json()) as { reply: string; card: { imageUrl?: string } };
    assert.ok(mediaData.reply.includes('salva na pasta'));
    assert.ok(mediaData.card.imageUrl?.startsWith('data:image/'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
