import React, { useEffect, useState } from 'react';
import { Plug } from 'lucide-react';
import { Alert, Badge, Button, Input } from '../../../components/ui';
import { FormField, getFormFieldAria, Grid, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { WebhooksSettingsSection } from './WebhooksSettingsSection';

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

  const telegramAria = getFormFieldAria('integrations-telegram-token', { hint: true });
  const whatsappAria = getFormFieldAria('integrations-whatsapp-token', { hint: true });

  return (
    <>
      <PageHeader
        icon={<Plug size={18} aria-hidden />}
        title="Integrações"
        subtitle="Conecte contas e plataformas ao assistente"
      />

      <Alert tone="info" title="Tokens locais">
        Use esta área para conectar serviços externos. Tokens ficam no armazenamento local da conta.
      </Alert>

      <Grid minItemWidth="wide" gap="md">
        <Section panel title="GitHub" subtitle="Conecte sua conta GitHub via OAuth.">
          <Toolbar label="Ações da integração GitHub">
            <Button
              onClick={() => {
                window.location.href = '/api/v1/integrations/oauth/github/start';
              }}
            >
              Conectar GitHub
            </Button>
            <Button variant="secondary" onClick={() => onNavigate?.('github-import')}>
              Importador
            </Button>
          </Toolbar>
        </Section>

        <Section panel title="Google" subtitle="Conecte sua conta Google via OAuth.">
          <Toolbar label="Ações da integração Google">
            <Button
              onClick={() => {
                window.location.href = '/api/v1/integrations/oauth/google/start';
              }}
            >
              Conectar Google
            </Button>
          </Toolbar>
        </Section>

        <Section panel title="Telegram" subtitle="Informe o token do bot do Telegram.">
          <FormField id="integrations-telegram-token" label="Token do bot" hint="O token fica salvo apenas nesta conta local.">
            <Input
              id="integrations-telegram-token"
              type="password"
              placeholder="Token do bot"
              value={drafts.telegram}
              aria-describedby={telegramAria.describedBy}
              onChange={(e) => setDrafts((prev) => ({ ...prev, telegram: e.target.value }))}
            />
          </FormField>
          <Toolbar label="Ações da integração Telegram">
            <Button onClick={() => saveToken('telegram')}>Salvar</Button>
            {tokens.telegram && (
              <Button variant="secondary" onClick={() => clearToken('telegram')}>
                Desconectar
              </Button>
            )}
            {tokens.telegram && <Badge tone="success">Conectado</Badge>}
          </Toolbar>
        </Section>

        <Section panel title="WhatsApp" subtitle="Informe o token de acesso do WhatsApp Business.">
          <FormField
            id="integrations-whatsapp-token"
            label="Token de acesso"
            hint="O token fica salvo apenas nesta conta local."
          >
            <Input
              id="integrations-whatsapp-token"
              type="password"
              placeholder="Token de acesso"
              value={drafts.whatsapp}
              aria-describedby={whatsappAria.describedBy}
              onChange={(e) => setDrafts((prev) => ({ ...prev, whatsapp: e.target.value }))}
            />
          </FormField>
          <Toolbar label="Ações da integração WhatsApp">
            <Button onClick={() => saveToken('whatsapp')}>Salvar</Button>
            {tokens.whatsapp && (
              <Button variant="secondary" onClick={() => clearToken('whatsapp')}>
                Desconectar
              </Button>
            )}
            {tokens.whatsapp && <Badge tone="success">Conectado</Badge>}
          </Toolbar>
        </Section>

        <Section panel title="Música" subtitle="Toque música usando a conexão da sua conta.">
          <Toolbar label="Ações da integração de música">
            <Button onClick={() => onNavigate?.('assistant')}>Abrir assistente</Button>
          </Toolbar>
        </Section>

        <WebhooksSettingsSection />
      </Grid>
    </>
  );
};
