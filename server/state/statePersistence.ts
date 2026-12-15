import crypto from 'node:crypto';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  bindActiveAuthStore,
  consumeInitialAdminPasswordOnce,
  hashPassword,
  learningProgress,
  sessions,
  userProfiles,
  users,
  verifyPassword,
} from './authSessionManager.ts';
import {
  bindQuotaPersistCallback,
  hydrateQuotaBucketsSnapshot,
} from './tokenQuotaManager.ts';
import type { UserAccount } from './types.ts';
import {
  LEGACY_OWNER_USER_ID,
  normalizeOwnerUserId,
  normalizePersistedAgentMemoryEntries,
  normalizePersistedAgentRoutes,
} from '../agents/agentOwnerScope.ts';

const LEGACY_PASSWORDS: Record<string, string> = {
  admin: 'calmon@2026!Admin',
  dev: 'calmon@2026!Dev',
};

function resolveLegacyRotationPassword(username: string): { password: string; fromEnv: boolean } {
  const envKey = username === 'admin' ? 'ADMIN_PASSWORD' : username === 'dev' ? 'DEV_PASSWORD' : '';
  const envPassword = envKey ? String(process.env[envKey] || '').trim() : '';
  if (envPassword) return { password: envPassword, fromEnv: true };
  return { password: crypto.randomBytes(18).toString('base64url'), fromEnv: false };
}

/**
 * Instalações antigas ainda podem ter as senhas padrão conhecidas (calmon@2026!...).
 * Apenas marcar `must_change_password` não fecha o vetor: quem conhece a senha padrão
 * consegue autenticar e concluir a troca antes do dono legítimo. Por isso o hash legado
 * é substituído por uma senha temporária nova e as sessões antigas são revogadas.
 */
function forceLegacyPasswordRotation(
  store: LocalSqliteBrainStore,
  user: UserAccount
): boolean {
  const legacyPassword = LEGACY_PASSWORDS[user.username];
  if (!legacyPassword) return false;
  if (!user.salt || !user.password_hash) return false;
  if (!verifyPassword(legacyPassword, user.salt, user.password_hash)) return false;

  const replacement = resolveLegacyRotationPassword(user.username);
  const replacementSalt = crypto.randomBytes(16).toString('hex');
  user.salt = replacementSalt;
  user.password_hash = hashPassword(replacement.password, replacementSalt);
  user.must_change_password = true;

  for (const [sessionId, session] of sessions.entries()) {
    if (session.username === user.username) sessions.delete(sessionId);
  }
  try {
    store.deleteAuthSessionsByUser(user.username);
  } catch {
    // não bloqueia
  }
  try {
    store.upsertAuthUser(user);
  } catch {
    // não bloqueia
  }

  if (replacement.fromEnv) {
    const envKey = user.username === 'admin' ? 'ADMIN_PASSWORD' : 'DEV_PASSWORD';
    console.warn(
      `[security] Senha padrão legada de @${user.username} invalidada. Use a senha de ${envKey} e troque no primeiro login. Sessões antigas revogadas.`
    );
  } else {
    console.warn(
      `[security] Senha padrão legada de @${user.username} invalidada. Nova senha temporária (troca obrigatória no 1º login): ${replacement.password}`
    );
  }
  return true;
}

export function persistStateNamespace(
  store: LocalSqliteBrainStore | undefined,
  namespace: string,
  value: unknown
): void {
  if (!store) return;
  try {
    store.saveStateNamespace(namespace, value);
  } catch {
    // Non-fatal fallback if database is closed during test teardown
  }
}

export function persistAllUsersAndProfiles(store: LocalSqliteBrainStore | undefined): void {
  if (!store) return;
  for (const [, user] of users.entries()) {
    try {
      store.upsertAuthUser(user);
    } catch {
      // não bloqueia
    }
  }
  persistStateNamespace(store, 'user_profiles', Array.from(userProfiles.entries()));
  persistStateNamespace(store, 'learning_progress', Array.from(learningProgress.entries()));
}

function restoreMapFromNamespace<T>(
  store: LocalSqliteBrainStore,
  namespace: string,
  target: Map<string, T>,
  validateValue?: (val: unknown) => boolean
): void {
  const entries = store.loadStateNamespace<Array<[string, T]>>(namespace);
  if (!Array.isArray(entries)) return;
  target.clear();
  for (const [k, v] of entries) {
    if (k && (validateValue ? validateValue(v) : Boolean(v))) {
      target.set(k, v);
    }
  }
}

function restoreArrayField(
  store: LocalSqliteBrainStore,
  state: Record<string, any>,
  namespace: string,
  field: string,
  requireNonEmpty = false
): void {
  const saved = store.loadStateNamespace<unknown[]>(namespace);
  if (Array.isArray(saved) && (!requireNonEmpty || saved.length > 0)) {
    state[field] = saved;
  }
}

