import { useEffect, useState, type ReactNode } from 'react';
import { fetchMe, type Principal } from '../lib/api';
import { LoginPage } from './LoginPage';
import { PasswordChangeCard } from './PasswordChangeCard';

interface AuthGateProps {
  children: ReactNode;
}

/**
 * Garante sessão do backend antes de renderizar o app.
 * 401 cai no login; troca de senha obrigatória avisa antes de seguir.
 */
export function AuthGate({ children }: AuthGateProps) {
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [checking, setChecking] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchMe()
      .then((me) => {
        if (!cancelled) setPrincipal(me);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const status = (error as { status?: number } | null)?.status;
        if (status !== 401) {
          setFatal(error instanceof Error ? error.message : 'Falha ao consultar a sessão.');
        }
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (checking) {
    return (
      <div
        role="status"
        className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] text-sm text-[var(--text-secondary)]"
      >
        Verificando sessão…
      </div>
    );
  }

  if (fatal) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] px-6">
        <p
          role="alert"
          className="max-w-md rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          Backend indisponível: {fatal}. Suba o servidor (npm run dev na raiz) e recarregue.
        </p>
      </div>
    );
  }

  if (!principal) {
    return <LoginPage onAuthenticated={setPrincipal} />;
  }

  if (principal.must_change_password) {
    return <PasswordChangeCard onChanged={setPrincipal} />;
  }

  return (
    <>
      <div className="sr-only" aria-live="polite">
        Sessão autenticada como {principal.display_name || principal.username} ({principal.role})
      </div>
      {children}
    </>
  );
}
