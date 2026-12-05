import assert from 'node:assert/strict';
import test from 'node:test';

test('token default de admin é rejeitado quando calmon_ADMIN_TOKEN não está definido', async () => {
  delete process.env.calmon_ADMIN_TOKEN;
  process.env.calmon_BOOTSTRAP_TOKEN = 'unit-test-bootstrap-token';

  const auth = await import('./authSessionManager.ts');

  assert.equal(auth.VALID_ADMIN_TOKENS.size, 0);
  assert.equal(auth.isAdminTokenValid('calmon-admin-2026'), false);
  assert.equal(auth.isAdminTokenValid(''), false);
  assert.equal(auth.isAdminTokenValid('   '), false);
});
