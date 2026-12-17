import { useEffect, useState, type FormEvent } from 'react';
import {
  fetchAuthMode,
  fetchMe,
  localLogin,
  login,
  unlockLocalSecurity,
  type ApiError,
  type Principal,
} from '../lib/api';

interface LoginPageProps {
  onAuthenticated: (principal: Principal) => void;
}

/**
 * Entrada local-first: em loopback entra em 1 clique (/auth/local). Se a
 * segurança local estiver ativa, desbloqueia; o login por senha continua
 * como alternativa (modo servidor ou conta específica).
 */
export function LoginPage({ onAuthenticated }: LoginPageProps) {
  const [localAvailable, setLocalAvailable] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAuthMode()
      .then((mode) => {
        if (!cancelled) setLocalAvailable(Boolean(mode.local_login_available));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = async () => {
    onAuthenticated(await fetchMe());
  };

  const handleLocal = async () => {
    setBusy(true);
    setError(null);
    try {
      await localLogin();
      await finish();
    } catch (err) {
      const apiError = err as ApiError;
      if (apiError?.code === 'local_security_enabled') {
        setNeedsUnlock(true);
        setError('Segurança local ativa: informe a senha/PIN para desbloquear.');
      } else {
        setError(err instanceof Error ? err.message : 'Falha ao entrar localmente.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unlockLocalSecurity(unlockPassword);
      await finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Senha/PIN inválido.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordLogin = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password);
      await finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao entrar.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'mb-4 w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-coral)]';

  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] px-6 text-[var(--text-primary)]">
      <div
        className="w-full max-w-sm rounded-2xl border border-[var(--border-card)] bg-[var(--bg-surface)] p-8 shadow-sm"
        aria-label="Entrar no Calmon Studio"
      >
        <h1 className="m-0 text-xl font-semibold tracking-tight">Calmon Studio</h1>
        <p className="mb-6 mt-1 text-sm text-[var(--text-secondary)]">
          Sessão local do backend em 127.0.0.1.
        </p>

        {localAvailable ? (
          <button
            type="button"
            onClick={() => void handleLocal()}
            disabled={busy}
            className="mb-6 w-full rounded-lg bg-[var(--accent-coral)] px-3 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Entrando…' : 'Entrar localmente'}
          </button>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </p>
        ) : null}

        {needsUnlock ? (
          <form onSubmit={handleUnlock} className="mb-6">
            <label htmlFor="unlock-password" className="mb-1 block text-xs font-medium">
              Senha/PIN da segurança local
            </label>
            <input
              id="unlock-password"
              type="password"
              value={unlockPassword}
              onChange={(event) => setUnlockPassword(event.target.value)}
              required
              className={inputClass}
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg border border-[var(--border-card)] px-3 py-2 text-sm font-medium disabled:opacity-50"
            >
              Desbloquear
            </button>
          </form>
        ) : null}

        <form onSubmit={handlePasswordLogin} aria-label="Entrar com usuário e senha">
          <p className="mb-3 mt-0 text-xs uppercase tracking-wide text-[var(--text-muted)]">
            ou entre com conta
          </p>
          <label htmlFor="login-username" className="mb-1 block text-xs font-medium">
            Usuário
          </label>
          <input
            id="login-username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            className={inputClass}
          />

          <label htmlFor="login-password" className="mb-1 block text-xs font-medium">
            Senha
          </label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            className={inputClass}
          />

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-[var(--border-card)] px-3 py-2 text-sm font-medium transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            Entrar com senha
          </button>
        </form>
      </div>
    </div>
  );
}
