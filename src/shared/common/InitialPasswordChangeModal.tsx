import React, { useRef, useState } from 'react';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import { useFocusTrap } from './useFocusTrap';
import { Button } from '../../components/ui';

interface InitialPasswordChangePayload {
  current_password: string;
  new_password: string;
}

export const InitialPasswordChangeModal: React.FC<{
  isOpen: boolean;
  onCompleted: () => void;
}> = ({ isOpen, onCompleted }) => {
  const [oldValue, setOld] = useState('');
  const [newValue, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const modalRef = useRef<HTMLFormElement>(null);

  useFocusTrap({ isOpen, containerRef: modalRef });

  if (!isOpen) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newValue.length < 12 || newValue !== confirm) {
      setError('Confirme uma senha com pelo menos 12 caracteres.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const body: InitialPasswordChangePayload = {
        current_password: oldValue,
        new_password: newValue,
      };
      const r = await apiFetch(`${API_BASE}/auth/change-password`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(
          typeof data?.detail === 'string' && data.detail
            ? data.detail
            : 'Falha ao alterar a senha.'
        );
      }
      onCompleted();
    } catch (x) {
      setError(x instanceof Error ? x.message : 'Falha ao alterar a senha.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="initial-pw-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        display: 'grid',
        placeItems: 'center',
        background: 'rgba(0,0,0,.8)',
        padding: 18,
      }}
    >
      <form
        ref={modalRef}
        tabIndex={-1}
        onSubmit={submit}
        className="glass-panel"
        style={{
          width: 'min(100%,460px)',
          padding: 24,
          display: 'grid',
          gap: 12,
          background: 'var(--bg-secondary)',
        }}
      >
        <h2 id="initial-pw-title" style={{ margin: 0 }}>
          Atualização de segurança
        </h2>
        <p style={{ margin: 0 }}>Substitua a senha inicial para continuar.</p>

        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor="initial-pw-current" className="text-xs font-medium">
            Senha atual
          </label>
          <input
            id="initial-pw-current"
            type="password"
            autoComplete="current-password"
            required
            placeholder="Digite sua senha atual"
            value={oldValue}
            onChange={(e) => setOld(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor="initial-pw-new" className="text-xs font-medium">
            Nova senha (mínimo de 12 caracteres)
          </label>
          <input
            id="initial-pw-new"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
            placeholder="Digite a nova senha"
            value={newValue}
            onChange={(e) => setNew(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor="initial-pw-confirm" className="text-xs font-medium">
            Confirmar nova senha
          </label>
          <input
            id="initial-pw-confirm"
            type="password"
            autoComplete="new-password"
            required
            placeholder="Repita a nova senha"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>

        {error && <p role="alert">{error}</p>}

        <Button type="submit"
          variant="primary" disabled={busy}>
          {busy ? 'Salvando…' : 'Alterar e continuar'}
        </Button>
      </form>
    </div>
  );
};
