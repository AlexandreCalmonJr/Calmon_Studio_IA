import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeLiveSession,
  getLiveSession,
  listLiveSessions,
  openLiveSession,
} from './liveSessionManager.ts';

test('sessão ociosa além do TTL é encerrada ao listar (aba fechada sem live.stop)', () => {
  const opened = openLiveSession({ userId: 'ana' });
  const id = opened.session.id;
  const session = getLiveSession(id);
  assert.ok(session);
  try {
    // Atividade recente: continua ativa.
    assert.equal(listLiveSessions('ana').find((item) => item.id === id)?.status, 'active');
    // Ociosa há mais de 30 min: fecha sem remover do estado.
    session!.updatedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    assert.equal(listLiveSessions('ana').find((item) => item.id === id)?.status, 'closed');
    assert.ok(getLiveSession(id), 'sessão continua no estado (nunca é removida)');
  } finally {
    closeLiveSession(id);
  }
});
