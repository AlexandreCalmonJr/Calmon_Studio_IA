import { useState, type FormEvent } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { changePassword, fetchMe, type Principal } from '../lib/api';
import { OrbAvatar } from './OrbAvatar';
import { Alert, Button, Field, Spinner, TextInput } from './ui';

interface PasswordChangeCardProps {
  onChanged: (principal: Principal) => void;
}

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
    <div className="thin-scroll flex h-full min-h-full w-full items-center justify-center overflow-y-auto bg-[#F7F5F0] px-5 py-8 text-[#1E1D1B]">
      <form
        onSubmit={handleSubmit}
        aria-label="Trocar senha"
        className="w-full max-w-[420px] rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-6 shadow-[0_10px_28px_rgba(30,29,27,0.06)] sm:p-7"
      >
        <div className="mb-6 flex items-center gap-3">
          <OrbAvatar size="sm" />
          <span className="text-[14px] font-semibold tracking-[-0.01em]">Calmon Studio</span>
        </div>

        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EFECE5] text-[#57534E]">
            <KeyRound size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="m-0 text-[19px] font-semibold leading-tight tracking-[-0.02em]">
              Troca de senha obrigatória
            </h1>
            <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#7A756C]">
              Defina uma nova senha (mínimo de 12 caracteres) para continuar.
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3.5">
          <Field label="Senha atual" htmlFor="pw-current">
            <div className="relative">
              <Lock
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
                aria-hidden="true"
              />
              <TextInput
                id="pw-current"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
                required
                className="pl-9"
              />
            </div>
          </Field>

          <Field label="Nova senha" htmlFor="pw-new" hint="Mínimo de 12 caracteres.">
            <div className="relative">
              <KeyRound
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
                aria-hidden="true"
              />
              <TextInput
                id="pw-new"
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={next}
                onChange={(event) => setNext(event.target.value)}
                required
                className="pl-9"
              />
            </div>
          </Field>

          <Field label="Confirmar nova senha" htmlFor="pw-confirm">
            <div className="relative">
              <ShieldCheck
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
                aria-hidden="true"
              />
              <TextInput
                id="pw-confirm"
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                required
                className="pl-9"
              />
            </div>
          </Field>

          {error ? (
            <Alert tone="danger" title="Não foi possível salvar">
              {error}
            </Alert>
          ) : null}

          <Button
            type="submit"
            variant="primary"
            className="h-10 w-full text-[13px]"
            disabled={busy}
            icon={
              busy ? (
                <Spinner label="Salvando" className="h-4 w-4 text-white" />
              ) : (
                <KeyRound size={14} aria-hidden="true" />
              )
            }
          >
            {busy ? 'Salvando…' : 'Salvar nova senha'}
          </Button>
        </div>

        <p className="m-0 mt-5 border-t border-[#EFECE5] pt-4 text-[11px] leading-relaxed text-[#8C877E]">
          A nova senha substitui a senha inicial e mantém sua sessão posta neste dispositivo.
        </p>
      </form>
    </div>
  );
}
