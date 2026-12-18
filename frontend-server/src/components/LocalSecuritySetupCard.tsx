import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import {
  disableLocalSecurity,
  setupLocalPassword,
  type LocalSecurityState,
} from '../lib/security';
import { Alert, Badge, Button, Card, Field, TextInput } from './ui';

interface LocalSecuritySetupCardProps {
  state: LocalSecurityState | null;
  canManage: boolean;
  /** Recarrega o estado depois de qualquer alteração. */
  onChanged: () => Promise<void>;
}

/**
 * Segurança local do dispositivo: define/troca o PIN ou senha com confirmação
 * e permite desativar. O valor nunca é reexibido depois de salvo.
 */
export function LocalSecuritySetupCard({
  state,
  canManage,
  onChanged,
}: LocalSecuritySetupCardProps) {
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [confirmingDisable, setConfirmingDisable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const enabled = Boolean(state?.enabled);
  const method = state?.method && state.method !== 'none' ? state.method : 'ativa';
  const showForm = !enabled || editing;

  const resetForm = () => {
    setPassword('');
    setConfirmation('');
  };

  const handleSave = async () => {
    setError(null);
    setNotice(null);
    if (password.length < 4) {
      setError('A senha/PIN deve ter pelo menos 4 caracteres.');
      return;
    }
    if (password !== confirmation) {
      setError('A confirmação não confere com a senha/PIN.');
      return;
    }
    setBusy(true);
    try {
      await setupLocalPassword(password);
      resetForm();
      setEditing(false);
      setNotice('Segurança local ativada.');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao ativar a segurança local.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    if (!confirmingDisable) {
      setConfirmingDisable(true);
      return;
    }
    setConfirmingDisable(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await disableLocalSecurity();
      resetForm();
      setEditing(false);
      setNotice('Segurança local desativada.');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao desativar a segurança local.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Segurança local"
      description="PIN ou senha pedidos para desbloquear este app neste dispositivo."
      actions={<KeyRound size={15} aria-hidden="true" className="text-[#8C877E]" />}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="text-[#7A756C]">Estado</span>
          <Badge tone={enabled ? 'success' : 'neutral'}>
            {enabled ? `ativa (${method})` : 'desativada'}
          </Badge>
        </div>

        {showForm ? (
          <>
            <Field
              label="Nova senha/PIN"
              htmlFor="local-security-password"
              hint="Mínimo de 4 caracteres."
            >
              <TextInput
                id="local-security-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            <Field label="Confirmar senha/PIN" htmlFor="local-security-confirmation">
              <TextInput
                id="local-security-confirmation"
                type="password"
                autoComplete="new-password"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={!canManage || busy}
                onClick={() => void handleSave()}
              >
                {busy ? 'Salvando…' : enabled ? 'Trocar senha/PIN' : 'Ativar segurança local'}
              </Button>
              {editing ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditing(false);
                    resetForm();
                  }}
                >
                  Cancelar
                </Button>
              ) : null}
              {!canManage ? (
                <span className="text-[11px] text-[#8C877E]">Requer administrador.</span>
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              Trocar senha/PIN
            </Button>
            <Button
              variant={confirmingDisable ? 'primary' : 'ghost'}
              size="sm"
              disabled={!canManage || busy}
              onClick={() => void handleDisable()}
            >
              {confirmingDisable ? 'Confirmar desativação' : 'Desativar'}
            </Button>
            {confirmingDisable ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmingDisable(false)}>
                Cancelar
              </Button>
            ) : null}
          </div>
        )}

        {error ? (
          <Alert tone="danger" title="Falha na segurança local">
            {error}
          </Alert>
        ) : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        <p className="m-0 text-[11px] text-[#8C877E]">
          A senha/PIN nunca é exibida depois de salva; o desbloqueio acontece na tela de entrada.
        </p>
      </div>
    </Card>
  );
}
