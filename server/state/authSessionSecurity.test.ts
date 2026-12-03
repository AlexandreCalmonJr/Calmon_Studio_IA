import assert from 'node:assert/strict';
import test from 'node:test';

test('token default de admin é rejeitado quando JARVIS_ADMIN_TOKEN não está definido', async () => {
  delete process.env.JARVIS_ADMIN_TOKEN;
  process.env.JARVIS_BOOTSTRAP_TOKEN = 'unit-test-bootstrap-token';

  const auth = await import('./authSessionManager.ts');

  assert.equal(auth.VALID_ADMIN_TOKENS.size, 0);
  assert.equal(auth.isAdminTokenValid('jarvis-admin-2026'), false);
  assert.equal(auth.isAdminTokenValid(''), false);
  assert.equal(auth.isAdminTokenValid('   '), false);
});
