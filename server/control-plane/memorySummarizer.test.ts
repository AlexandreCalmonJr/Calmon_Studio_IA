import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  attachSummaryStore,
  buildMemoryContext,
  deleteSessionSummary,
  detachSummaryStore,
  getSessionSummary,
  isSummaryPersistenceEnabled,
  listSessionSummaries,
  resetMemorySummarizer,
  summarizeSession,
  summarizeTurns,
} from './memorySummarizer.ts';

function tempStore(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cp-memory-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  t.after(() => {
    detachSummaryStore();
    resetMemorySummarizer();
    try {
      store.close();
    } catch {
      // já encerrado
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows pode manter handles por alguns ms.
    }
  });
  return store;
}

const TURNS = [
  { role: 'user' as const, content: 'Quero organizar o lançamento do produto Atlas em março.' },
  { role: 'assistant' as const, content: 'Vou criar um plano com marcos semanais e responsáveis.' },
  { role: 'user' as const, content: 'Inclua a campanha de marketing e o orçamento de mídia.' },
  { role: 'assistant' as const, content: 'Adicionei campanha, orçamento e métricas de conversão ao plano.' },
  { role: 'user' as const, content: 'O público principal são pequenas empresas.' },
  { role: 'assistant' as const, content: 'Ajustei a mensagem para pequenas empresas e casos de uso reais.' },
  { role: 'user' as const, content: 'Agora revise o cronograma com a equipe de vendas.' },
  { role: 'assistant' as const, content: 'Cronograma revisado com vendas; próxima revisão na sexta.' },
];

test('sumariza turnos com pedidos, respostas e termos frequentes', () => {
  const summary = summarizeTurns(TURNS);
  assert.match(summary, /8 turno\(s\)/);
  assert.match(summary, /Pedidos recentes/);
  assert.match(summary, /Respostas-chave/);
  assert.match(summary, /Termos frequentes/);
  assert.match(summary, /Último turno \(assistant\)/);
});

test('resumo persiste no SQLite e sobrevive a detach/reset', (t) => {
  const store = tempStore(t);
  attachSummaryStore(store);
  resetMemorySummarizer();
  assert.equal(isSummaryPersistenceEnabled(), true);

  const saved = summarizeSession({
    userId: 'u1',
    sessionId: 'sess-1',
    turns: TURNS,
    minTurns: 4,
  });
  assert.ok(saved);
  assert.equal(saved?.turnCount, 8);
  assert.match(buildMemoryContext('u1', 'sess-1'), /Memória durável/);
  assert.equal(listSessionSummaries('u1').length, 1);

  detachSummaryStore();
  resetMemorySummarizer();
  assert.equal(getSessionSummary('u1', 'sess-1'), null);

  attachSummaryStore(store);
  const reloaded = getSessionSummary('u1', 'sess-1');
  assert.ok(reloaded);
  assert.equal(reloaded?.summary, saved?.summary);
});

test('abaixo do mínimo mantém o resumo anterior e delete remove', (t) => {
  const store = tempStore(t);
  attachSummaryStore(store);
  resetMemorySummarizer();

  assert.equal(
    summarizeSession({ userId: 'u2', sessionId: 's2', turns: TURNS.slice(0, 2), minTurns: 6 }),
    null
  );
  const first = summarizeSession({ userId: 'u2', sessionId: 's2', turns: TURNS, minTurns: 4 });
  assert.ok(first);
  const kept = summarizeSession({ userId: 'u2', sessionId: 's2', turns: TURNS.slice(0, 2), minTurns: 6 });
  assert.equal(kept?.summary, first?.summary);

  assert.equal(deleteSessionSummary('u2', 's2'), true);
  assert.equal(getSessionSummary('u2', 's2'), null);
  assert.equal(isSummaryPersistenceEnabled(), true);
});
