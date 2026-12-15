import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import {
  UserAccount,
  SessionRecord,
  users,
  sessions,
  userProfiles,
  learningProgress,
  VALID_ADMIN_TOKENS,
  isAdminTokenValid,
  validateBootstrapToken,
  consumeBootstrapToken,
  isBootstrapRequestFromLoopback,
  nowIso,
  hashPassword,
  verifyPassword,
  makeAccount,
  permissionsForRole,
  getSessionFromReq,
  clearSessionCookie,
  createSessionForUser,
  requireAuth,
  persistAllUsersAndProfiles,
  serverState,
} from '../state/serverState.ts';
import { isBootstrapAdminUser } from '../security/serverHardening.ts';
import { serverRateLimit, RATE_LIMITS, getClientIp } from '../security/rateLimiter.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { persistStateNamespace } from '../state/statePersistence.ts';
import { getDeploymentMode } from '../state/deploymentMode.ts';

export interface AuthRouterDeps {
  store?: LocalSqliteBrainStore;
}

export function createAuthRouter(deps?: AuthRouterDeps): Router {
  const router = express.Router();
  const store = deps?.store;

  // --- AUTH ---
  // Modo de implantação (público, somente leitura) para a UI decidir o que
  // mostrar: no modo local o caminho principal é "Entrar no modo local"; no
  // modo servidor permanecem contas/RBAC. `local_login_available` reflete
  // apenas a origem loopback, a mesma exigência de POST /auth/local.
  router.get('/auth/mode', (req: Request, res: Response) => {
    res.json({
      mode: getDeploymentMode(),
      local_login_available: isBootstrapRequestFromLoopback(req),
    });
  });

  router.get('/auth/me', (req: Request, res: Response) => {
    const session = getSessionFromReq(req);
    if (!session) {
      res.status(401).json({ detail: 'Não autenticado.' });
      return;
    }
    const user = users.get(session.username);
    if (!user || !user.is_active) {
      sessions.delete(session.session_id);
      res.status(401).json({ detail: 'Conta inativa.' });
      return;
    }
    res.json({
      user_id: user.username,
      subject_id: user.username,
      username: user.username,
      display_name: user.display_name,
      role: user.role,
      kind: session.kind,
      permissions: permissionsForRole(user.role),
      must_change_password: user.must_change_password,
    });
  });

  router.post('/auth/password-login', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/login', clientIp, RATE_LIMITS.authLogin.limit, RATE_LIMITS.authLogin.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Muitas tentativas de login. Tente novamente em ${Math.ceil(rl.retryAfterMs / 1000)}s.` });
      return;
    }
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = users.get(username);
    const credUser = store?.getAuthUserCredentials(username);
    const salt = credUser?.salt || user?.salt || '';
    const passwordHash = credUser?.password_hash || user?.password_hash || '';
    if (!user || !user.is_active || !verifyPassword(password, salt, passwordHash)) {
      res.status(401).json({ detail: 'Utilizador ou palavra-passe inválidos.' });
      return;
    }
    const record = createSessionForUser(req, res, user, store);
    res.json({
      status: 'authenticated',
      user_id: user.username,
      role: user.role,
      display_name: user.display_name,
      session_token: record.session_id,
    });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/login', clientIp, RATE_LIMITS.authLogin.limit, RATE_LIMITS.authLogin.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Muitas tentativas de login. Tente novamente em ${Math.ceil(rl.retryAfterMs / 1000)}s.` });
      return;
    }
    const token = String(req.body?.token || '').trim();
    if (VALID_ADMIN_TOKENS.size === 0) {
      res.status(503).json({
        code: 'admin_token_disabled',
        detail:
          'Login por token de administrador desativado: configure calmon_ADMIN_TOKEN para habilitar.',
      });
      return;
    }
    if (!isAdminTokenValid(token)) {
      res.status(401).json({ detail: 'Token de administrador inválido.' });
      return;
    }
    const admin = users.get('admin')!;
    const record = createSessionForUser(req, res, admin, store);
    res.json({
      status: 'authenticated',
      user_id: admin.username,
      role: admin.role,
      session_token: record.session_id,
    });
  });

  router.post('/auth/bootstrap/exchange', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/bootstrap', clientIp, RATE_LIMITS.authPassword.limit, RATE_LIMITS.authPassword.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Muitas tentativas de bootstrap. Tente novamente em ${Math.ceil(rl.retryAfterMs / 1000)}s.` });
      return;
    }
    const token = String(req.body?.token || '').trim();
    const validation = validateBootstrapToken(token);
    if (!validation.ok) {
      if (validation.reason === 'disabled') {
        res.status(503).json({
          code: 'bootstrap_token_disabled',
          detail: 'Bootstrap desativado: nenhum token configurado ou gerado.',
        });
        return;
      }
      const detail =
        validation.reason === 'expired'
          ? 'Token inicial expirado.'
          : validation.reason === 'used'
            ? 'Token inicial já utilizado.'
            : 'Token inicial inválido ou expirado.';
      res.status(401).json({ code: 'bootstrap_token_invalid', detail });
      return;
    }
    if (validation.source === 'generated' && !isBootstrapRequestFromLoopback(req)) {
      res.status(403).json({
        code: 'bootstrap_loopback_required',
        detail:
          'O token inicial gerado automaticamente só pode ser usado a partir de loopback (127.0.0.1/::1).',
      });
      return;
    }
    const consumed = consumeBootstrapToken(token);
    if (!consumed.ok) {
      res.status(401).json({
        code: 'bootstrap_token_invalid',
        detail: 'Token inicial inválido, expirado ou já utilizado.',
      });
      return;
    }
    const admin = users.get('admin')!;
    const record = createSessionForUser(req, res, admin, store);
    res.json({
      status: 'authenticated',
      user_id: admin.username,
      role: admin.role,
      session_token: record.session_id,
    });
  });

  // Acesso local sem login/senha (apenas loopback). Usado pelo modo local do app.
  router.post('/auth/local', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/local', clientIp, RATE_LIMITS.authLogin.limit, RATE_LIMITS.authLogin.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Muitas tentativas. Tente novamente em ${Math.ceil(rl.retryAfterMs / 1000)}s.` });
      return;
    }
    if (!isBootstrapRequestFromLoopback(req)) {
      res.status(403).json({ detail: 'Acesso local disponível apenas em localhost.' });
      return;
    }
    // Segurança local opcional: quando habilitada, o auto-login local é bloqueado
    // e o desbloqueio passa a ser feito via /auth/local-security/unlock.
    if (serverState.localSecurity?.enabled) {
      res.status(403).json({ code: 'local_security_enabled', detail: 'Segurança local habilitada. Use o desbloqueio.' });
      return;
    }
    const admin = users.get('admin');
    if (!admin || !admin.is_active) {
      res.status(503).json({ detail: 'Conta local indisponível.' });
      return;
    }
    const record = createSessionForUser(req, res, admin, store);
    res.json({
      status: 'authenticated',
      user_id: admin.username,
      role: admin.role,
      session_token: record.session_id,
    });
  });

  // Safe public profile selector cards (no credentials or PII exposed)
  router.get('/auth/profiles', (_req: Request, res: Response) => {
    const seen = new Set<string>();
    const cards = Array.from(users.values())
      .filter((u) => u.is_active && !u.username.startsWith('fb_'))
      .map((u) => {
        const prof = userProfiles.get(u.username);
        return {
          username: u.username,
          display_name: prof?.displayName || u.display_name,
          assistant_name: prof?.assistantName || 'Calmon IA',
          experience_mode: prof?.experienceMode === 'simple' ? 'simple' : 'engineering',
          role: u.role,
          avatar_icon: prof?.avatarIcon || u.display_name.slice(0, 1).toUpperCase(),
        };
      })
      // Contas de teste/household podem compartilhar o mesmo nome de exibição.
      // O seletor "Quem está usando?" fica ilegível com cards duplicados, então
      // mantemos apenas o primeiro card por nome + perfil de acesso.
      .filter((card) => {
        const key = `${String(card.display_name || '').trim().toLowerCase()}::${card.role}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    res.json({ profiles: cards });
  });

  // Simplified household / personal account registration (starts in Simple Mode with custom assistant name)
  router.post('/auth/register-personal', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/register', clientIp, RATE_LIMITS.authRegister.limit, RATE_LIMITS.authRegister.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Limite de registros atingido. Tente novamente em ${Math.ceil(rl.retryAfterMs / 60_000)} minuto(s).` });
      return;
    }
    const rawUsername = String(req.body?.username || '').trim().toLowerCase();
    const display_name = String(req.body?.display_name || '').trim();
    const password = String(req.body?.password || '');
    const assistant_name = String(req.body?.assistant_name || 'Calmon IA').trim().slice(0, 40) || 'Calmon IA';
    const experience_mode = req.body?.experience_mode === 'engineering' ? 'engineering' : 'simple';

    if (!/^[a-z0-9._-]{3,32}$/.test(rawUsername)) {
      res.status(400).json({ detail: 'Use entre 3 e 32 caracteres no utilizador (letras, números, ponto ou traço).' });
      return;
    }
    if (display_name.length < 2 || display_name.length > 80) {
      res.status(400).json({ detail: 'Informe o seu nome (entre 2 e 80 caracteres).' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ detail: 'Escolha uma senha com pelo menos 8 caracteres.' });
      return;
    }
    if (users.has(rawUsername)) {
      res.status(409).json({ detail: `O utilizador @${rawUsername} já existe. Escolha outro ou faça login.` });
      return;
    }

    const account = makeAccount(rawUsername, display_name, password, 'developer', false);
    users.set(rawUsername, account);
    userProfiles.set(rawUsername, {
      displayName: display_name,
      avatarIcon: Array.from(display_name)[0]?.toUpperCase() || 'U',
      developerRole: experience_mode === 'simple' ? 'Uso Pessoal & Estudos' : 'Engenharia & IA',
      seniorityLevel: experience_mode === 'simple' ? 'junior' : 'senior',
      responseStyle: experience_mode === 'simple' ? 'educational' : 'detailed',
      customInstructions: experience_mode === 'simple'
        ? 'Responda em português claro, acolhedor e sem jargões técnicos desnecessários.'
        : 'Priorize respostas técnicas claras e organizadas.',
      assistantName: assistant_name,
      assistantGreeting: '',
      experienceMode: experience_mode,
    });

    const record = createSessionForUser(req, res, account, store);
    persistAllUsersAndProfiles(store);
    res.status(201).json({
      status: 'authenticated',
      user_id: account.username,
      role: account.role,
      display_name: account.display_name,
      assistant_name,
      experience_mode,
      session_token: record.session_id,
    });
  });

  // Firebase Auth bridge desabilitado enquanto verificação server-side via firebase-admin não estiver configurada
  router.post('/auth/firebase-session', (_req: Request, res: Response) => {
    res.status(501).json({
      detail:
        'Autenticação Firebase desabilitada: verificação server-side de ID token (firebase-admin verifyIdToken) não está configurada.',
      code: 'firebase_auth_disabled',
    });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const session = getSessionFromReq(req);
    if (session) {
      sessions.delete(session.session_id);
      try { store?.deleteAuthSession(session.session_id); } catch { /* não bloqueia */ }
    }
    clearSessionCookie(req, res);
    res.json({ status: 'logged_out' });
  });

  router.post('/auth/change-password', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { calmonUser: UserAccount }).calmonUser;
    const currentPassword = String(
      req.body?.current_password || req.body?.currentPassword || req.body?.old_password || ''
    );
    const newPassword = String(req.body?.new_password || req.body?.password || '');
    if (newPassword.length < 12) {
      res.status(400).json({ detail: 'A nova palavra-passe deve ter pelo menos 12 caracteres.' });
      return;
    }
    if (!currentPassword) {
      res.status(400).json({
        code: 'current_password_required',
        detail: 'Informe a palavra-passe atual para confirmar a troca.',
      });
      return;
    }
    const credUser = store?.getAuthUserCredentials(user.username);
    const salt = credUser?.salt || user.salt;
    const passwordHash = credUser?.password_hash || user.password_hash;
    if (!salt || !passwordHash || !verifyPassword(currentPassword, salt, passwordHash)) {
      res.status(401).json({
        code: 'invalid_current_password',
        detail: 'Palavra-passe atual inválida.',
      });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({
        code: 'password_unchanged',
        detail: 'A nova palavra-passe deve ser diferente da atual.',
      });
      return;
    }
    const newSalt = crypto.randomBytes(16).toString('hex');
    user.salt = newSalt;
    user.password_hash = hashPassword(newPassword, newSalt);
    user.must_change_password = false;
    persistAllUsersAndProfiles(store);
    // Trocar a palavra-passe invalida qualquer outra sessão do mesmo utilizador
    // (token roubado deixa de funcionar) mantendo apenas a sessão que fez a troca.
    const currentSessionId = (req as Request & { calmonSession?: SessionRecord }).calmonSession?.session_id;
    for (const [sid, record] of sessions.entries()) {
      if (record.username === user.username && sid !== currentSessionId) {
        sessions.delete(sid);
      }
    }
    try {
      store?.deleteAuthSessionsByUser(user.username, currentSessionId);
    } catch {
      // Persistência best-effort; memória já foi limpa.
    }
    res.json({ status: 'updated' });
  });

  router.get('/auth/users', requireAuth, (req: Request, res: Response) => {
    const session = (req as Request & { calmonSession: SessionRecord }).calmonSession;
    if (session.role !== 'admin') {
      res.status(403).json({ detail: 'Apenas administradores podem gerir contas.' });
      return;
    }
    const list = Array.from(users.values()).map((u) => ({
      username: u.username,
      display_name: u.display_name,
      role: u.role,
      is_active: u.is_active,
      created_at: u.created_at,
    }));
    res.json({ users: list });
  });

  router.post('/auth/users', requireAuth, (req: Request, res: Response) => {
    const session = (req as Request & { calmonSession: SessionRecord }).calmonSession;
    if (session.role !== 'admin') {
      res.status(403).json({ detail: 'Apenas administradores podem criar contas.' });
      return;
    }
    const username = String(req.body?.username || '').trim().toLowerCase();
    const display_name = String(req.body?.display_name || '').trim();
    const password = String(req.body?.password || '');
    const role = (req.body?.role || 'developer') as 'admin' | 'developer' | 'auditor';
    if (!username || !display_name || password.length < 12) {
      res.status(400).json({ detail: 'Preencha utilizador, nome apresentado e senha (mínimo 12 caracteres).' });
      return;
    }
    if (users.has(username)) {
      res.status(409).json({ detail: `O utilizador @${username} já existe.` });
      return;
    }
    users.set(username, makeAccount(username, display_name, password, role, false));
    persistAllUsersAndProfiles(store);
    res.status(201).json({ status: 'created', username });
  });

  router.put('/auth/users/:username/password', requireAuth, (req: Request, res: Response) => {
    const session = (req as Request & { calmonSession: SessionRecord }).calmonSession;
    if (session.role !== 'admin') {
      res.status(403).json({ detail: 'Apenas administradores podem redefinir senhas.' });
      return;
    }
    const target = users.get(String(req.params.username || '').toLowerCase());
    const password = String(req.body?.password || '');
    if (!target) {
      res.status(404).json({ detail: 'Utilizador não encontrado.' });
      return;
    }
    if (password.length < 12) {
      res.status(400).json({ detail: 'A palavra-passe precisa de pelo menos 12 caracteres.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.password_hash = hashPassword(password, salt);
    for (const [sid, sess] of sessions.entries()) {
      if (sess.username === target.username && sid !== session.session_id) {
        sessions.delete(sid);
      }
    }
    try { store?.deleteAuthSessionsByUser(target.username, session.session_id); } catch { /* não bloqueia */ }
    persistAllUsersAndProfiles(store);
    res.json({ status: 'password_updated' });
  });

  router.patch('/auth/users/:username/status', requireAuth, (req: Request, res: Response) => {
    const session = (req as Request & { calmonSession: SessionRecord }).calmonSession;
    if (session.role !== 'admin') {
      res.status(403).json({ detail: 'Apenas administradores podem alterar estados de contas.' });
      return;
    }
    const target = users.get(String(req.params.username || '').toLowerCase());
    if (!target) {
      res.status(404).json({ detail: 'Utilizador não encontrado.' });
      return;
    }
    if (target.username === session.username) {
      res.status(400).json({ detail: 'Não é possível desativar a própria conta ativa.' });
      return;
    }
    target.is_active = Boolean(req.body?.is_active);
    persistAllUsersAndProfiles(store);
    res.json({ status: 'updated', is_active: target.is_active });
  });

  router.post('/mobile/pair', requireAuth, (req: Request, res: Response) => {
    const device_name = String(req.body?.device_name || 'Meu Android').trim();
    const device_token = `jrv_dev_${crypto.randomBytes(20).toString('hex')}`;
    const origin = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers.host}`;
    res.json({
      device_name,
      device_token,
      server_url: origin,
      pairing_payload: JSON.stringify({
        hub: 'calmon-hub',
        v: '3.0.1',
        url: origin,
        token: device_token,
        device_name,
      }),
    });
  });

  // --- SEGURANÇA LOCAL OPCIONAL (ONDA 6) ---
  router.get('/auth/local-security', (req: Request, res: Response) => {
    // Disponível antes do login apenas em loopback, para a tela de desbloqueio.
    if (!isBootstrapRequestFromLoopback(req)) {
      res.status(403).json({ detail: 'Disponível apenas em localhost.' });
      return;
    }
    const ls = (serverState as any).localSecurity || { enabled: false, method: 'none' };
    res.json({
      enabled: Boolean(ls.enabled),
      method: ls.method || 'none',
      hasCredential:
        ls.method === 'password'
          ? Boolean(ls.passwordHash)
          : Boolean(ls.webauthnCredentialId || ls.passwordHash),
      credentialId: ls.webauthnCredentialId || null,
      hasPasswordFallback: Boolean(ls.passwordHash),
    });
  });

  router.get('/auth/local-security/challenge', (req: Request, res: Response) => {
    if (!isBootstrapRequestFromLoopback(req)) {
      res.status(403).json({ detail: 'Disponível apenas em localhost.' });
      return;
    }
    const challenge = crypto.randomBytes(32).toString('base64url');
    const ls = (serverState as any).localSecurity;
    ls.challenge = challenge;
    ls.challengeExpiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    res.json({ challenge });
  });

  router.post('/auth/local-security/setup', requireAuth, (req: Request, res: Response) => {
    const session = (req as Request & { calmonSession: SessionRecord }).calmonSession;
    if (session.role !== 'admin') {
      res.status(403).json({ detail: 'Apenas administradores podem configurar a segurança local.' });
      return;
    }
    const method = String(req.body?.method || 'none');
    const ls = (serverState as any).localSecurity;
    if (method === 'none') {
      ls.enabled = false;
      ls.method = 'none';
      ls.passwordSalt = undefined;
      ls.passwordHash = undefined;
      ls.webauthnCredentialId = undefined;
      ls.webauthnPublicKey = undefined;
      persistStateNamespace(store, 'local_security', ls);
      res.json({ status: 'disabled' });
      return;
    }
    if (method === 'password') {
      const password = String(req.body?.password || '');
      if (password.length < 4) {
        res.status(400).json({ detail: 'A senha/PIN deve ter pelo menos 4 caracteres.' });
        return;
      }
      const salt = crypto.randomBytes(16).toString('hex');
      ls.enabled = true;
      ls.method = 'password';
      ls.passwordSalt = salt;
      ls.passwordHash = hashPassword(password, salt);
      ls.webauthnCredentialId = undefined;
      ls.webauthnPublicKey = undefined;
      persistStateNamespace(store, 'local_security', ls);
      res.json({ status: 'enabled', method: 'password' });
      return;
    }
    if (method === 'biometric' || method === 'face') {
      const credentialId = String(req.body?.credentialId || '').trim();
      if (!credentialId) {
        res.status(400).json({ detail: 'Credencial biométrica/facial obrigatória.' });
        return;
      }
      ls.enabled = true;
      ls.method = method;
      ls.webauthnCredentialId = credentialId;
      ls.webauthnPublicKey = String(req.body?.publicKey || '');
      // Senha de fallback opcional para desbloqueio quando a biometria falhar.
      const fallbackPassword = String(req.body?.password || '');
      if (fallbackPassword) {
        if (fallbackPassword.length < 4) {
          res.status(400).json({ detail: 'A senha de fallback deve ter pelo menos 4 caracteres.' });
          return;
        }
        const salt = crypto.randomBytes(16).toString('hex');
        ls.passwordSalt = salt;
        ls.passwordHash = hashPassword(fallbackPassword, salt);
      } else {
        ls.passwordSalt = undefined;
        ls.passwordHash = undefined;
      }
      persistStateNamespace(store, 'local_security', ls);
      res.json({ status: 'enabled', method });
      return;
    }
    res.status(400).json({ detail: 'Método de segurança inválido.' });
  });

  router.post('/auth/local-security/unlock', (req: Request, res: Response) => {
    const clientIp = getClientIp(req as unknown as Parameters<typeof getClientIp>[0]);
    const rl = serverRateLimit('auth/local', clientIp, RATE_LIMITS.authLogin.limit, RATE_LIMITS.authLogin.windowMs);
    if (!rl.allowed) {
      res.status(429).json({ detail: `Muitas tentativas. Tente novamente em ${Math.ceil(rl.retryAfterMs / 1000)}s.` });
      return;
    }
    if (!isBootstrapRequestFromLoopback(req)) {
      res.status(403).json({ detail: 'Desbloqueio disponível apenas em localhost.' });
      return;
    }
    const ls = (serverState as any).localSecurity;
    if (!ls?.enabled) {
      res.status(400).json({ detail: 'Segurança local não está habilitada.' });
      return;
    }
    const password = String(req.body?.password || '');
    const credentialId = String(req.body?.credentialId || '').trim();
    if (password && !ls.passwordHash) {
      res.status(400).json({ detail: 'Fallback por senha não configurado.' });
      return;
    }
    const challenge = String(req.body?.challenge || '');
    // Fallback por senha: disponível sempre que houver hash armazenado,
    // inclusive para métodos biométrico/facial.
    if (password && ls.passwordHash) {
      if (!ls.passwordSalt || !verifyPassword(password, ls.passwordSalt, ls.passwordHash)) {
        res.status(401).json({ detail: 'Senha/PIN inválido.' });
        return;
      }
    } else if (ls.method === 'password') {
      if (!password) {
        res.status(400).json({ detail: 'Senha/PIN obrigatório.' });
        return;
      }
      if (!ls.passwordSalt || !ls.passwordHash || !verifyPassword(password, ls.passwordSalt, ls.passwordHash)) {
        res.status(401).json({ detail: 'Senha/PIN inválido.' });
        return;
      }
    } else {
      // biometric / face: valida credentialId + challenge (best-effort, sem verificação criptográfica completa).
      if (!credentialId || credentialId !== ls.webauthnCredentialId) {
        res.status(401).json({ detail: 'Credencial biométrica não reconhecida.' });
        return;
      }
      if (!ls.challenge || challenge !== ls.challenge) {
        res.status(401).json({ detail: 'Desafio de segurança inválido ou expirado.' });
        return;
      }
      if (ls.challengeExpiresAt && new Date(ls.challengeExpiresAt).getTime() < Date.now()) {
        res.status(401).json({ detail: 'Desafio de segurança expirado.' });
        return;
      }
      ls.challenge = undefined;
      ls.challengeExpiresAt = undefined;
    }
    const admin = users.get('admin');
    if (!admin || !admin.is_active) {
      res.status(503).json({ detail: 'Conta local indisponível.' });
      return;
    }
    const record = createSessionForUser(req, res, admin, store);
    res.json({
      status: 'unlocked',
      user_id: admin.username,
      role: admin.role,
      session_token: record.session_id,
    });
  });

  // --- PROFILE & LEARNING ---
  router.get('/user/profile', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { calmonUser: UserAccount }).calmonUser;
    const stored = userProfiles.get(user.username) || {
      displayName: user.display_name,
      avatarIcon: user.display_name.slice(0, 1).toUpperCase(),
      developerRole: user.role === 'admin' ? 'Administrador' : 'Uso Pessoal & Estudos',
      seniorityLevel: 'senior',
      responseStyle: 'detailed',
      customInstructions: '',
      assistantName: 'Calmon IA',
      assistantGreeting: '',
      experienceMode: user.role === 'admin' ? 'engineering' : 'simple',
    };
    res.json(stored);
  });

  router.post('/user/profile', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { calmonUser: UserAccount }).calmonUser;
    const prev = userProfiles.get(user.username) || {};
    const merged = {
      ...prev,
      ...req.body,
      assistantName: String(req.body?.assistantName || prev.assistantName || 'Calmon IA').trim().slice(0, 40) || 'Calmon IA',
      experienceMode: req.body?.experienceMode === 'simple' ? 'simple' : 'engineering',
    };
    userProfiles.set(user.username, merged);
    if (typeof req.body?.displayName === 'string' && req.body.displayName.trim()) {
      user.display_name = req.body.displayName.trim().slice(0, 80);
    }
    persistAllUsersAndProfiles(store);
    res.json({ status: 'saved', profile: merged });
  });

  router.get('/learning/progress', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { calmonUser: UserAccount }).calmonUser;
    res.json(learningProgress.get(user.username) || { completed_modules: [], updated_at: nowIso() });
  });

  router.post('/learning/progress', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { calmonUser: UserAccount }).calmonUser;
    const next = {
      completed_modules: Array.isArray(req.body?.completed_modules) ? req.body.completed_modules : [],
      updated_at: nowIso(),
    };
    learningProgress.set(user.username, next);
    persistAllUsersAndProfiles(store);
    res.json(next);
  });

  return router;
}
