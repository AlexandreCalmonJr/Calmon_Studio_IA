import React, { useEffect, useState } from 'react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { Button } from '../../../components/ui';

export interface IntegrationsSectionProps {
  onNavigate?: (tab: string) => void;
}

interface TokenState {
  telegram: string;
  whatsapp: string;
}

const emptyTokens: TokenState = { telegram: '', whatsapp: '' };

export const IntegrationsSection: React.FC<IntegrationsSectionProps> = ({ onNavigate }) => {
  const [tokens, setTokens] = useState<TokenState>(emptyTokens);
  const [drafts, setDrafts] = useState<TokenState>(emptyTokens);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(getAccountStorageKey('calmon_integrations_tokens'));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<TokenState>;
        const next = { ...emptyTokens, ...parsed };
        setTokens(next);
        setDrafts(next);
      }
    } catch {
      // ignore
    }
  }, []);

  const saveToken = (key: keyof TokenState) => {
    const next = { ...tokens, [key]: drafts[key].trim() };
    setTokens(next);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_integrations_tokens'), JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const clearToken = (key: keyof TokenState) => {
    const next = { ...tokens, [key]: '' };
    setTokens(next);
    setDrafts((prev) => ({ ...prev, [key]: '' }));
    try {
      localStorage.setItem(getAccountStorageKey('calmon_integrations_tokens'), JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <div className="calmon-settings-section">
      <PageHeader title="Integrações" subtitle="Conecte contas e plataformas ao assistente" />
      <div className="calmon-settings-card">
        <p>Use esta área para conectar serviços externos. Tokens ficam no armazenamento local da conta.</p>

        <div className="calmon-settings-subcard">
          <h3>GitHub</h3>
          <p>Conecte sua conta GitHub via OAuth.</p>
          <Button onClick={() => { window.location.href = '/api/v1/integrations/oauth/github/start'; }}>Conectar GitHub</Button>
          <Button variant="secondary" onClick={() => onNavigate?.('github-import')}>Importador</Button>
        </div>

        <div className="calmon-settings-subcard">
          <h3>Google</h3>
          <p>Conecte sua conta Google via OAuth.</p>
          <Button onClick={() => { window.location.href = '/api/v1/integrations/oauth/google/start'; }}>Conectar Google</Button>
        </div>

        <div className="calmon-settings-subcard">
          <h3>Telegram</h3>
          <p>Informe o token do bot do Telegram.</p>
          <input
            type="password"
            placeholder="Token do bot"
            value={drafts.telegram}
            onChange={(e) => setDrafts((prev) => ({ ...prev, telegram: e.target.value }))}
          />
          <div className="calmon-settings-actions">
            <Button onClick={() => saveToken('telegram')}>Salvar</Button>
            {tokens.telegram && <Button variant="secondary" onClick={() => clearToken('telegram')}>Desconectar</Button>}
          </div>
          {tokens.telegram && <p>Conectado</p>}
        </div>

        <div className="calmon-settings-subcard">
          <h3>WhatsApp</h3>
          <p>Informe o token de acesso do WhatsApp Business.</p>
          <input
            type="password"
            placeholder="Token de acesso"
            value={drafts.whatsapp}
            onChange={(e) => setDrafts((prev) => ({ ...prev, whatsapp: e.target.value }))}
          />
          <div className="calmon-settings-actions">
            <Button onClick={() => saveToken('whatsapp')}>Salvar</Button>
            {tokens.whatsapp && <Button variant="secondary" onClick={() => clearToken('whatsapp')}>Desconectar</Button>}
          </div>
          {tokens.whatsapp && <p>Conectado</p>}
        </div>

        <div className="calmon-settings-subcard">
          <h3>Música</h3>
          <p>Toque música usando a conexão da sua conta.</p>
          <Button onClick={() => onNavigate?.('assistant')}>Abrir assistente</Button>
        </div>
      </div>
    </div>
  );
};
