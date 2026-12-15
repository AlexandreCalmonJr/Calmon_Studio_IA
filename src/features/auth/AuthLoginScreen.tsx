import React, { FormEvent, useEffect, useState } from 'react';
import { PT_BR } from '../../i18n/pt-BR';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Lock,
  LogIn,
  Monitor,
  Moon,
  Sparkles,
  Sun,
  UserPlus,
} from 'lucide-react';
import { apiFetch, setClientSessionToken } from '../../services/chat/sessionTransport';
import { Button } from '../../components/ui';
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
import { authStyles } from './authStyles';

export type AuthDeploymentMode = 'local' | 'server';

/** Normaliza a resposta de /auth/mode; qualquer valor inesperado cai em local. */
export function normalizeDeploymentMode(value: unknown): AuthDeploymentMode {
  return String(value ?? '').trim().toLowerCase() === 'server' ? 'server' : 'local';
}

type PrimaryTab = 'login' | 'register';
type AdvancedMode = 'bootstrap' | 'admin';

interface PublicProfileCard {
  username: string;
  display_name: string;
  assistant_name: string;
  experience_mode: WorkspaceExperienceMode;
  role: 'admin' | 'developer' | 'auditor';
  avatar_icon: string;
}

export interface AuthLoginScreenProps {
  /** Modo de implantação vindo de GET /auth/mode. */
  mode: AuthDeploymentMode;
  /** `true` só quando a origem é loopback; `null` = ainda desconhecido. */
  localLoginAvailable: boolean | null;
  /** Verifica /auth/me e promove o AuthGate para autenticado. */
  verifySession: () => Promise<boolean>;
}

/**
 * Tela de login (estado anônimo do AuthGate).
 *
 * Modo local (padrão, ADR-016): caminho principal "Entrar no modo local", que
 * usa POST /auth/local (restrito a loopback) e a sessão emitida pelo servidor.
 * "Entrar com conta" fica como opção secundária colapsável.
 * Modo servidor: login por conta como antes (abas Entrar/Criar conta pessoal).
 */
