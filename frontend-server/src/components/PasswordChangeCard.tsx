import { useState, type FormEvent } from 'react';
import { changePassword, fetchMe, type Principal } from '../lib/api';

interface PasswordChangeCardProps {
  onChanged: (principal: Principal) => void;
}

const inputClass =
  'mb-4 w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-coral)]';

/** Troca de senha obrigatória do backend, concluída sem sair do frontend novo. */
export function PasswordChangeCard({ onChanged }: PasswordChangeCardProps) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (next !== confirm) {
      setError('A confirmação não confere com a nova senha.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      onChanged(await fetchMe());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao trocar a senha.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] px-6 text-[var(--text-primary)]">
      <form
        onSubmit={handleSubmit}
        aria-label="Trocar senha"
        className="w-full max-w-sm rounded-2xl border border-[var(--border-card)] bg-[var(--bg-surface)] p-8 shadow-sm"
      >
        <h1 className="m-0 text-lg font-semibold tracking-tight">Troca de senha obrigatória</h1>
        <p className="mb-5 mt-1 text-sm text-[var(--text-secondary)]">
          Defina uma nova senha (mínimo de 12 caracteres) para continuar.
        </p>

        <label htmlFor="pw-current" className="mb-1 block text-xs font-medium">
          Senha atual
        </label>
        <input
          id="pw-current"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
          required
          className={inputClass}
        />

        <label htmlFor="pw-new" className="mb-1 block text-xs font-medium">
          Nova senha
        </label>
        <input
          id="pw-new"
          type="password"
          autoComplete="new-password"
          minLength={12}
          value={next}
          onChange={(event) => setNext(event.target.value)}
          required
          className={inputClass}
        />

        <label htmlFor="pw-confirm" className="mb-1 block text-xs font-medium">
          Confirmar nova senha
        </label>
        <input
          id="pw-confirm"
          type="password"
          autoComplete="new-password"
          minLength={12}
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          required
          className={inputClass}
        />

        {error ? (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-[var(--accent-coral)] px-3 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? 'Salvando…' : 'Salvar nova senha'}
        </button>
      </form>
    </div>
  );
}
