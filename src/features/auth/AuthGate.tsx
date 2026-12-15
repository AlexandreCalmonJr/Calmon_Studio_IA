import React, { useEffect, useRef, useState } from 'react';
import { PT_BR } from '../../i18n/pt-BR';
import { subscribeAppEvent } from '../../shared/state/appBus';
import { useFocusTrap } from '../../shared/common/useFocusTrap';
import { X, ShieldCheck, Smartphone, Users } from 'lucide-react';
import { clearActiveAccountScope, setActiveAccountScope } from '../../services/security/accountScope';
import { apiFetch, clearClientSessionToken, setClientSessionToken } from '../../services/chat/sessionTransport';
import { Button } from '../../components/ui';
import { getUserRoleLabel } from '../../types';
import { authStyles as styles } from './authStyles';
import {
  AuthLoginScreen,
  normalizeDeploymentMode,
  type AuthDeploymentMode,
} from './AuthLoginScreen';

interface AuthGateProps {
  children: React.ReactNode;
}
interface SessionInfo {
  subject_id?: string;
  user_id?: string;
  role?: string;
}
interface UserRecord {
  username: string;
  display_name: string;
  role: 'admin' | 'developer' | 'auditor';
  is_active: boolean;
  created_at: string;
}

export const AuthGate: React.FC<AuthGateProps> = ({ children }) => {
  const [status, setStatus] = useState<'checking' | 'locked' | 'anonymous' | 'authenticated'>('checking');
  const [localSecurity, setLocalSecurity] = useState<{ enabled: boolean; method: string; hasCredential: boolean; credentialId: string | null; hasPasswordFallback: boolean } | null>(null);
  // Modo de implantação (ADR-016): local é o padrão; server mantém contas/RBAC.
  const [deploymentMode, setDeploymentMode] = useState<AuthDeploymentMode>('local');
  const [localLoginAvailable, setLocalLoginAvailable] = useState<boolean | null>(null);
  const deploymentModeRef = useRef<AuthDeploymentMode>('local');
  const [busy, setBusy] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');

  // Active session & modals
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [newUser, setNewUser] = useState({
    username: '',
    display_name: '',
    password: '',
    role: 'developer' as 'admin' | 'developer' | 'auditor',
  });
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessMessage, setAccessMessage] = useState('');
  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [deviceName, setDeviceName] = useState('Meu Android');
  const [deviceToken, setDeviceToken] = useState('');
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const deviceDialogRef = useRef<HTMLElement>(null);
  const accessDialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    deploymentModeRef.current = deploymentMode;
  }, [deploymentMode]);

  useFocusTrap({
    isOpen: deviceOpen && (session?.role === 'admin' || session?.role === 'developer'),
    containerRef: deviceDialogRef,
    onClose: () => {
      setDeviceOpen(false);
      setDeviceToken('');
      setQrDataUrl('');
      setDeviceError('');
    },
    lockBodyScroll: true,
  });

  useFocusTrap({
    isOpen: accessOpen && session?.role === 'admin',
    containerRef: accessDialogRef,
    onClose: () => setAccessOpen(false),
    lockBodyScroll: true,
  });

  const verifySession = async (): Promise<boolean> => {
    try {
      const response = await apiFetch('/api/v1/auth/me', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        clearClientSessionToken();
        clearActiveAccountScope();
        setStatus('anonymous');
        setSession(null);
        return false;
      }
      const nextSession = (await response.json()) as SessionInfo;
      const accountId = nextSession.user_id || nextSession.subject_id;
      if (!accountId) throw new Error('A sessão não identificou a conta autenticada.');
      setActiveAccountScope(accountId);
      setSession(nextSession);
      setStatus('authenticated');
      return true;
    } catch {
      clearClientSessionToken();
      clearActiveAccountScope();
      setStatus('anonymous');
      setSession(null);
      return false;
    }
  };

  useEffect(() => {
    const bootstrapLocal = async () => {
      try {
        const modeRes = await apiFetch('/api/v1/auth/mode', { credentials: 'include' });
        if (modeRes.ok) {
          const payload = await modeRes.json().catch(() => ({}));
          setDeploymentMode(normalizeDeploymentMode(payload?.mode));
          setLocalLoginAvailable(Boolean(payload?.local_login_available));
        }
      } catch {
        // Sem resposta do modo: assume local (padrão do produto); /auth/local
        // continua sendo a autoridade final sobre loopback.
      }
      try {
        const secRes = await apiFetch('/api/v1/auth/local-security', { credentials: 'include' });
        if (secRes.ok) {
          const sec = await secRes.json();
          setLocalSecurity(sec);
          if (sec?.enabled) {
            setStatus('locked');
            return;
          }
        }
      } catch {
        // ignora; segue fluxo padrão
      }
      // Reaproveita a sessão já existente antes de mostrar o login: evita
      // novas sessões a cada abertura e o estouro do rate limit (10/min).
      if (await verifySession()) return;
      // Sem sessão válida: a tela de login decide o caminho. No modo local o
      // botão principal chama /auth/local; não existe sessão anônima.
    };
    void bootstrapLocal();
  }, []);

  useEffect(() => {
    const handleOpenAndroid = () => {
      setDeviceOpen(true);
      setDeviceToken('');
      setDeviceError('');
    };
    const handleOpenAccess = () => {
      // Gestão de usuários/contas só existe no modo servidor (ADR-016).
      if (deploymentModeRef.current === 'local') return;
      setAccessOpen(true);
    };
    const handleLogout = () => {
      void logout();
    };
    const unsubAndroid = subscribeAppEvent('calmon:open-android-pairing', handleOpenAndroid);
    const unsubAccess = subscribeAppEvent('calmon:open-access-management', handleOpenAccess);
    window.addEventListener('calmon:logout', handleLogout);
    return () => {
      unsubAndroid();
      unsubAccess();
      window.removeEventListener('calmon:logout', handleLogout);
    };
  }, []);

  const logout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' });
      const { signOutFirebase } = await import('../../services/security/firebase');
      await signOutFirebase().catch(() => {});
    } finally {
      clearClientSessionToken();
      clearActiveAccountScope();
      setSession(null);
      setStatus('anonymous');
    }
  };

  const loadUsers = async () => {
    const response = await apiFetch('/api/v1/auth/users', { credentials: 'include' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || PT_BR.auth.usersLoadError);
    setUsers(payload.users || []);
  };

  useEffect(() => {
    if (accessOpen && session?.role === 'admin' && deploymentMode === 'server') {
      void loadUsers().catch((cause) => setAccessMessage(cause.message));
    }
  }, [accessOpen, session?.role, deploymentMode]);

  const createUser = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAccessBusy(true);
    setAccessMessage('');
    try {
      const response = await apiFetch('/api/v1/auth/users', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newUser),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível criar a conta.');
      setNewUser({ username: '', display_name: '', password: '', role: 'developer' });
      setAccessMessage(PT_BR.auth.accountCreated);
      await loadUsers();
    } catch (cause) {
      setAccessMessage(cause instanceof Error ? cause.message : 'Erro ao criar conta.');
    } finally {
      setAccessBusy(false);
    }
  };

  const resetUserPassword = (user: UserRecord) => {
    setResetTarget(user.username);
    setResetPassword('');
    setAccessMessage('');
  };

  const submitPasswordReset = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resetTarget || resetPassword.length < 12) {
      setAccessMessage(PT_BR.auth.passwordMinLength);
      return;
    }
    setAccessBusy(true);
    setAccessMessage('');
    try {
      const response = await apiFetch(`/api/v1/auth/users/${encodeURIComponent(resetTarget)}/password`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: resetPassword }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || PT_BR.auth.passwordResetError);
      setAccessMessage(PT_BR.auth.passwordResetSuccess(resetTarget));
      setResetTarget(null);
      setResetPassword('');
    } catch (cause) {
      setAccessMessage(cause instanceof Error ? cause.message : PT_BR.auth.passwordResetGenericError);
    } finally {
      setAccessBusy(false);
    }
  };

  const pairOwnDevice = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDeviceBusy(true);
    setDeviceError('');
    try {
      const response = await apiFetch('/api/v1/mobile/pair', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ device_name: deviceName.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível emparelhar o dispositivo.');
      if (!payload.device_token) throw new Error('O servidor não devolveu o token do dispositivo.');
      setDeviceToken(payload.device_token);
      try {
        const qrContent =
          payload.pairing_payload ||
          JSON.stringify({
            hub: 'calmon-hub',
            v: '3.0.1',
            url: payload.server_url || window.location.origin,
            token: payload.device_token,
            device_name: deviceName.trim(),
          });
        const QRCode = (await import('qrcode')).default;
        const url = await QRCode.toDataURL(qrContent, {
          width: 200,
          margin: 2,
          color: { dark: '#0b0d12', light: '#ffffff' },
        });
        setQrDataUrl(url);
      } catch {}
    } catch (cause) {
      setDeviceError(cause instanceof Error ? cause.message : 'Falha ao emparelhar o dispositivo.');
    } finally {
      setDeviceBusy(false);
    }
  };

  const closeDevicePairing = () => {
    setDeviceOpen(false);
    setDeviceToken('');
    setQrDataUrl('');
    setDeviceError('');
  };

  const toggleUser = async (user: UserRecord) => {
    setAccessBusy(true);
    setAccessMessage('');
    try {
      const response = await apiFetch(`/api/v1/auth/users/${encodeURIComponent(user.username)}/status`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível alterar o acesso.');
      await loadUsers();
    } catch (cause) {
      setAccessMessage(cause instanceof Error ? cause.message : 'Erro ao atualizar conta.');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleUnlockPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setUnlockError('');
    try {
      const res = await apiFetch('/api/v1/auth/local-security/unlock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'password', password: unlockPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Falha ao desbloquear.');
      if (data.session_token) setClientSessionToken(data.session_token);
      setUnlockPassword('');
      const ok = await verifySession();
      if (!ok) throw new Error('Sessão criada, mas falhou a verificação.');
    } catch (cause) {
      setUnlockError(cause instanceof Error ? cause.message : 'Falha ao desbloquear.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockBiometric = async () => {
    if (!localSecurity?.credentialId) return;
    setBusy(true);
    setUnlockError('');
    try {
      const chRes = await apiFetch('/api/v1/auth/local-security/challenge', { credentials: 'include' });
      if (!chRes.ok) throw new Error('Falha ao obter desafio.');
      const { challenge } = await chRes.json();
      const { authenticateBiometric } = await import('../../services/security/localSecurity');
      const assertion = await authenticateBiometric(localSecurity.credentialId, challenge);
      const res = await apiFetch('/api/v1/auth/local-security/unlock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: localSecurity.method,
          credentialId: assertion.credentialId,
          challenge,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Falha ao desbloquear.');
      if (data.session_token) setClientSessionToken(data.session_token);
      const ok = await verifySession();
      if (!ok) throw new Error('Sessão criada, mas falhou a verificação.');
    } catch (cause) {
      setUnlockError(cause instanceof Error ? cause.message : 'Falha ao desbloquear.');
    } finally {
      setBusy(false);
    }
  };

  if (status === 'locked') {
    const method = localSecurity?.method || 'password';
    return (
      <main style={styles.screen} className="calmon-auth-screen">
        <section style={styles.panel} aria-labelledby="unlock-title">
          <div style={styles.panelInner}>
            <h1 id="unlock-title" style={styles.title}>Desbloquear Calmon Studio</h1>
            <p style={styles.muted}>
              A segurança local está habilitada ({method}). Desbloqueie para continuar.
            </p>
            {method === 'password' && (
              <form onSubmit={handleUnlockPassword} style={styles.form}>
                <div>
                  <label style={styles.label} htmlFor="unlock-password">Senha / PIN</label>
                  <input
                    id="unlock-password"
                    type="password"
                    value={unlockPassword}
                    onChange={(e) => setUnlockPassword(e.target.value)}
                    className="calmon-input"
                    style={styles.input}
                    required
                  />
                </div>
                {unlockError && (
                  <div role="alert" style={styles.error}>{unlockError}</div>
                )}
                <Button type="submit" disabled={busy} variant="primary" size="lg" block>
                  {busy ? 'Desbloqueando...' : 'Desbloquear'}
                </Button>
              </form>
            )}
            {(method === 'biometric' || method === 'face') && (
              <div style={styles.form}>
                <p style={styles.mutedSmall}>
                  Use a biometria/facial do dispositivo para desbloquear.
                </p>
                {unlockError && (
                  <div role="alert" style={styles.error}>{unlockError}</div>
                )}
                <Button type="button" disabled={busy} variant="primary" size="lg" block onClick={handleUnlockBiometric}>
                  {busy ? 'Verificando...' : 'Desbloquear com biometria'}
                </Button>
                {localSecurity?.hasPasswordFallback && (
                  <>
                    <div style={styles.dividerRow}>
                      <span style={styles.dividerLine} />
                      <span style={styles.dividerText}>ou use a senha de fallback</span>
                      <span style={styles.dividerLine} />
                    </div>
                    <form onSubmit={handleUnlockPassword} style={styles.form}>
                      <div>
                        <label style={styles.label} htmlFor="unlock-password-fallback">Senha de fallback</label>
                        <input
                          id="unlock-password-fallback"
                          type="password"
                          value={unlockPassword}
                          onChange={(e) => setUnlockPassword(e.target.value)}
                          className="calmon-input"
                          style={styles.input}
                          required
                        />
                      </div>
                      <Button type="submit" disabled={busy} variant="secondary" size="lg" block>
                        {busy ? 'Desbloqueando...' : 'Desbloquear com senha'}
                      </Button>
                    </form>
                  </>
                )}
              </div>
            )}
          </div>
        </section>
      </main>
    );
  }

  if (status === 'checking') {
    return (
      <main style={styles.screen}>
        <section style={styles.panel}>
          <div style={styles.brandRow}>
            <div style={styles.mark}>C</div>
            <div>
              <div style={styles.brand}>CALMON STUDIO</div>
              <div style={styles.brandSub}>Hub pessoal e multi-agentes</div>
            </div>
          </div>
          <p style={styles.muted}>Verificando sessão segura...</p>
          <div style={styles.progress} />
        </section>
      </main>
    );
  }

  if (status === 'anonymous') {
    return (
      <AuthLoginScreen
        mode={deploymentMode}
        localLoginAvailable={localLoginAvailable}
        verifySession={verifySession}
      />
    );
  }

  return (
    <>
      {children}

      {deviceOpen && (session?.role === 'admin' || session?.role === 'developer') && (
        <div
          style={styles.overlay}
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDevicePairing();
          }}
        >
          <section
            ref={deviceDialogRef}
            tabIndex={-1}
            style={styles.accessPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="device-title"
          >
            <div style={styles.accessHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div className="calmon-page-header-icon">
                  <Smartphone size={18} />
                </div>
                <div>
                  <h2 id="device-title" style={styles.accessTitle}>
                    Conectar app Android
                  </h2>
                  <p style={styles.headerSub}>Dispositivo pessoal vinculado à sua conta</p>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ds-btn--icon"
                onClick={closeDevicePairing}
                aria-label="Fechar"
              >
                <X size={18} />
              </Button>
            </div>

            {!deviceToken ? (
              <>
                <p style={styles.mutedSmall}>
                  {PT_BR.auth.devicePersonalNote}
                </p>
                <form onSubmit={pairOwnDevice} style={styles.form}>
                  <div>
                    <label style={styles.label} htmlFor="device-name">
                      Nome do dispositivo
                    </label>
                    <input
                      id="device-name"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      className="calmon-input"
                      style={styles.input}
                      maxLength={100}
                      required
                    />
                  </div>
                  {deviceError && (
                    <div role="alert" style={styles.error}>
                      {deviceError}
                    </div>
                  )}
                  <Button
                    type="submit"
                    disabled={deviceBusy}
                    variant="primary"
                    size="lg"
                    block
                    style={{ marginTop: '4px' }}
                  >
                    {deviceBusy ? 'Emparelhando...' : 'Gerar token do dispositivo'}
                  </Button>
                </form>
              </>
            ) : (
              <div style={{ display: 'grid', gap: 14, textAlign: 'center' }}>
                <p style={styles.mutedSmall}>
                  Escaneie o QR Code pelo aplicativo mobile ou copie o token abaixo para concluir o pareamento.
                </p>
                {qrDataUrl && (
                  <div style={{ display: 'flex', justifyContent: 'center', margin: '4px 0' }}>
                    <div
                      style={{
                        background: '#ffffff',
                        padding: '12px',
                        borderRadius: '12px',
                        display: 'inline-block',
                      }}
                    >
                      <img
                        src={qrDataUrl}
                        alt="QR Code de Pareamento"
                        style={{ width: 180, height: 180, display: 'block' }}
                      />
                    </div>
                  </div>
                )}
                <input
                  aria-label="Token do dispositivo"
                  readOnly
                  value={deviceToken}
                  className="calmon-input mono"
                  style={{ textAlign: 'center' }}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <Button type="button"
                    variant="secondary" onClick={closeDevicePairing}>
                    Concluído
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => void navigator.clipboard.writeText(deviceToken)}
                  >
                    Copiar token
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {accessOpen && session?.role === 'admin' && deploymentMode === 'server' && (
        <div
          style={styles.overlay}
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAccessOpen(false);
          }}
        >
          <section
            ref={accessDialogRef}
            tabIndex={-1}
            style={styles.accessPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="access-title"
          >
            <div style={styles.accessHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div className="calmon-page-header-icon">
                  <Users size={18} />
                </div>
                <div>
                  <h2 id="access-title" style={styles.accessTitle}>
                    Gestão de acessos
                  </h2>
                  <p style={styles.headerSub}>Administração de contas locais</p>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ds-btn--icon"
                onClick={() => setAccessOpen(false)}
                aria-label="Fechar"
              >
                <X size={18} />
              </Button>
            </div>

            <p style={styles.mutedSmall}>
              Crie ou gerencie contas individuais para membros da família ou equipe.
            </p>

            <form onSubmit={createUser} style={styles.form}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '10px',
                }}
              >
                <div>
                  <label htmlFor="authgate-new-username" style={styles.label}>{PT_BR.auth.usernameLabel}</label>
                  <input
                    id="authgate-new-username"
                    value={newUser.username}
                    onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                    className="calmon-input"
                    minLength={3}
                    maxLength={48}
                    pattern="[a-zA-Z0-9._-]+"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="authgate-new-display-name" style={styles.label}>Nome apresentado</label>
                  <input
                    id="authgate-new-display-name"
                    value={newUser.display_name}
                    onChange={(e) => setNewUser({ ...newUser, display_name: e.target.value })}
                    className="calmon-input"
                    minLength={2}
                    maxLength={100}
                    required
                  />
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '10px',
                }}
              >
                <div>
                  <label htmlFor="authgate-new-password" style={styles.label}>{PT_BR.auth.passwordInitialLabel}</label>
                  <input
                    id="authgate-new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newUser.password}
                    onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                    className="calmon-input"
                    minLength={12}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="authgate-new-role" style={styles.label}>Perfil de acesso</label>
                  <select
                    id="authgate-new-role"
                    value={newUser.role}
                    onChange={(e) =>
                      setNewUser({ ...newUser, role: e.target.value as 'admin' | 'developer' | 'auditor' })
                    }
                    className="calmon-select"
                  >
                    <option value="admin">Administrador — controlo total</option>
                    <option value="developer">Desenvolvedor — acesso de trabalho</option>
                    <option value="auditor">Auditor — apenas leitura</option>
                  </select>
                </div>
              </div>
              <Button
                type="submit"
                disabled={accessBusy}
                variant="primary"
                size="lg"
                block
                style={{ marginTop: '4px' }}
              >
                {accessBusy ? 'Criando...' : 'Criar conta'}
              </Button>
            </form>

            {resetTarget && (
              <form onSubmit={submitPasswordReset} style={styles.resetForm}>
                <strong style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                  {PT_BR.auth.passwordResetLabelPrefix}{resetTarget}
                </strong>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  className="calmon-input"
                  minLength={12}
                  placeholder="Mínimo de 12 caracteres"
                  required
                />
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setResetTarget(null);
                      setResetPassword('');
                    }}
                  >
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={accessBusy}
                    variant="primary">
                    {accessBusy ? 'Salvando...' : 'Salvar senha'}
                  </Button>
                </div>
              </form>
            )}

            {accessMessage && (
              <div role="status" style={styles.accessMessage}>
                <ShieldCheck size={14} color="var(--accent-light)" style={{ flexShrink: 0 }} />
                <span>{accessMessage}</span>
              </div>
            )}

            <h3 style={styles.listTitle}>Contas registadas ({users.length})</h3>
            <div style={{ display: 'grid', gap: '8px' }}>
              {users.map((user) => (
                <div key={user.username} style={styles.userRow}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                      {user.display_name}
                    </div>
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.76rem', marginTop: '2px' }}>
                      @{user.username} · {getUserRoleLabel(user.role)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <Button
                      type="button"
                      disabled={accessBusy}
                      onClick={() => void resetUserPassword(user)}
                      variant="secondary"
                      size="sm"
                    >
                      Redefinir senha
                    </Button>
                    <Button
                      type="button"
                      disabled={accessBusy}
                      onClick={() => void toggleUser(user)}
                      variant={user.is_active ? 'danger' : 'secondary'}
                      size="sm"
                    >
                      {user.is_active ? 'Desativar' : 'Ativar'}
                    </Button>
                  </div>
                </div>
              ))}
              {users.length === 0 && <p style={styles.mutedSmall}>Ainda não existem contas locais.</p>}
            </div>
          </section>
        </div>
      )}
    </>
  );
};
