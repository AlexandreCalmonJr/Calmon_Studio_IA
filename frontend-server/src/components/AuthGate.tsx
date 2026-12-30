import { useEffect, useState, type ReactNode } from 'react';
import { fetchMe, type Principal } from '../lib/api';
import { LoginPage } from './LoginPage';
import { PasswordChangeCard } from './PasswordChangeCard';
import { OrbAvatar } from './OrbAvatar';
import { Alert, Spinner } from './ui';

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
        className="flex h-full w-full items-center justify-center bg-[#F7F5F0] px-6 text-[#1E1D1B]"
      >
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-8 py-7 shadow-[0_10px_28px_rgba(30,29,27,0.05)]">
          <OrbAvatar size="lg" />
          <p className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]">Calmon Studio</p>
          <p className="m-0 flex items-center gap-2 text-[12px] text-[#7A756C]">
            <Spinner label="Verificando sessão" /> Verificando sessão…
          </p>
        </div>
      </div>
    );
  }

  if (fatal) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#F7F5F0] px-6">
        <div className="w-full max-w-md rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-6 shadow-[0_10px_28px_rgba(30,29,27,0.05)]">
          <div className="mb-4 flex items-center gap-3">
            <OrbAvatar size="sm" />
            <span className="text-[14px] font-semibold tracking-[-0.01em] text-[#1E1D1B]">
              Calmon Studio
            </span>
          </div>
          <Alert tone="danger" title="Backend indisponível">
            {fatal}. Verifique se o backend local Rust/Axum está iniciado e recarregue o aplicativo.
          </Alert>
        </div>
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
