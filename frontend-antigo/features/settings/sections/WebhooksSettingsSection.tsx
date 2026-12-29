import React, { useEffect, useState } from 'react';
import { CheckCircle2, Send } from 'lucide-react';
import { fetchWebhooksConfig, saveWebhooksConfig, testWebhooksNotification } from '../../../api';
import { notify } from '../../../shared/common/Toast';
import { Alert, Button, Checkbox, Input } from '../../../components/ui';
import { Section } from '../../../components/ui/layout';
import styles from './WebhooksSettingsSection.module.css';

/** Ids de evento aceitos no array `events` do contrato `/system/webhooks`. */
const EVENT_OPTIONS = [
  { id: 'export', label: 'Exportar Pacote ZIP' },
  { id: 'dockerize', label: 'Dockerização em 1 Clique' },
  { id: 'long_task', label: 'Tarefas Longas do Chat' },
] as const;

interface WebhooksConfig {
  enabled?: boolean;
  discord_url?: string;
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  events?: string[];
}

/**
 * Notificações por webhooks (Discord/Telegram) como seção de Settings >
 * Integrações. Segue o contrato real de `/system/webhooks`
 * (`enabled`, `discord_url`, `telegram_*`, `events`).
 */
export const WebhooksSettingsSection: React.FC = () => {
  const [enabled, setEnabled] = useState(false);
  const [discordUrl, setDiscordUrl] = useState('');
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [events, setEvents] = useState<string[]>(EVENT_OPTIONS.map((option) => option.id));

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchWebhooksConfig()
      .then((cfg: WebhooksConfig | null) => {
        if (cancelled || !cfg) return;
        setLoadError(null);
        setEnabled(Boolean(cfg.enabled));
        setDiscordUrl(cfg.discord_url || '');
        setTelegramToken(cfg.telegram_bot_token || '');
        setTelegramChatId(cfg.telegram_chat_id || '');
        if (Array.isArray(cfg.events)) setEvents(cfg.events);
      })
      .catch((error) =>
        !cancelled &&
        setLoadError(error instanceof Error ? error.message : 'Falha ao carregar webhooks.')
      );
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleEvent = (id: string, checked: boolean) => {
    setEvents((current) =>
      checked ? [...new Set([...current, id])] : current.filter((item) => item !== id)
    );
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await saveWebhooksConfig({
        enabled,
        discord_url: discordUrl.trim(),
        telegram_bot_token: telegramToken.trim(),
        telegram_chat_id: telegramChatId.trim(),
        events,
      });
      notify('Configurações de Webhook salvas com sucesso!', 'success');
    } catch (err) {
      notify(
        `Erro ao salvar webhooks: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res: { status?: string; message?: string } = await testWebhooksNotification();
      if (res.status === 'sent') {
        notify(res.message || 'Notificação de teste enviada!', 'success');
      } else {
        notify(res.message || 'Falha no envio de teste.', 'error');
      }
    } catch (err) {
      notify(
        `Erro ao testar webhook: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
        'error'
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <Section
      panel
      title="Notificações & Webhooks (Discord / Telegram)"
      subtitle="Receba avisos instantâneos no celular quando tarefas longas (exportações ZIP, dockerização ou auditorias) terminarem."
    >
      <form onSubmit={handleSave} className={styles.form}>
        {loadError && (
          <Alert tone="danger" title="Não foi possível carregar as configurações atuais">
            {loadError}. Evite salvar alterações até confirmar os valores no servidor.
          </Alert>
        )}

        <Checkbox
          label="Ativar Notificações por Webhooks Locais"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />

        <Input
          label="URL do Webhook do Discord"
          placeholder="https://discord.com/api/webhooks/..."
          value={discordUrl}
          onChange={(event) => setDiscordUrl(event.target.value)}
          disabled={!enabled}
          autoComplete="off"
          spellCheck={false}
        />

        <div className={styles.fieldGrid}>
          <Input
            label="Token do Bot Telegram"
            type="password"
            placeholder="123456789:ABCdef..."
            value={telegramToken}
            onChange={(event) => setTelegramToken(event.target.value)}
            disabled={!enabled}
            autoComplete="off"
            spellCheck={false}
          />
          <Input
            label="Chat ID do Telegram"
            placeholder="Ex: -1001234567 ou 98765432"
            value={telegramChatId}
            onChange={(event) => setTelegramChatId(event.target.value)}
            disabled={!enabled}
            autoComplete="off"
          />
        </div>

        <fieldset className={styles.events}>
          <legend className={styles.legend}>Eventos que Disparam Notificação:</legend>
          {EVENT_OPTIONS.map((option) => (
            <Checkbox
              key={option.id}
              label={option.label}
              checked={events.includes(option.id)}
              onChange={(event) => toggleEvent(option.id, event.target.checked)}
              disabled={!enabled}
            />
          ))}
        </fieldset>

        <div className={styles.actions}>
          <Button
            type="button"
            onClick={() => void handleTest()}
            disabled={!enabled || testing}
            variant="secondary"
            size="sm"
          >
            <Send size={13} aria-hidden="true" />
            <span>{testing ? 'Testando...' : 'Testar Conexão'}</span>
          </Button>
          <Button type="submit" disabled={saving || !!loadError} variant="primary" size="sm">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{saving ? 'Salvando...' : 'Salvar Configuração'}</span>
          </Button>
        </div>
      </form>
    </Section>
  );
};
