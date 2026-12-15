import React, { useEffect, useState } from 'react';
import { Shield, Trash2 } from 'lucide-react';
import { Alert, Button, Input, Segmented } from '../../../components/ui';
import { FormField, Section, Toolbar } from '../../../components/ui/layout';
import { apiFetch } from '../../../services/chat/sessionTransport';
import { API_BASE } from '../../../services/api/client';
import { notify } from '../../../shared/common/Toast';
import { isWebAuthnSupported, registerBiometric } from '../../../services/security/localSecurity';

type Method = 'none' | 'password' | 'biometric' | 'face';

const METHOD_OPTIONS: Array<{ id: Method; label: string }> = [
  { id: 'none', label: 'Nenhuma' },
  { id: 'password', label: 'Senha/PIN' },
  { id: 'biometric', label: 'Biometria' },
  { id: 'face', label: 'Facial' },
];

export const LocalSecuritySection: React.FC = () => {
  const [status, setStatus] = useState<{
    enabled: boolean;
    method: Method;
    hasCredential: boolean;
    credentialId: string | null;
  } | null>(null);
  const [method, setMethod] = useState<Method>('none');
  const [password, setPassword] = useState('');
  const [fallbackPassword, setFallbackPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await apiFetch(`${API_BASE}/auth/local-security`, { credentials: 'include' });
      if (res.ok) {
        const s = await res.json();
        setStatus(s);
        setMethod(s.method || 'none');
      }
    } catch {
      // silencioso
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      let body: Record<string, unknown> = { method };
      if (method === 'password') {
        if (password.length < 4) {
          notify('Senha/PIN deve ter pelo menos 4 caracteres.', 'error');
          setBusy(false);
          return;
        }
        body.password = password;
      }
      if (method === 'biometric' || method === 'face') {
        if (!isWebAuthnSupported()) {
          notify('Biometria não suportada neste navegador.', 'error');
          setBusy(false);
          return;
        }
        const reg = await registerBiometric();
        body.credentialId = reg.credentialId;
        body.publicKey = reg.publicKey;
        if (fallbackPassword) body.password = fallbackPassword;
      }
      const res = await apiFetch(`${API_BASE}/auth/local-security/setup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Falha ao salvar.');
      notify('Segurança local atualizada.', 'success');
      setPassword('');
      await load();
    } catch (e: any) {
      notify(e?.message || 'Erro ao salvar segurança local.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE}/auth/local-security/setup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'none' }),
      });
      if (!res.ok) throw new Error('Falha ao desativar.');
      notify('Segurança local desativada.', 'success');
      setMethod('none');
      await load();
    } catch (e: any) {
      notify(e?.message || 'Erro ao desativar.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      panel
      icon={<Shield size={16} aria-hidden />}
      title="Segurança Local Opcional"
      subtitle="Proteja o acesso ao app com senha/PIN, biometria ou facial. Desativado por padrão."
    >
      <Segmented
        aria-label="Método de segurança local"
        size="sm"
        value={method}
        onChange={setMethod}
        options={METHOD_OPTIONS}
      />

      {method === 'password' && (
        <FormField id="local-security-password" label="Senha ou PIN" hint="Mínimo de 4 caracteres.">
          <Input
            id="local-security-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Senha ou PIN (mín. 4 caracteres)"
            aria-describedby="local-security-password-hint"
          />
        </FormField>
      )}

      {(method === 'biometric' || method === 'face') && (
        <FormField
          id="local-security-fallback"
          label="Senha de fallback"
          hint="Opcional, mínimo de 4 caracteres."
        >
          <Input
            id="local-security-fallback"
            type="password"
            value={fallbackPassword}
            onChange={(e) => setFallbackPassword(e.target.value)}
            placeholder="Senha de fallback (opcional, mín. 4 caracteres)"
            aria-describedby="local-security-fallback-hint"
          />
        </FormField>
      )}

      <Toolbar label="Ações da segurança local">
        <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => void save()}>
          {busy ? 'Salvando...' : 'Salvar'}
        </Button>
        {status?.enabled && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void disable()}>
            <Trash2 size={13} aria-hidden />
            <span>Desativar</span>
          </Button>
        )}
      </Toolbar>

      {status?.enabled && (
        <Alert tone="success" title="Segurança local ativa">
          Status: habilitado ({status.method}).
        </Alert>
      )}
    </Section>
  );
};
