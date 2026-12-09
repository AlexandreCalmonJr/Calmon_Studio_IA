import React, { FormEvent, useEffect, useRef, useState } from 'react';
import { PT_BR } from '../../i18n/pt-BR';
import { subscribeAppEvent } from '../../shared/state/appBus';
import { useFocusTrap } from '../../shared/common/useFocusTrap';
import {
  Lock,
  X,
  ShieldCheck,
  Smartphone,
  Users,
  ChevronDown,
  ChevronUp,
  UserPlus,
  LogIn,
  Sparkles,
  Eye,
  EyeOff,
  CheckCircle2,
  Sun,
  Moon,
  Monitor,
} from 'lucide-react';
import { clearActiveAccountScope, setActiveAccountScope } from '../../services/security/accountScope';
import { apiFetch, clearClientSessionToken, setClientSessionToken } from '../../services/chat/sessionTransport';
import { Button } from '../../components/ui';
import {
  getUserRoleLabel,
} from '../../types';
import {
  ASSISTANT_NAME_PRESETS,
  WorkspaceExperienceMode,
  normalizeAssistantName,
} from '../../services/assistant/core/assistantIdentity';
import {
  getNextQuickTheme,
  loadThemePreferences,
  saveAndApplyThemePreferences,
  THEME_CHANGED_EVENT,
  type ThemeMode,
} from '../../services/system/themeEngine';

type PrimaryTab = 'login' | 'register';
type AdvancedMode = 'bootstrap' | 'admin';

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
interface PublicProfileCard {
  username: string;
  display_name: string;
  assistant_name: string;
  experience_mode: WorkspaceExperienceMode;
  role: 'admin' | 'developer' | 'auditor';
  avatar_icon: string;
}

