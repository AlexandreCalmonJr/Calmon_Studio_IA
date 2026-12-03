import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  deleteAssistantSession,
  deriveAssistantSessionTitle,
  ensureAssistantSessionsSchema,
  extractAssistantReplyText,
  getAssistantSession,
  listAssistantSessions,
  loadAssistantHistory,
  normalizeAssistantSessionId,
  recordAssistantTurn,
} from './assistantSessions.ts';

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  ensureAssistantSessionsSchema(db);
  return db;
}

test('normalizeAssistantSessionId aceita ids simples e rejeita path/HTML', () => {
  assert.equal(normalizeAssistantSessionId('asst_123-abc'), 'asst_123-abc');
  assert.equal(normalizeAssistantSessionId('  assistant_hud_main  '), 'assistant_hud_main');
  assert.equal(normalizeAssistantSessionId('../etc/passwd'), null);
  assert.equal(normalizeAssistantSessionId('<script>'), null);
  assert.equal(normalizeAssistantSessionId(''), null);
  assert.equal(normalizeAssistantSessionId(42), null);
  assert.equal(normalizeAssistantSessionId('a'.repeat(129)), null);
});

test('deriveAssistantSessionTitle normaliza espaços e trunca', () => {
  assert.equal(deriveAssistantSessionTitle('  Bom   dia  '), 'Bom dia');
  assert.equal(deriveAssistantSessionTitle(''), 'Nova conversa');
  const long = deriveAssistantSessionTitle('x'.repeat(200));
  assert.equal(long.length, 64);
  assert.ok(long.endsWith('...'));
});

test('recordAssistantTurn grava turno, lista sessão e recupera mensagens', () => {
  const db = makeDb();
  const ok = recordAssistantTurn(db, {
    userId: 'admin',
    sessionId: 'asst_turn_1',
    userPrompt: 'Quanto é 2 + 2?',
    assistantReply: 'Resultado: 4.',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  assert.equal(ok, true);

  const sessions = listAssistantSessions(db, 'admin');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, 'asst_turn_1');
  assert.equal(sessions[0].title, 'Quanto é 2 + 2?');
  assert.equal(sessions[0].messageCount, 2);
  assert.equal(sessions[0].lastMessagePreview, 'Resultado: 4.');

  const detail = getAssistantSession(db, 'admin', 'asst_turn_1');
  assert.ok(detail);
  assert.deepEqual(
    detail.messages.map((m) => [m.role, m.content]),
    [
      ['user', 'Quanto é 2 + 2?'],
      ['assistant', 'Resultado: 4.'],
    ]
  );

  db.close();
});

test('recordAssistantTurn redige segredos antes de persistir', () => {
  const db = makeDb();
  recordAssistantTurn(db, {
    userId: 'admin',
    sessionId: 'asst_secret',
    userPrompt: 'minha api_key=abcdef123456 salva aí',
    assistantReply: 'Chave recebida.',
  });
  const detail = getAssistantSession(db, 'admin', 'asst_secret');
  assert.ok(detail);
  assert.match(detail.messages[0].content, /\[REDACTED\]/);
  assert.doesNotMatch(detail.messages[0].content, /abcdef123456/);
  db.close();
});

test('sessões e mensagens são isoladas por usuário', () => {
  const db = makeDb();
  recordAssistantTurn(db, {
    userId: 'alice',
    sessionId: 'asst_shared',
    userPrompt: 'segredo da alice',
    assistantReply: 'ok',
  });

  assert.equal(listAssistantSessions(db, 'bob').length, 0);
  assert.equal(getAssistantSession(db, 'bob', 'asst_shared'), null);
  assert.deepEqual(loadAssistantHistory(db, 'bob', 'asst_shared'), []);

  // Bob não consegue anexar nem apagar a sessão da Alice.
  const appended = recordAssistantTurn(db, {
    userId: 'bob',
    sessionId: 'asst_shared',
    userPrompt: 'invasão',
    assistantReply: 'não deveria',
  });
  assert.equal(appended, false);
  assert.equal(deleteAssistantSession(db, 'bob', 'asst_shared'), false);

  const alice = getAssistantSession(db, 'alice', 'asst_shared');
  assert.equal(alice?.messages.length, 2);
  assert.equal(alice?.messages[0].content, 'segredo da alice');
  db.close();
});

test('loadAssistantHistory devolve as últimas mensagens em ordem cronológica', () => {
  const db = makeDb();
  recordAssistantTurn(db, {
    userId: 'admin',
    sessionId: 'asst_hist',
    userPrompt: 'primeira',
    assistantReply: 'resposta 1',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  recordAssistantTurn(db, {
    userId: 'admin',
    sessionId: 'asst_hist',
    userPrompt: 'segunda',
    assistantReply: 'resposta 2',
    createdAt: '2026-01-01T10:01:00.000Z',
  });

  const full = loadAssistantHistory(db, 'admin', 'asst_hist', 10);
  assert.deepEqual(
    full.map((m) => m.role),
    ['user', 'assistant', 'user', 'assistant']
  );
  assert.equal(full[3].content, 'resposta 2');

  const tail = loadAssistantHistory(db, 'admin', 'asst_hist', 2);
  assert.deepEqual(tail, [
    { role: 'user', content: 'segunda' },
    { role: 'assistant', content: 'resposta 2' },
  ]);
  db.close();
});

test('deleteAssistantSession remove sessão e mensagens do dono', () => {
  const db = makeDb();
  recordAssistantTurn(db, {
    userId: 'admin',
    sessionId: 'asst_del',
    userPrompt: 'apagar',
    assistantReply: 'ok',
  });
  assert.equal(deleteAssistantSession(db, 'admin', 'asst_del'), true);
  assert.equal(getAssistantSession(db, 'admin', 'asst_del'), null);
  assert.equal(listAssistantSessions(db, 'admin').length, 0);
  assert.equal(deleteAssistantSession(db, 'admin', 'asst_del'), false);
  db.close();
});

test('extractAssistantReplyText cobre reply, desambiguação, card, dashboard, aula e aprovação', () => {
  assert.equal(extractAssistantReplyText({ reply: ' direto ' }), 'direto');
  assert.equal(
    extractAssistantReplyText({ disambiguation: { questionPt: 'Qual deles?' } }),
    'Qual deles?'
  );
  assert.equal(
    extractAssistantReplyText({ card: { title: 'Clima', summary: 'Sol o dia todo.' } }),
    'Clima. Sol o dia todo.'
  );
  assert.equal(
    extractAssistantReplyText({ genUiDashboard: { title: 'Vendas', rowCount: 12 } }),
    'Dashboard Vendas com 12 linhas.'
  );
  assert.equal(
    extractAssistantReplyText({ professorLesson: { topic: 'Frações', scaffoldingSteps: ['Passo 1'] } }),
    'Passo 1'
  );
  assert.equal(
    extractAssistantReplyText({ pendingApproval: { dryRunPreviewPt: 'Confirme a ação.' } }),
    'Confirme a ação.'
  );
  assert.equal(extractAssistantReplyText(null), '');
  assert.equal(extractAssistantReplyText({}), '');
});
