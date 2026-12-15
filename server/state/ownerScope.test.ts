import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serverState,
  getChatSessionForOwner,
  setChatSessionForOwner,
} from './serverState.ts';

test('chatSessions em memória é escopado por dono e legado sem dono pertence ao admin', () => {
  const sessionId = `sess_owner_scope_${Date.now()}`;
  const legacyId = `sess_owner_scope_legacy_${Date.now()}`;
  const makeSession = (id: string) => ({
    session_id: id,
    title: id,
    first_prompt: '',
    first_intent: 'test',
    last_activity: new Date().toISOString(),
    messages: [],
    tasks: [],
  });

  try {
    assert.equal(setChatSessionForOwner('alice', sessionId, makeSession(sessionId)), true);
    assert.ok(getChatSessionForOwner('alice', sessionId));
    assert.equal(getChatSessionForOwner('bob', sessionId), undefined);
    // Bob não sobrescreve a sessão da alice.
    assert.equal(setChatSessionForOwner('bob', sessionId, makeSession(sessionId)), false);
    assert.ok(getChatSessionForOwner('alice', sessionId));

    // Sessão sem dono registrado (legado): somente o admin local a vê.
    serverState.chatSessions.set(legacyId, makeSession(legacyId));
    assert.ok(getChatSessionForOwner('admin', legacyId));
    assert.equal(getChatSessionForOwner('bob', legacyId), undefined);
  } finally {
    serverState.chatSessions.delete(sessionId);
    serverState.chatSessionOwners.delete(sessionId);
    serverState.chatSessions.delete(legacyId);
    serverState.chatSessionOwners.delete(legacyId);
  }
});
