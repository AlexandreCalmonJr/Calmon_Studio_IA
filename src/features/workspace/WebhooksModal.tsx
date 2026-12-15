import React, { useState, useEffect } from 'react';
import { Modal } from '../../shared/common/Modal';
import { Send, CheckCircle2 } from 'lucide-react';
import { fetchWebhooksConfig, saveWebhooksConfig, testWebhooksNotification } from '../../api';
import { notify } from '../../shared/common/Toast';
import { Alert, Button } from '../../components/ui';
import { FormField } from '../../components/ui/layout';
import styles from './WebhooksModal.module.css';

interface WebhooksModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const WebhooksModal: React.FC<WebhooksModalProps> = ({ isOpen, onClose }) => {
  const [enabled, setEnabled] = useState(false);
  const [discordUrl, setDiscordUrl] = useState('');
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [notifyOnExport, setNotifyOnExport] = useState(true);
  const [notifyOnDockerize, setNotifyOnDockerize] = useState(true);
  const [notifyOnLongTask, setNotifyOnLongTask] = useState(true);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      fetchWebhooksConfig()
        .then((cfg) => {
          setLoadError(null);
          if (cfg) {
            setEnabled(Boolean(cfg.enabled));
            setDiscordUrl(cfg.discord_webhook_url || '');
            setTelegramToken(cfg.telegram_bot_token || '');
            setTelegramChatId(cfg.telegram_chat_id || '');
            if (cfg.notify_on_export !== undefined) setNotifyOnExport(cfg.notify_on_export);
            if (cfg.notify_on_dockerize !== undefined) setNotifyOnDockerize(cfg.notify_on_dockerize);
            if (cfg.notify_on_long_task !== undefined) setNotifyOnLongTask(cfg.notify_on_long_task);
          }
        })
        .catch((error) => setLoadError(error instanceof Error ? error.message : 'Falha ao carregar webhooks.'));
    }
  }, [isOpen]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveWebhooksConfig({
        enabled,
        discord_webhook_url: discordUrl.trim(),
        telegram_bot_token: telegramToken.trim(),
        telegram_chat_id: telegramChatId.trim(),
        notify_on_export: notifyOnExport,
        notify_on_dockerize: notifyOnDockerize,
        notify_on_long_task: notifyOnLongTask,
      });
      notify('Configurações de Webhook salvas com sucesso!', 'success');
      onClose();
    } catch (err: any) {
      notify(`Erro ao salvar webhooks: ${err.message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await testWebhooksNotification();
      if (res.sent) {
        notify(`Notificação enviada com sucesso para: ${res.channels.join(', ')}!`, 'success');
      } else {
        notify(`Falha no envio de teste: ${res.errors?.join('; ') || res.reason || 'Verifique as credenciais'}`, 'error');
      }
    } catch (err: any) {
      notify(`Erro ao testar webhook: ${err.message}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Notificações & Webhooks (Discord / Telegram)">
      <form onSubmit={handleSave} className={styles.form}>
        {loadError && (
          <Alert tone="danger" title="Não foi possível carregar as configurações atuais">
            {loadError}. Evite salvar alterações até confirmar os valores no servidor.
          </Alert>
        )}
        <p className={styles.intro}>
          Receba avisos instantâneos no seu celular quando tarefas longas (exportações ZIP, dockerização ou auditorias de segurança) forem concluídas.
        </p>

        {/* Ativação Geral */}
        <label className={styles.enableRow} data-enabled={enabled}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className={styles.enableCheckbox}
          />
          <span className={styles.enableLabel}>Ativar Notificações por Webhooks Locais</span>
        </label>

        {/* Discord */}
        <FormField id="webhooks-discord-url" label="URL do Webhook do Discord">
          <input
            id="webhooks-discord-url"
            type="text"
            placeholder="https://discord.com/api/webhooks/..."
            value={discordUrl}
            onChange={(e) => setDiscordUrl(e.target.value)}
            disabled={!enabled}
            className={styles.control}
          />
        </FormField>

        {/* Telegram */}
        <div className={styles.fieldGrid}>
          <FormField id="webhooks-telegram-token" label="Token do Bot Telegram">
            <input
              id="webhooks-telegram-token"
              type="text"
              placeholder="123456789:ABCdef..."
              value={telegramToken}
              onChange={(e) => setTelegramToken(e.target.value)}
              disabled={!enabled}
              className={styles.control}
            />
          </FormField>
          <FormField id="webhooks-telegram-chat-id" label="Chat ID do Telegram">
            <input
              id="webhooks-telegram-chat-id"
              type="text"
              placeholder="Ex: -1001234567 ou 98765432"
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
              disabled={!enabled}
              className={styles.control}
            />
          </FormField>
        </div>

        {/* Eventos selecionáveis */}
        <div className={styles.events}>
          <span className={styles.eventsTitle}>Eventos que Disparam Notificação:</span>
          <div className={styles.eventRow}>
            <label className={styles.eventLabel}>
              <input type="checkbox" checked={notifyOnExport} onChange={(e) => setNotifyOnExport(e.target.checked)} disabled={!enabled} />
              <span>Exportar Pacote ZIP</span>
            </label>
            <label className={styles.eventLabel}>
              <input type="checkbox" checked={notifyOnDockerize} onChange={(e) => setNotifyOnDockerize(e.target.checked)} disabled={!enabled} />
              <span>Dockerização em 1 Clique</span>
            </label>
            <label className={styles.eventLabel}>
              <input type="checkbox" checked={notifyOnLongTask} onChange={(e) => setNotifyOnLongTask(e.target.checked)} disabled={!enabled} />
              <span>Tarefas Longas do Chat</span>
            </label>
          </div>
        </div>

        {/* Botões de Ação */}
        <div className={styles.actions}>
          <Button
            type="button"
            onClick={handleTest}
            disabled={!enabled || testing}
            variant="secondary"
            size="sm"
          >
            <Send size={13} aria-hidden="true" />
            <span>{testing ? 'Testando...' : 'Testar Conexão'}</span>
          </Button>

          <div className={styles.actionsRight}>
            <Button type="button" onClick={onClose} variant="ghost" size="sm">
              Cancelar
            </Button>
            <Button type="submit" disabled={saving || !!loadError} variant="primary" size="sm">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{saving ? 'Salvando...' : 'Salvar Configuração'}</span>
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
