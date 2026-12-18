#!/usr/bin/env tsx
/**
 * Redefine a senha de uma conta local no SQLite do cérebro (uso somente local).
 *
 * Uso:
 *   npx tsx scripts/reset-admin-password.ts <nova-senha> [--user admin] [--data-dir .calmon-brain] [--yes]
 *
 * - Sem `--yes` apenas mostra o que faria (nada é gravado).
 * - A senha nunca é impressa nem logada.
 * - Invalida as sessões persistidas da conta; reinicie o servidor depois,
 *   porque o processo em memória continua com a credencial antiga.
 */
import crypto from 'node:crypto';
import { createLocalSqliteBrainStore } from '../server/brain/sqliteBrainStore.ts';

const MIN_LENGTH = 12;

function parseArgs(argv: string[]) {
  let password = '';
  let user = 'admin';
  let dataDir: string | undefined;
  let yes = false;
  let keepPassword = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--yes') yes = true;
    else if (arg === '--keep-password') keepPassword = true;
    else if (arg === '--user') user = argv[++index] || 'admin';
    else if (arg === '--data-dir') dataDir = argv[++index];
    else if (!arg.startsWith('--') && !password) password = arg;
  }
  return { password, user, dataDir, yes, keepPassword };
}

const { password, user, dataDir, yes, keepPassword } = parseArgs(process.argv.slice(2));
if (!keepPassword && (!password || password.length < MIN_LENGTH)) {
  console.error(`Informe a nova senha (mínimo ${MIN_LENGTH} caracteres) como primeiro argumento.`);
  process.exit(1);
}

const store = createLocalSqliteBrainStore({ dataDir });
try {
  const account = store.getAuthUser(user);
  if (!account) {
    console.error(`Conta "${user}" não existe em ${store.dataDir}.`);
    process.exit(1);
  }

  if (!yes) {
    console.log(
      keepPassword
        ? `Vou apenas remover a troca de senha obrigatória da conta "${user}" em ${store.dataDir}.`
        : `Vou redefinir a senha da conta "${user}" (${account.role}) em ${store.dataDir}.`
    );
    console.log('Nada foi gravado. Repita com --yes para confirmar.');
    process.exit(0);
  }

  if (keepPassword) {
    // getAuthUser mascara salt/hash: lê os valores reais direto da tabela para
    // não apagar a credencial ao regravar a linha só com a flag alterada.
    const row = store
      .getDatabaseHandle()
      .prepare('SELECT salt, password_hash FROM auth_users WHERE username = ?')
      .get(user) as { salt: string; password_hash: string };
    store.upsertAuthUser({
      ...account,
      salt: row.salt,
      password_hash: row.password_hash,
      must_change_password: false,
    });
    console.log(`Troca de senha obrigatória removida da conta "${user}" em ${store.dataDir}.`);
    console.log('Reinicie o servidor para recarregar a credencial em memória.');
    process.exit(0);
  }

  // Mesmo algoritmo do servidor (hashPassword em server/state/authSessionManager.ts).
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');

  store.upsertAuthUser({ ...account, salt, password_hash: passwordHash, must_change_password: false });
  store.deleteAuthSessionsByUser(user);

  console.log(`Senha da conta "${user}" redefinida em ${store.dataDir}.`);
  console.log('Reinicie o servidor para recarregar a credencial em memória.');
} finally {
  store.close();
}
