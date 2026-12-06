import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  OfflineBrainEngine,
  evaluateFeatureShedding,
  redactSensitivePiiForCloud,
  routeOfflineIntentBySimilarity,
} from './offlineBrainEngine.ts';

test('OfflineBrainEngine responde via Cache Semântico sem LLM e sincroniza fila delta ao reconectar', () => {
  const db = new DatabaseSync(':memory:');
  const brain = new OfflineBrainEngine(db);

  // Enquanto online: armazena conhecimento destilado
  brain.storeSemanticCache(
    'alice',
    'Qual a taxa Selic atual no Brasil?',
    'A taxa Selic está configurada com última leitura oficial do Banco Central.',
    'BCB SGS'
  );

  // Quando offline (sem LLM local): consulta com variação de frase
  const hit = brain.querySemanticCache('alice', 'Como está a taxa Selic hoje no Brasil?');
  assert.ok(hit !== null);
  assert.equal(hit.sourceLabel, 'BCB SGS');
  assert.ok(hit.similarity >= 0.42);

  // Enfileira ação offline com SHA-256
  const queued = brain.enqueueOfflineAction('alice', 'lembrete', {
    texto: 'Revisar slides da aula',
  });
  assert.equal(queued.status, 'pending');
  assert.equal(queued.payload_sha256.length, 64);
  assert.equal(brain.listPendingSync('alice').length, 1);

  // Ao reconectar: marca como sincronizado
  const syncedCount = brain.markSynced('alice', [queued.id]);
  assert.equal(syncedCount, 1);
  assert.equal(brain.listPendingSync('alice').length, 0);

  db.close();
});

test('OfflineBrainEngine não colide perguntas diferentes com prefixo comum no cache semântico', () => {
  const db = new DatabaseSync(':memory:');
  const brain = new OfflineBrainEngine(db);

  brain.storeSemanticCache(
    'alice',
    'Em uma frase, qual e a capital do Brasil?',
    'A capital do Brasil é Brasília.',
    'LLM: nvidia'
  );

  // Antes da correção, o prefixo "Em uma frase, o que e..." fazia estas
  // perguntas colidirem e devolviam a resposta da capital.
  assert.equal(
    brain.querySemanticCache('alice', 'Em uma frase, o que é o padrão WAL do SQLite?'),
    null
  );
  assert.equal(
    brain.querySemanticCache('alice', 'Em uma frase, o que é fotossíntese?'),
    null
  );

  // Correspondência exata continua funcionando (com ou sem acento).
  const exact = brain.querySemanticCache('alice', 'Em uma frase, qual é a capital do Brasil?');
  assert.ok(exact);
  assert.equal(exact.answer, 'A capital do Brasil é Brasília.');
  assert.equal(exact.similarity, 1);

  // Paráfrase real com conteúdo compartilhado continua acertando.
  brain.storeSemanticCache('alice', 'o que e WAL do SQLite', 'WAL é um log write-ahead.', 'LLM: nvidia');
  const paraphrase = brain.querySemanticCache('alice', 'Em uma frase, o que é o padrão WAL do SQLite?');
  assert.ok(paraphrase);
  assert.equal(paraphrase.answer, 'WAL é um log write-ahead.');

  db.close();
});

test('OfflineBrainEngine suporta governança, redação PII, backup SHA-256, checkpoints duráveis e shedding', () => {
  const db = new DatabaseSync(':memory:');
  const brain = new OfflineBrainEngine(db);

  // Governança e auditoria
  brain.setGovernancePrefs('alice', 'assisted', 'air_gapped');
  assert.equal(brain.getGovernancePrefs('alice').autonomyLevel, 'assisted');
  assert.equal(brain.getGovernancePrefs('alice').privacyMode, 'air_gapped');
  assert.ok(brain.listPrivacyAudit('alice').length >= 1);

  // Redação de PII
  const safe = redactSensitivePiiForCloud('Meu CPF é 123.456.789-00 e email teste@empresa.com');
  assert.ok(safe.includes('[CPF_OCULTO]'));
  assert.ok(safe.includes('[EMAIL_OCULTO]'));

  // Backup e restauração com SHA-256
  brain.storeSemanticCache('alice', 'Qual meu objetivo?', 'Concluir o projeto.');
  const snap = brain.exportBackupSnapshot('alice');
  assert.equal(brain.clearSemanticCache('alice'), 1);
  const badRestore = brain.restoreBackupSnapshot('alice', { ...snap, sha256: '0000' });
  assert.equal(badRestore.ok, false);
  const goodRestore = brain.restoreBackupSnapshot('alice', snap);
  assert.equal(goodRestore.ok, true);
  assert.equal(goodRestore.restoredCount, 1);

  // Checkpoint durável & replay
  brain.saveDurableCheckpoint('run_1', 'alice', 2, { etapa: 'pesquisa' });
  const cp = brain.getDurableCheckpoint('run_1', 'alice');
  assert.equal(cp?.stepIndex, 2);
  assert.equal(cp?.state.etapa, 'pesquisa');

  // Degradação graciosa e roteador offline por similaridade
  assert.equal(evaluateFeatureShedding(0.92, 95).shedBackgroundIndexing, true);
  assert.equal(evaluateFeatureShedding(0.4, 25).shedBackgroundIndexing, false);
  assert.equal(routeOfflineIntentBySimilarity('como esta o clima hoje')?.intent, 'clima');

  db.close();
});