export const AuthLoginScreen: React.FC<AuthLoginScreenProps> = ({
  mode,
  localLoginAvailable,
  verifySession,
}) => {
  const isLocalMode = mode === 'local';

  // Tema visual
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

  // Login por conta
  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>('login');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advancedMode, setAdvancedMode] = useState<AdvancedMode>('admin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState('');

  // Modo local
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [showAccountLogin, setShowAccountLogin] = useState(false);

  // Seletor público "Quem está usando?"
  const [profileCards, setProfileCards] = useState<PublicProfileCard[]>([]);

  // Cadastro pessoal (modo servidor)
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regAssistantName, setRegAssistantName] = useState('Maria');
  const [regMode, setRegMode] = useState<WorkspaceExperienceMode>('simple');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await apiFetch('/api/v1/auth/profiles', {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return;
        const payload = await response.json();
        if (active && Array.isArray(payload?.profiles)) {
          setProfileCards(payload.profiles);
        }
      } catch {
        // Seletor de perfis é um extra da UI; o login por formulário continua.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    // Sem loopback o caminho local não pode funcionar: abre o login por conta.
    if (localLoginAvailable === false) setShowAccountLogin(true);
  }, [localLoginAvailable]);

  const submitLocalLogin = async () => {
    setLocalBusy(true);
    setLocalError('');
    try {
      const response = await apiFetch('/api/v1/auth/local', {
        method: 'POST',
        credentials: 'include',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível entrar no modo local.');
      if (typeof payload.session_token === 'string' && payload.session_token) {
        setClientSessionToken(payload.session_token);
      }
      const ok = await verifySession();
      if (!ok) {
        throw new Error('Sessão local criada, mas a verificação falhou. Tente novamente.');
      }
    } catch (cause) {
      setLocalError(
        cause instanceof Error ? cause.message : 'Falha de comunicação com o servidor local.'
      );
    } finally {
      setLocalBusy(false);
    }
  };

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

  const themeLabel =
    themeMode === 'friendly_light'
      ? 'Claro Amigável'
      : themeMode === 'auto'
        ? 'Automático'
        : 'Escuro Studio';

  // Conteúdo compartilhado de login por conta (modo servidor direto; modo
  // local dentro do colapsável "Entrar com conta").
  const loginContent = (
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

      <div style={authStyles.dividerRow}>
        <span style={authStyles.dividerLine} />
        <span style={authStyles.dividerText}>ou entre com seu perfil</span>
        <span style={authStyles.dividerLine} />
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

      <form onSubmit={submitAccountLogin} style={authStyles.form} noValidate={false}>
        <div>
          <label style={authStyles.label} htmlFor="auth-user">
            {PT_BR.auth.userLabel}
          </label>
          <input
            id="auth-user"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={PT_BR.auth.userPlaceholder}
            className="calmon-input"
            style={authStyles.input}
            aria-invalid={Boolean(error)}
            required
          />
        </div>
        <div>
          <label style={authStyles.label} htmlFor="auth-password">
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
              style={authStyles.input}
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
          <div role="alert" style={authStyles.error}>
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
              <div style={authStyles.helpBox}>
                Use o token inicial de ativação gerado pelo administrador para ativar a instância local.
              </div>
            )}
            <form onSubmit={submitAdvancedToken} style={authStyles.form}>
              <div>
                <label style={authStyles.label} htmlFor="auth-token">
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
                    style={authStyles.input}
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
              <Button type="submit" disabled={busy} variant="secondary" block>
                {busy ? 'Validando...' : 'Validar token'}
              </Button>
            </form>
          </div>
        )}
      </div>
    </>
  );

  return (
    <main style={authStyles.screen} className="calmon-auth-screen" data-auth-mode={mode}>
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
      <aside className="calmon-auth-showcase" style={authStyles.showcase} aria-label="Apresentação Calmon Studio">
        <div style={authStyles.brandRow}>
          <div style={authStyles.mark}>C</div>
          <div>
            <div style={authStyles.brand}>CALMON STUDIO</div>
            <div style={authStyles.brandSub}>Desktop AI Workstation · Local-First</div>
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
      <section style={authStyles.panel} className="calmon-auth-panel" aria-labelledby="login-title">
        <div style={authStyles.panelInner}>
          {isLocalMode ? (
            <>
              <h1 id="login-title" style={authStyles.title}>
                Bem-vindo ao Calmon Studio
              </h1>
              <p style={authStyles.muted}>
                Esta instalação roda na sua máquina. Entre no modo local para começar — sem senha
                e sem criar conta. A sessão continua autenticada pelo servidor.
              </p>

              <div data-auth-local-login="true" style={{ display: 'grid', gap: '14px' }}>
                <Button
                  type="button"
                  onClick={() => void submitLocalLogin()}
                  disabled={localBusy || busy || localLoginAvailable === false}
                  variant="primary"
                  size="lg"
                  block
                  style={{ justifyContent: 'center' }}
                >
                  <Monitor size={16} />
                  <span>{localBusy ? 'Entrando...' : 'Entrar no modo local'}</span>
                </Button>

                {localLoginAvailable === false && (
                  <div role="note" style={authStyles.helpBox}>
                    O modo local só está disponível quando o Calmon Studio é aberto nesta máquina
                    (localhost). Use “Entrar com conta” para continuar.
                  </div>
                )}

                {localError && (
                  <div role="alert" style={authStyles.error}>
                    {localError}
                  </div>
                )}

                <div style={authStyles.dividerRow}>
                  <span style={authStyles.dividerLine} />
                  <span style={authStyles.dividerText}>ou</span>
                  <span style={authStyles.dividerLine} />
                </div>

                <Button
                  type="button"
                  onClick={() => {
                    setShowAccountLogin((prev) => !prev);
                    setError('');
                  }}
                  aria-expanded={showAccountLogin}
                  aria-controls="auth-account-section"
                  variant="ghost"
                  size="sm"
                  block
                  className="ds-btn--between"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span>Entrar com conta</span>
                  {showAccountLogin ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </Button>

                {showAccountLogin && (
                  <div
                    id="auth-account-section"
                    data-auth-account-section="true"
                    style={{ display: 'grid', gap: '14px' }}
                  >
                    {loginContent}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <h1 id="login-title" style={authStyles.title}>
                {primaryTab === 'login' ? 'Bem-vindo de volta' : 'Criar sua conta'}
              </h1>
              <p style={authStyles.muted}>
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
                loginContent
              ) : (
                <form onSubmit={submitPersonalRegistration} style={authStyles.form}>
                  <div className="calmon-auth-two-col">
                    <div>
                      <label style={authStyles.label} htmlFor="reg-name">
                        Seu nome
                      </label>
                      <input
                        id="reg-name"
                        value={regDisplayName}
                        onChange={(e) => setRegDisplayName(e.target.value)}
                        placeholder="Ex: Ana Clara"
                        className="calmon-input"
                        style={authStyles.input}
                        minLength={2}
                        maxLength={80}
                        required
                      />
                    </div>
                    <div>
                      <label style={authStyles.label} htmlFor="reg-username">
                        {PT_BR.auth.userLabel}
                      </label>
                      <input
                        id="reg-username"
                        autoComplete="username"
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value.replace(/[^a-zA-Z0-9._-]/g, ''))}
                        placeholder="Ex: ana"
                        className="calmon-input"
                        style={authStyles.input}
                        minLength={3}
                        maxLength={32}
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label style={authStyles.label} htmlFor="reg-password">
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
                        style={authStyles.input}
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
                    <div role="alert" style={authStyles.error}>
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
            </>
          )}

          <div style={authStyles.securityNote}>
            <Lock size={15} color="var(--accent-light)" style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>
              {isLocalMode
                ? 'O modo local usa uma sessão autenticada emitida pelo servidor desta máquina (restrita a localhost). Nenhuma sessão anônima é criada.'
                : 'Cada conta tem memória, conversas e assistente isolados com segurança. Você pode alternar entre Modo Simples e Completo quando quiser.'}
            </span>
          </div>
        </div>
      </section>
    </main>
  );
};