function restoreMergedObjectField(
  store: LocalSqliteBrainStore,
  state: Record<string, any>,
  namespace: string,
  field: string
): void {
  const saved = store.loadStateNamespace<Record<string, unknown>>(namespace);
  if (saved && typeof saved === 'object') {
    state[field] = { ...state[field], ...saved };
  }
}

export function hydrateStateFromSqlite(
  store: LocalSqliteBrainStore,
  state: Record<string, any>,
  onLog: (level: 'INFO' | 'WARNING' | 'ERROR', source: string, message: string) => void
): void {
  bindActiveAuthStore(store);

  const seedAdminHash = users.get('admin')?.password_hash || '';

  const sqliteUsers = store.listAuthUsers();
  if (sqliteUsers.length > 0) {
    for (const row of sqliteUsers) {
      const credentials = store.getAuthUserCredentials(row.username);
      const storedSalt = credentials?.salt || row.salt || '';
      const storedHash = credentials?.password_hash || row.password_hash || '';
      const existing = users.get(row.username);
      // Bancos migrados podem trazer linhas de auth_users sem salt/hash. Aplicar
      // valores vazios deixaria a conta sem nenhuma senha válida, então mantemos a
      // credencial semeada em memória e reparamos o registro no upsert abaixo.
      const hasStoredCredentials = Boolean(storedSalt && storedHash);
      users.set(row.username, {
        ...row,
        salt: hasStoredCredentials ? storedSalt : existing?.salt || '',
        password_hash: hasStoredCredentials ? storedHash : existing?.password_hash || '',
        must_change_password: hasStoredCredentials
          ? row.must_change_password
          : existing?.must_change_password ?? true,
      });
      if (!hasStoredCredentials && (!existing?.salt || !existing?.password_hash)) {
        console.warn(
          `[security] Conta @${row.username} está sem credenciais no banco; o login por senha permanece bloqueado até uma redefinição.`
        );
      }
    }
  } else {
    const savedUsers = store.loadStateNamespace<Array<[string, UserAccount]>>('users');
    if (Array.isArray(savedUsers) && savedUsers.length > 0) {
      store.migrateUsersSnapshotIfNeeded(savedUsers);
      for (const [k, u] of savedUsers) {
        if (k && u?.username) users.set(k, u);
      }
    }
  }

  // Sem ADMIN_PASSWORD, a senha inicial gerada só é revelada uma vez, no boot em
  // que ela passa a valer (inclui o reparo de linhas sem credenciais acima).
  if (!String(process.env.ADMIN_PASSWORD || '').trim()) {
    const adminAfterRestore = users.get('admin');
    if (adminAfterRestore?.password_hash && adminAfterRestore.password_hash === seedAdminHash) {
      const initialAdminPassword = consumeInitialAdminPasswordOnce();
      if (initialAdminPassword) {
        console.warn(
          `[security] Senha inicial do admin (troca obrigatória no 1º login): ${initialAdminPassword}`
        );
      }
    }
  }

  // Instalações antigas podem manter as senhas iniciais conhecidas. Força a troca
  // antes de persistir o estado hidratado.
  for (const [, user] of users.entries()) {
    forceLegacyPasswordRotation(store, user);
  }

  for (const [, u] of users.entries()) {
    try {
      store.upsertAuthUser(u);
    } catch {
      // não bloqueia
    }
  }

  try {
    store.purgeExpiredAuthSessions();
    const activeSessions = store.listActiveAuthSessions();
    for (const s of activeSessions) {
      sessions.set(s.session_id, s);
    }
  } catch {
    // não bloqueia
  }

  try {
    const recovered = store.recoverInterruptedAgentRuns();
    if (recovered > 0) {
      onLog(
        'WARNING',
        'durable_runs',
        `${recovered} execução(ões) de agente interrompida(s) marcada(s) como recuperável(is) no boot.`
      );
    }
  } catch {
    // não bloqueia
  }

  const savedProfiles = store.loadStateNamespace<Array<[string, Record<string, any>]>>('user_profiles');
  if (Array.isArray(savedProfiles)) {
    for (const [k, p] of savedProfiles) {
      if (k && p) userProfiles.set(k, p);
    }
  }

  const savedLearning = store.loadStateNamespace<
    Array<[string, { completed_modules: string[]; updated_at: string }]>
  >('learning_progress');
  if (Array.isArray(savedLearning)) {
    for (const [k, l] of savedLearning) {
      if (k && l) learningProgress.set(k, l);
    }
  }

  store.migrateLegacyChatSessionsSnapshotIfNeeded();
  const savedTasks = store.listTaskRecords(250);
  if (savedTasks.length > 0) {
    state.tasksList = savedTasks;
  }

  const relationalSessions = store.listChatSessionsRelational(120);
  const chatSessionOwners: Map<string, string> =
    state.chatSessionOwners instanceof Map
      ? state.chatSessionOwners
      : (state.chatSessionOwners = new Map<string, string>());
  if (relationalSessions.length > 0) {
    state.chatSessions.clear();
    chatSessionOwners.clear();
    for (const row of relationalSessions) {
      const dbMsgs = store.getChatSessionMessagesRelational(row.id, 250);
      const firstUser = dbMsgs.find((m) => m.role === 'user')?.content || '';
      const sessionTasks = savedTasks.filter((t) => String(t.session_id || '') === row.id);
      state.chatSessions.set(row.id, {
        session_id: row.id,
        title: row.title,
        first_prompt: firstUser,
        first_intent: row.mode || 'standard',
        last_activity: row.updated_at || row.created_at,
        messages: dbMsgs.map((m, idx) => ({
          id: idx + 1,
          session_id: row.id,
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
          created_at: m.created_at,
        })),
        tasks: sessionTasks,
      });
      chatSessionOwners.set(row.id, normalizeOwnerUserId(row.user_id));
    }
  } else {
    // Sessões semeadas em memória (sem linha no SQLite) são legado do admin local.
    for (const sessionId of state.chatSessions.keys()) {
      if (!chatSessionOwners.has(sessionId)) {
        chatSessionOwners.set(sessionId, LEGACY_OWNER_USER_ID);
      }
    }
  }

  const arrayMappings: Array<[string, string, boolean?]> = [
    ['skills_list', 'skillsList', true],
    ['knowledge_docs', 'knowledgeDocs'],
    ['brain_memories', 'brainMemories'],
    ['saved_workflows', 'savedWorkflows'],
    ['workflow_runs', 'workflowRuns'],
    ['workspace_projects', 'workspaceProjects'],
    ['ide_files', 'ideFiles'],
    ['ide_checkpoints', 'ideCheckpoints'],
    ['approvals', 'approvals'],
    ['permissions_matrix', 'permissionsMatrix', true],
    ['sentinel_incidents', 'sentinelIncidents'],
    ['telemetry_records', 'telemetryRecords'],
    ['integration_connectors', 'integrationConnectors', true],
    ['context_sets', 'contextSets'],
    ['mock_endpoints', 'mockEndpoints'],
    ['agents_list', 'agentsList', true],
  ];
  for (const [namespace, field, nonEmpty] of arrayMappings) {
    restoreArrayField(store, state, namespace, field, Boolean(nonEmpty));
  }

  // Rotas de modelo são por dono; entradas antigas sem dono vão para o admin
  // local uma única vez (normalização idempotente, sem cópia para terceiros).
  restoreArrayField(store, state, 'agent_routes', 'agentRoutes');
  if (Array.isArray(state.agentRoutes)) {
    state.agentRoutes = normalizePersistedAgentRoutes(
      state.agentRoutes as Array<Record<string, unknown>>
    );
  }

  restoreMapFromNamespace(store, 'project_memories', state.projectMemories, Array.isArray);
  // Memórias de agente: chave composta (dono, papel). Entradas legadas só de
  // papel são atribuídas ao admin local de forma idempotente.
  const persistedAgentMemories = store.loadStateNamespace<unknown>('agent_memories');
  if (Array.isArray(persistedAgentMemories)) {
    state.agentMemories.clear();
    for (const [key, value] of normalizePersistedAgentMemoryEntries(persistedAgentMemories)) {
      state.agentMemories.set(key, value);
    }
  }
  restoreMapFromNamespace(store, 'agent_versions', state.agentVersions, Array.isArray);

  restoreMergedObjectField(store, state, 'push_bridge_config', 'pushBridgeConfig');
  restoreMergedObjectField(store, state, 'local_security', 'localSecurity');
  restoreMergedObjectField(store, state, 'webhooks_config', 'webhooksConfig');
  restoreMergedObjectField(store, state, 'performance_mode', 'performanceModeState');

  const savedQuotas = store.loadStateNamespace<Record<string, any>>('token_quota_buckets');
  hydrateQuotaBucketsSnapshot(savedQuotas);
  bindQuotaPersistCallback((snap) => persistStateNamespace(store, 'token_quota_buckets', snap));

  const savedSecurityFlags = store.loadStateNamespace<Record<string, unknown>>('security_flags');
  if (savedSecurityFlags) {
    for (const key of [
      'networkIsolated',
      'killSwitchActive',
      'vaultLocked',
      'piiShieldEnabled',
      'onboardingCompleted',
      'brainAutoDistill',
    ]) {
      if (typeof savedSecurityFlags[key] === 'boolean') {
        state[key] = savedSecurityFlags[key];
      }
    }
    if (Array.isArray(savedSecurityFlags.quarantinedAgents)) {
      state.quarantinedAgents = savedSecurityFlags.quarantinedAgents;
    }
  }
}