export const AuthGate: React.FC<AuthGateProps> = ({ children }) => {
  const [status, setStatus] = useState<'checking' | 'locked' | 'anonymous' | 'authenticated'>('checking');
  const [localSecurity, setLocalSecurity] = useState<{ enabled: boolean; method: string; hasCredential: boolean; credentialId: string | null; hasPasswordFallback: boolean } | null>(null);
  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>('login');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advancedMode, setAdvancedMode] = useState<AdvancedMode>('admin');
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemePreferences().themeMode);

  useEffect(() => {
    const syncTheme = () => setThemeMode(loadThemePreferences().themeMode);
    window.addEventListener(THEME_CHANGED_EVENT, syncTheme);
    return () => window.removeEventListener(THEME_CHANGED_EVENT, syncTheme);
  }, []);

  const handleCycleAuthTheme = () => {
    const next = getNextQuickTheme(themeMode);
    saveAndApplyThemePreferences({ themeMode: next });
    setThemeMode(next);
  };

  // Login form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState('');

  // Public profile selector ("Quem está usando?")
  const [profileCards, setProfileCards] = useState<PublicProfileCard[]>([]);

  // Simplified personal / household registration state
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regAssistantName, setRegAssistantName] = useState('Maria');
  const [regMode, setRegMode] = useState<WorkspaceExperienceMode>('simple');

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

  const loadPublicProfiles = async () => {
    try {
      const response = await apiFetch('/api/v1/auth/profiles', {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;
      const payload = await response.json();
      if (Array.isArray(payload?.profiles)) {
        setProfileCards(payload.profiles);
      }
    } catch {}
  };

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
        void loadPublicProfiles();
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
      void loadPublicProfiles();
      return false;
    }
  };

  useEffect(() => {
    const bootstrapLocal = async () => {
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
      // Reaproveita a sessão já existente: sem isto, cada abertura de página
      // criava uma nova sessão em /auth/local e estourava o rate limit de
      // login (10/min), deixando o app em "Muitas tentativas".
      if (await verifySession()) return;
      try {
        const res = await apiFetch('/api/v1/auth/local', { method: 'POST', credentials: 'include' });
        if (res.ok) {
          const data = (await res.json()) as { session_token?: string };
          if (data.session_token) setClientSessionToken(data.session_token);
        }
      } catch {
        // fallback para login manual
      }
      await verifySession();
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

  const submitAccountLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch('/api/v1/auth/password-login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || PT_BR.auth.invalidCredentials);
      if (typeof payload.session_token === 'string' && payload.session_token) {
        setClientSessionToken(payload.session_token);
      }
      setPassword('');
      const ok = await verifySession();
      if (!ok) {
        throw new Error('Sessão criada, mas o navegador bloqueou a verificação. Tente novamente.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha de comunicação com o servidor.');
    } finally {
      setBusy(false);
    }
  };

  const submitPersonalRegistration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch('/api/v1/auth/register-personal', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          display_name: regDisplayName.trim(),
          username: regUsername.trim().toLowerCase(),
          password: regPassword,
          assistant_name: normalizeAssistantName(regAssistantName),
          experience_mode: regMode,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível criar sua conta.');
      if (typeof payload.session_token === 'string' && payload.session_token) {
        setClientSessionToken(payload.session_token);
      }
      setRegPassword('');
      const ok = await verifySession();
      if (!ok) {
        throw new Error('Conta criada, mas não foi possível iniciar a sessão.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Erro ao criar conta pessoal.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setGoogleBusy(true);
    setError('');
    try {
      const { signInWithGooglePopup } = await import('../../services/security/firebase');
      const fbUser = await signInWithGooglePopup();
      const response = await apiFetch('/api/v1/auth/firebase-session', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          uid: fbUser.uid,
          email: fbUser.email || '',
          display_name: fbUser.displayName || 'Usuário',
          email_verified: fbUser.emailVerified,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível concluir o login com Google.');
      if (typeof payload.session_token === 'string' && payload.session_token) {
        setClientSessionToken(payload.session_token);
      }
      const ok = await verifySession();
      if (!ok) {
        throw new Error('Sessão Google iniciada, mas falhou ao validar o workspace.');
      }
    } catch (cause: any) {
      const code = cause?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Login com Google cancelado.');
      } else {
        setError(cause instanceof Error ? cause.message : 'Não foi possível entrar com o Google.');
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const submitAdvancedToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const endpoint =
        advancedMode === 'bootstrap' ? '/api/v1/auth/bootstrap/exchange' : '/api/v1/auth/login';
      const response = await apiFetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token: token.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Token inválido.');
      if (typeof payload.session_token === 'string' && payload.session_token) {
        setClientSessionToken(payload.session_token);
      }
      setToken('');
      const ok = await verifySession();
      if (!ok) {
        throw new Error('Sessão criada, mas falhou a verificação.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao validar token.');
    } finally {
      setBusy(false);
    }
  };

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
      void loadPublicProfiles();
    }
  };

  const loadUsers = async () => {
    const response = await apiFetch('/api/v1/auth/users', { credentials: 'include' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || PT_BR.auth.usersLoadError);
    setUsers(payload.users || []);
  };

  useEffect(() => {
    if (accessOpen && session?.role === 'admin') {
      void loadUsers().catch((cause) => setAccessMessage(cause.message));
    }
  }, [accessOpen, session?.role]);

  const createUser = async (event: FormEvent<HTMLFormElement>) => {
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

  const submitPasswordReset = async (event: FormEvent<HTMLFormElement>) => {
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

  const pairOwnDevice = async (event: FormEvent<HTMLFormElement>) => {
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
    const themeLabel =
      themeMode === 'friendly_light'
        ? 'Claro Amigável'
        : themeMode === 'auto'
          ? 'Automático'
          : 'Escuro Studio';

    return (
      <main style={styles.screen} className="calmon-auth-screen">
        <div className="calmon-auth-theme-bar">
          <Button
            type="button"
            onClick={handleCycleAuthTheme}
            variant="secondary"
            size="sm"
            data-auth-theme-toggle="true"
            aria-label={`${themeLabel} — alternar tema visual`}
            title={`Alternar tema visual (atual: ${themeLabel})`}
          >
            {themeMode === 'friendly_light' ? (
              <Sun size={15} />
            ) : themeMode === 'auto' ? (
              <Monitor size={15} />
            ) : (
              <Moon size={15} />
            )}
            <span>{themeLabel}</span>
          </Button>
        </div>

        {/* Coluna Esquerda: Painel Institucional Desktop Tela Cheia */}
        <aside className="calmon-auth-showcase" style={styles.showcase} aria-label="Apresentação Calmon Studio">
          <div style={styles.brandRow}>
            <div style={styles.mark}>C</div>
            <div>
              <div style={styles.brand}>CALMON STUDIO</div>
              <div style={styles.brandSub}>Desktop AI Workstation · Local-First</div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '520px' }}>
            <h2
              style={{
                fontSize: 'clamp(1.75rem, 2.6vw, 2.35rem)',
                fontWeight: 700,
                letterSpacing: '-0.03em',
                lineHeight: 1.15,
                margin: 0,
                color: 'var(--text-primary)',
              }}
            >
              Orquestração multiagente com controle total no seu desktop.
            </h2>
            <p style={{ margin: 0, fontSize: '0.95rem', lineHeight: 1.6, color: 'var(--text-secondary)' }}>
              Combine modelos locais (Ollama) e provedores de alta velocidade (NVIDIA NIM, Gemini, OpenAI, Anthropic) com memória isolada em SQLite WAL e cofre criptografado AES-256-GCM.
            </p>

            <div style={{ display: 'grid', gap: '10px', marginTop: '6px' }}>
              <div
                className="calmon-settings-subcard"
                style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '4px' }}
              >
                <strong style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>18 Especialistas Integrados</strong>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  Arquitetura, Segurança (Kira), Código, Qualidade, Pesquisa e Design em fluxo único.
                </span>
              </div>
              <div
                className="calmon-settings-subcard"
                style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '4px' }}
              >
                <strong style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>Privacidade &amp; Cofre Local</strong>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  Chaves de API seladas em cookie HttpOnly criptografado e banco local sob seu controle.
                </span>
              </div>
            </div>
          </div>

          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            Calmon Studio Desktop · Sessão autenticada local-first
          </div>
        </aside>

        {/* Coluna Direita: Formulário Full-Height */}
        <section style={styles.panel} className="calmon-auth-panel" aria-labelledby="login-title">
          <div style={styles.panelInner}>
          <h1 id="login-title" style={styles.title}>
            {primaryTab === 'login' ? 'Bem-vindo de volta' : 'Criar sua conta'}
          </h1>
          <p style={styles.muted}>
            {primaryTab === 'login'
              ? 'Entre com o Google ou selecione o seu perfil para continuar com o seu assistente.'
              : 'Crie um espaço pessoal em segundos e escolha o nome do seu assistente (ex.: Maria, João ou calmon).'}
          </p>

          {/* Primary 2-Tab Switcher */}
          <div
            role="tablist"
            aria-label="Tipo de acesso"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '6px',
              padding: '5px',
              borderRadius: '999px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-color)',
              marginBottom: '20px',
            }}
          >
            <button
              role="tab"
              type="button"
              aria-selected={primaryTab === 'login'}
              className={primaryTab === 'login' ? 'auth-mode-link is-active' : 'auth-mode-link'}
              onClick={() => {
                setPrimaryTab('login');
                setError('');
              }}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
            >
              <LogIn size={14} />
              <span>Entrar</span>
            </button>
            <button
              role="tab"
              type="button"
              aria-selected={primaryTab === 'register'}
              className={primaryTab === 'register' ? 'auth-mode-link is-active' : 'auth-mode-link'}
              onClick={() => {
                setPrimaryTab('register');
                setError('');
              }}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
            >
              <UserPlus size={14} />
              <span>Criar conta pessoal</span>
            </button>
          </div>

          {primaryTab === 'login' ? (
            <>
              {/* One-Click Google Sign-In via Firebase */}
              <Button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={googleBusy || busy}
                variant="secondary"
                size="lg"
                block
                style={{
                  marginBottom: '16px',
                  justifyContent: 'center',
                  borderColor: 'var(--border-hover)',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.4c-.2 1.2-1.4 3.6-5.4 3.6-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.1 14.6 2 12 2 6.5 2 2 6.5 2 12s4.5 10 10 10c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.2-.2-1.8H12z"
                  />
                </svg>
                <span>{googleBusy ? 'Conectando com Google...' : 'Continuar com Google'}</span>
              </Button>

              <div style={styles.dividerRow}>
                <span style={styles.dividerLine} />
                <span style={styles.dividerText}>ou entre com seu perfil</span>
                <span style={styles.dividerLine} />
              </div>

              {/* Visual "Quem está usando?" Quick Profile Cards */}
              {profileCards.length > 0 && (
                <div style={{ marginBottom: '14px' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: '8px',
                    }}
                  >
                    Quem está usando?
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                      gap: '8px',
                    }}
                  >
                    {profileCards.slice(0, 4).map((card) => {
                      const isSelected = username.trim().toLowerCase() === card.username;
                      return (
                        <button
                          key={card.username}
                          type="button"
                          onClick={() => {
                            setUsername(card.username);
                            setError('');
                            const pwEl = document.getElementById('auth-password');
                            pwEl?.focus();
                          }}
                          aria-pressed={isSelected}
                          className={`calmon-choice-card ${isSelected ? 'is-active' : ''}`}
                          style={{
                            padding: '9px 11px',
                            display: 'flex',
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: '10px',
                            textAlign: 'left',
                          }}
                        >
                          <div
                            style={{
                              width: '30px',
                              height: '30px',
                              borderRadius: '8px',
                              background: isSelected ? 'var(--accent-color)' : 'var(--accent-soft)',
                              color: isSelected ? '#ffffff' : 'var(--accent-light)',
                              border: '1px solid var(--border-accent)',
                              display: 'grid',
                              placeItems: 'center',
                              fontWeight: 700,
                              fontSize: '0.82rem',
                              flexShrink: 0,
                            }}
                          >
                            {card.avatar_icon}
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                fontSize: '0.8rem',
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {card.display_name}
                            </div>
                            <div
                              style={{
                                fontSize: '0.7rem',
                                color: 'var(--text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {card.assistant_name} · {card.experience_mode === 'simple' ? 'Simples' : 'Completo'}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <form onSubmit={submitAccountLogin} style={styles.form} noValidate={false}>
                <div>
                  <label style={styles.label} htmlFor="auth-user">
                    {PT_BR.auth.userLabel}
                  </label>
                  <input
                    id="auth-user"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={PT_BR.auth.userPlaceholder}
                    className="calmon-input"
                    style={styles.input}
                    aria-invalid={Boolean(error)}
                    required
                  />
                </div>
                <div>
                  <label style={styles.label} htmlFor="auth-password">
                    Senha
                  </label>
                  <div className="calmon-password-wrap">
                    <input
                      id="auth-password"
                      type={showLoginPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Digite sua senha"
                      className="calmon-input calmon-password-input"
                      style={styles.input}
                      aria-invalid={Boolean(error)}
                      required
                    />
                    <button
                      type="button"
                      className="calmon-password-toggle"
                      aria-label={showLoginPassword ? 'Ocultar senha de login' : 'Mostrar senha de login'}
                      aria-pressed={showLoginPassword}
                      onClick={() => setShowLoginPassword((prev) => !prev)}
                    >
                      {showLoginPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                {error && (
                  <div role="alert" style={styles.error}>
                    {error}
                  </div>
                )}
                <Button
                  type="submit"
                  disabled={busy || googleBusy}
                  variant="primary"
                  size="lg"
                  block
                  style={{ marginTop: '4px' }}
                >
                  {busy ? 'Entrando...' : 'Entrar agora'}
                </Button>
              </form>

              {/* Collapsible Advanced Access (Admin Token / Bootstrap) */}
              <div style={{ marginTop: '16px', borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' }}>
                <Button
                  type="button"
                  onClick={() => {
                    setShowAdvanced((prev) => !prev);
                    setError('');
                  }}
                  aria-expanded={showAdvanced}
                  variant="ghost"
                  size="xs"
                  block
                  className="ds-btn--between"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span>Acesso avançado (Token / Primeiro acesso)</span>
                  {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </Button>

                {showAdvanced && (
                  <div style={{ marginTop: '12px', display: 'grid', gap: '10px' }}>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <Button
                        type="button"
                        onClick={() => setAdvancedMode('admin')}
                        variant={advancedMode === 'admin' ? 'secondary' : 'ghost'}
                        size="xs"
                        className={advancedMode === 'admin' ? 'is-active' : undefined}
                      >
                        Token admin
                      </Button>
                      <Button
                        type="button"
                        onClick={() => setAdvancedMode('bootstrap')}
                        variant={advancedMode === 'bootstrap' ? 'secondary' : 'ghost'}
                        size="xs"
                        className={advancedMode === 'bootstrap' ? 'is-active' : undefined}
                      >
                        Primeiro acesso
                      </Button>
                    </div>
                    {advancedMode === 'bootstrap' && (
                      <div style={styles.helpBox}>
                        Use o token inicial de ativação gerado pelo administrador para ativar a instância local.
                      </div>
                    )}
                    <form onSubmit={submitAdvancedToken} style={styles.form}>
                      <div>
                        <label style={styles.label} htmlFor="auth-token">
                          {advancedMode === 'bootstrap'
                            ? 'Token inicial de ativação'
                            : 'Token de administrador'}
                        </label>
                        <div className="calmon-password-wrap">
                          <input
                            id="auth-token"
                            type={showToken ? 'text' : 'password'}
                            autoComplete="off"
                            value={token}
                            onChange={(e) => setToken(e.target.value)}
                            placeholder="Cole o token de acesso"
                            className="calmon-input calmon-password-input"
                            style={styles.input}
                            required
                          />
                          <button
                            type="button"
                            className="calmon-password-toggle"
                            aria-label={showToken ? 'Ocultar token' : 'Mostrar token'}
                            aria-pressed={showToken}
                            onClick={() => setShowToken((prev) => !prev)}
                          >
                            {showToken ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        </div>
                      </div>
                      <Button
                        type="submit"
                        disabled={busy}
                        variant="secondary"
                        block
                      >
                        {busy ? 'Validando...' : 'Validar token'}
                      </Button>
                    </form>
                  </div>
                )}
              </div>
            </>
          ) : (
            <form onSubmit={submitPersonalRegistration} style={styles.form}>
              <div className="calmon-auth-two-col">
                <div>
                  <label style={styles.label} htmlFor="reg-name">
                    Seu nome
                  </label>
                  <input
                    id="reg-name"
                    value={regDisplayName}
                    onChange={(e) => setRegDisplayName(e.target.value)}
                    placeholder="Ex: Ana Clara"
                    className="calmon-input"
                    style={styles.input}
                    minLength={2}
                    maxLength={80}
                    required
                  />
                </div>
                <div>
                  <label style={styles.label} htmlFor="reg-username">
                    {PT_BR.auth.userLabel}
                  </label>
                  <input
                    id="reg-username"
                    autoComplete="username"
                    value={regUsername}
                    onChange={(e) => setRegUsername(e.target.value.replace(/[^a-zA-Z0-9._-]/g, ''))}
                    placeholder="Ex: ana"
                    className="calmon-input"
                    style={styles.input}
                    minLength={3}
                    maxLength={32}
                    required
                  />
                </div>
              </div>

              <div>
                <label style={styles.label} htmlFor="reg-password">
                  Escolha uma senha (mín. 8 caracteres)
                </label>
                <div className="calmon-password-wrap">
                  <input
                    id="reg-password"
                    type={showRegPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Mínimo de 8 caracteres"
                    className="calmon-input calmon-password-input"
                    style={styles.input}
                    aria-describedby="reg-password-help"
                    aria-invalid={Boolean(error)}
                    minLength={8}
                    required
                  />
                  <button
                    type="button"
                    className="calmon-password-toggle"
                    aria-label={showRegPassword ? 'Ocultar senha de cadastro' : 'Mostrar senha de cadastro'}
                    aria-pressed={showRegPassword}
                    onClick={() => setShowRegPassword((prev) => !prev)}
                  >
                    {showRegPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                {(() => {
                  const hasMinLen = regPassword.length >= 8;
                  const hasLetterNum = /[a-zA-Z]/.test(regPassword) && /[0-9]/.test(regPassword);
                  const hasSymbol = /[^a-zA-Z0-9]/.test(regPassword);
                  const score = [hasMinLen, hasLetterNum, hasSymbol].filter(Boolean).length;
                  const levelLabel =
                    regPassword.length === 0
                      ? 'Mínimo 8 caracteres'
                      : score === 3
                        ? 'Senha forte'
                        : score === 2
                          ? 'Senha boa'
                          : 'Senha básica';
                  return (
                    <div id="reg-password-help" className="calmon-pw-meter">
                      <div className="calmon-pw-bars" aria-hidden="true">
                        <span className={`calmon-pw-bar ${score >= 1 ? 'is-on' : ''}`} />
                        <span className={`calmon-pw-bar ${score >= 2 ? 'is-on' : ''}`} />
                        <span className={`calmon-pw-bar ${score >= 3 ? 'is-strong' : ''}`} />
                      </div>
                      <div className="calmon-pw-hints">
                        <span className={hasMinLen ? 'is-met' : ''}>
                          <CheckCircle2 size={12} /> 8+ chars
                        </span>
                        <span className={hasLetterNum ? 'is-met' : ''}>
                          <CheckCircle2 size={12} /> Letras & números
                        </span>
                        <span className="calmon-pw-level">{levelLabel}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div
                style={{
                  padding: '12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-color)',
                  display: 'grid',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                  <Sparkles size={14} color="var(--accent-light)" />
                  <span>Como você quer chamar seu assistente?</span>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {ASSISTANT_NAME_PRESETS.map((preset) => (
                    <Button
                      key={preset.name}
                      type="button"
                      onClick={() => setRegAssistantName(preset.name)}
                      variant={regAssistantName.trim() === preset.name ? 'secondary' : 'ghost'}
                      size="xs"
                      className={regAssistantName.trim() === preset.name ? 'is-active' : undefined}
                    >
                      {preset.name}
                    </Button>
                  ))}
                </div>
                <input
                  id="reg-assistant-name"
                  aria-label="Nome do assistente"
                  value={regAssistantName}
                  onChange={(e) => setRegAssistantName(e.target.value)}
                  placeholder="Ou digite qualquer nome (ex: Maria, João...)"
                  className="calmon-input"
                  maxLength={40}
                  required
                />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                  <button
                    type="button"
                    aria-pressed={regMode === 'simple'}
                    onClick={() => setRegMode('simple')}
                    className={`calmon-choice-card ${regMode === 'simple' ? 'is-active' : ''}`}
                    style={{ padding: '8px 10px' }}
                  >
                    <div style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                      Modo Simples
                    </div>
                    <div style={{ fontSize: '0.69rem', color: 'var(--text-secondary)' }}>
                      Pessoal & Estudos
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-pressed={regMode === 'engineering'}
                    onClick={() => setRegMode('engineering')}
                    className={`calmon-choice-card ${regMode === 'engineering' ? 'is-active' : ''}`}
                    style={{ padding: '8px 10px' }}
                  >
                    <div style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                      Modo Completo
                    </div>
                    <div style={{ fontSize: '0.69rem', color: 'var(--text-secondary)' }}>
                      Engenharia & Código
                    </div>
                  </button>
                </div>
              </div>

              {error && (
                <div role="alert" style={styles.error}>
                  {error}
                </div>
              )}

              <Button
                type="submit"
                disabled={busy}
                variant="primary"
                size="lg"
                block
                style={{ marginTop: '2px' }}
              >
                {busy
                  ? 'Preparando seu espaço...'
                  : `Criar conta e conversar com ${normalizeAssistantName(regAssistantName)}`}
              </Button>
            </form>
          )}

          <div style={styles.securityNote}>
            <Lock size={15} color="var(--accent-light)" style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>
              Cada conta tem memória, conversas e assistente isolados com segurança. Você pode alternar entre Modo Simples e Completo quando quiser.
            </span>
          </div>
          </div>
        </section>
      </main>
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

      {accessOpen && session?.role === 'admin' && (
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

const styles: Record<string, React.CSSProperties> = {
  screen: {
    minHeight: '100dvh',
    width: '100%',
    display: 'grid',
    gridTemplateColumns: 'minmax(380px, 1.05fr) minmax(440px, 0.95fr)',
    padding: 0,
    backgroundColor: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-sans)',
    position: 'relative',
  },
  showcase: {
    minHeight: '100dvh',
    padding: 'clamp(36px, 5vw, 64px)',
    backgroundColor: 'var(--bg-secondary)',
    borderRight: '1px solid var(--border-subtle)',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    gap: '32px',
  },
  panel: {
    minHeight: '100dvh',
    width: '100%',
    padding: 'clamp(36px, 5vw, 64px) clamp(28px, 4vw, 56px)',
    backgroundColor: 'var(--bg-primary)',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    overflowY: 'auto',
  },
  panelInner: {
    width: '100%',
    maxWidth: '460px',
    margin: '0 auto',
  },
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '14px',
    marginBottom: '22px',
  },
  mark: {
    width: '46px',
    height: '46px',
    display: 'grid',
    placeItems: 'center',
    borderRadius: '16px',
    background: 'var(--btn-primary-bg)',
    fontSize: '1.3rem',
    fontWeight: 800,
    color: '#ffffff',
    flexShrink: 0,
    boxShadow: '0 8px 20px var(--accent-glow)',
  },
  brand: {
    color: 'var(--text-primary)',
    fontSize: '0.98rem',
    letterSpacing: '0.03em',
    fontWeight: 800,
    lineHeight: 1.2,
  },
  brandSub: {
    color: 'var(--text-muted)',
    fontSize: '0.8rem',
    marginTop: '3px',
  },
  title: {
    fontSize: '1.6rem',
    fontWeight: 700,
    letterSpacing: '-0.025em',
    margin: '0 0 8px',
    color: 'var(--text-primary)',
  },
  muted: {
    color: 'var(--text-secondary)',
    fontSize: '0.88rem',
    lineHeight: 1.55,
    margin: '0 0 20px',
  },
  mutedSmall: {
    color: 'var(--text-secondary)',
    fontSize: '0.84rem',
    lineHeight: 1.55,
    margin: '0 0 16px',
  },
  dividerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    marginBottom: '16px',
  },
  dividerLine: {
    flex: 1,
    height: '1px',
    background: 'var(--border-color)',
  },
  dividerText: {
    fontSize: '0.76rem',
    color: 'var(--text-muted)',
    fontWeight: 500,
  },
  form: {
    display: 'grid',
    gap: '14px',
  },
  helpBox: {
    padding: '12px 14px',
    borderRadius: 'var(--radius-md)',
    background: 'var(--bg-surface)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-secondary)',
    fontSize: '0.8rem',
    lineHeight: 1.5,
  },
  label: {
    display: 'block',
    color: 'var(--text-secondary)',
    fontSize: '0.8rem',
    fontWeight: 600,
    marginBottom: '6px',
  },
  input: {
    minHeight: '44px',
  },
  error: {
    padding: '11px 14px',
    borderRadius: 'var(--radius-md)',
    background: 'var(--danger-soft)',
    border: '1px solid rgba(220, 38, 38, 0.3)',
    color: 'var(--danger-text)',
    fontSize: '0.83rem',
    fontWeight: 500,
  },
  securityNote: {
    display: 'flex',
    gap: '10px',
    alignItems: 'flex-start',
    marginTop: '20px',
    padding: '12px 14px',
    borderRadius: 'var(--radius-md)',
    background: 'var(--bg-surface)',
    border: '1px solid var(--border-subtle)',
    color: 'var(--text-secondary)',
    fontSize: '0.78rem',
    lineHeight: 1.5,
  },
  progress: {
    height: '4px',
    borderRadius: '999px',
    background: 'var(--accent-color)',
    marginTop: '18px',
    animation: 'pulse 1.4s ease-in-out infinite',
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 4000,
    display: 'grid',
    placeItems: 'center',
    padding: '18px',
    background: 'var(--modal-backdrop)',
    backdropFilter: 'blur(8px)',
  },
  accessPanel: {
    width: 'min(100%, 580px)',
    maxHeight: 'min(90vh, 840px)',
    overflowY: 'auto',
    padding: '24px',
    borderRadius: 'var(--radius-xl)',
    border: '1px solid var(--border-color)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    boxShadow: 'var(--shadow-lg)',
  },
  accessHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '12px',
    paddingBottom: '14px',
    marginBottom: '16px',
    borderBottom: '1px solid var(--border-color)',
  },
  accessTitle: {
    margin: 0,
    fontSize: '1.1rem',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  headerSub: {
    margin: '2px 0 0',
    fontSize: '0.78rem',
    color: 'var(--text-secondary)',
  },
  accessMessage: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginTop: '14px',
    padding: '10px 12px',
    borderRadius: 'var(--radius-md)',
    background: 'var(--bg-tertiary)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-primary)',
    fontSize: '0.82rem',
  },
  listTitle: {
    margin: '22px 0 10px',
    fontSize: '0.88rem',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  userRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '10px',
    padding: '12px',
    borderRadius: 'var(--radius-md)',
    background: 'var(--bg-tertiary)',
    border: '1px solid var(--border-color)',
  },
  resetForm: {
    display: 'grid',
    gap: '10px',
    marginTop: '14px',
    padding: '14px',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border-color)',
    background: 'var(--bg-tertiary)',
  },
};
