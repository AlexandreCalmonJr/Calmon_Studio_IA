import { useEffect, useState } from 'react';
import { Plug } from 'lucide-react';
import {
  fetchWebhooksConfig,
  saveWebhooksConfig,
  testWebhooksNotification,
  type WebhooksConfig,
} from '../lib/integrations';
import { fetchIntegrationsStore, type IntegrationConnector } from '../lib/integrationsStore';
import { Alert, Badge, Button, Card, Field, Switch, Table, TableBody, TableHead, TableRow, Tabs, Td, TextInput, Th } from './ui';
import { INTEGRATIONS_CATALOG } from '../lib/integrationsCatalog';
import { PersonalChannelsPanel } from './PersonalChannelsPanel';

const EVENT_OPTIONS = [
  { id: 'export', label: 'Exportar Pacote ZIP' },
  { id: 'dockerize', label: 'Dockerização em 1 Clique' },
  { id: 'long_task', label: 'Tarefas Longas do Chat' },
] as const;

/**
 * Aba Integrações: webhooks de notificação (Discord/Telegram) sobre o
 * contrato real de `/system/webhooks` e o mapa dos conectores de apps.
 */
export function IntegrationsPanel() {
  const [config, setConfig] = useState<WebhooksConfig>({ enabled: false, events: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning'; message: string } | null>(
    null
  );
  const [tab, setTab] = useState<'webhooks' | 'conectores' | 'pessoais'>('webhooks');
  const [connectors, setConnectors] = useState<IntegrationConnector[]>([]);

  useEffect(() => {
    fetchIntegrationsStore()
      .then((store) => setConnectors(Array.isArray(store.connectors) ? store.connectors : []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchWebhooksConfig()
      .then((cfg) => {
        if (cancelled) return;
        setConfig({
          ...cfg,
          events: Array.isArray(cfg.events)
            ? cfg.events
            : EVENT_OPTIONS.map((option) => option.id),
        });
      })
      .catch((err) =>
        !cancelled &&
        setError(err instanceof Error ? err.message : 'Falha ao carregar integrações.')
      )
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const update = <K extends keyof WebhooksConfig>(key: K, value: WebhooksConfig[K]) =>
    setConfig((prev) => ({ ...prev, [key]: value }));

  const toggleEvent = (id: string, checked: boolean) =>
    update(
      'events',
      checked
        ? [...new Set([...(config.events ?? []), id])]
        : (config.events ?? []).filter((item) => item !== id)
    );

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const saved = await saveWebhooksConfig(config);
      setConfig((prev) => ({ ...prev, ...saved }));
      setFeedback({ tone: 'success', message: 'Integrações salvas com sucesso.' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar integrações.');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setError(null);
    setFeedback(null);
    try {
      const result = await testWebhooksNotification();
      setFeedback({
        tone: result.status === 'sent' ? 'success' : 'warning',
        message: result.message || 'Teste de notificação enviado.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao testar webhooks.');
    } finally {
      setTesting(false);
    }
  };

  const connectedNames = connectors
    .filter((connector) => connector.connected)
    .map((connector) => connector.name || connector.id);

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <Alert tone="danger" title="Integrações">
          {error}
        </Alert>
      ) : null}
      {feedback ? <Alert tone={feedback.tone}>{feedback.message}</Alert> : null}

      <Tabs<'webhooks' | 'conectores' | 'pessoais'>
        label="Seções de integrações"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'webhooks', label: 'Webhooks' },
          { id: 'conectores', label: 'Conectores de apps' },
          { id: 'pessoais', label: 'Google, WhatsApp & Telegram' },
        ]}
      />

      {tab === 'pessoais' ? (
        <PersonalChannelsPanel />
      ) : tab === 'webhooks' ? (
      <Card
        title="Webhooks de notificação"
        description="Avisos em Discord/Telegram quando tarefas longas terminam."
        actions={<Plug size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        {loading ? (
          <p className="m-0 text-[12px] text-[#7A756C]">Carregando configurações…</p>
        ) : (
          <form onSubmit={handleSave} className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="m-0 text-[12.5px] text-[#2C2A27]">Ativar webhooks locais</p>
                <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
                  Envia os eventos marcados para os destinos configurados.
                </p>
              </div>
              <Switch
                checked={Boolean(config.enabled)}
                onChange={(next) => update('enabled', next)}
                label="Ativar webhooks locais"
              />
            </div>

            <Field label="URL do Webhook do Discord" htmlFor="webhooks-discord-url">
              <TextInput
                id="webhooks-discord-url"
                placeholder="https://discord.com/api/webhooks/..."
                value={config.discord_url ?? ''}
                onChange={(event) => update('discord_url', event.target.value)}
                disabled={!config.enabled}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Field label="Token do Bot Telegram" htmlFor="webhooks-telegram-token">
                <TextInput
                  id="webhooks-telegram-token"
                  type="password"
                  placeholder="123456789:ABCdef..."
                  value={config.telegram_bot_token ?? ''}
                  onChange={(event) => update('telegram_bot_token', event.target.value)}
                  disabled={!config.enabled}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="Chat ID do Telegram" htmlFor="webhooks-telegram-chat">
                <TextInput
                  id="webhooks-telegram-chat"
                  placeholder="Ex: -1001234567"
                  value={config.telegram_chat_id ?? ''}
                  onChange={(event) => update('telegram_chat_id', event.target.value)}
                  disabled={!config.enabled}
                  autoComplete="off"
                />
              </Field>
            </div>

            <fieldset className="m-0 flex flex-wrap gap-x-4 gap-y-2 border-0 p-0">
              <legend className="mb-1 text-[12.5px] text-[#2C2A27]">
                Eventos que disparam notificação
              </legend>
              {EVENT_OPTIONS.map((option) => (
                <label
                  key={option.id}
                  className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[#4A4640]"
                >
                  <input
                    type="checkbox"
                    checked={(config.events ?? []).includes(option.id)}
                    disabled={!config.enabled}
                    onChange={(event) => toggleEvent(option.id, event.target.checked)}
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={testing || !config.enabled}
                onClick={() => void handleTest()}
              >
                {testing ? 'Testando…' : 'Testar conexão'}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                {saving ? 'Salvando…' : 'Salvar integrações'}
              </Button>
            </div>
          </form>
        )}
      </Card>
      ) : (
      <>
      <Card
        title="Extensões conectadas"
        description="Conectores de integração ativos nesta instância."
        actions={<Badge tone="neutral">{connectedNames.length}</Badge>}
      >
        <div className="flex flex-wrap gap-1.5">
          {connectedNames.length === 0 ? (
            <span className="text-[12px] text-[#7A756C]">Nenhum conector conectado.</span>
          ) : (
            connectedNames.map((name) => (
              <Badge key={name} tone="success">
                {name}
              </Badge>
            ))
          )}
        </div>
      </Card>
      <Card title="Conectores de apps" description="Mapa único de onde cada integração mora.">
        <div className="overflow-hidden rounded-xl border border-[#EAE6DF]">
          <Table>
            <TableHead>
              <tr>
                <Th>Integração</Th>
                <Th>Onde fica</Th>
                <Th>Superfície</Th>
              </tr>
            </TableHead>
            <TableBody>
              {INTEGRATIONS_CATALOG.map((item) => (
                <TableRow key={item.id}>
                  <Td>
                    <span className="font-medium text-[#1E1D1B]">{item.name}</span>
                    <span className="ml-1.5 text-[10.5px] text-[#8C877E]">{item.category}</span>
                  </Td>
                  <Td>{item.location}</Td>
                  <Td>
                    <Badge
                      tone={
                        item.surface === 'novo'
                          ? 'success'
                          : item.surface === 'ambos'
                            ? 'accent'
                            : 'neutral'
                      }
                    >
                      {item.surface}
                    </Badge>
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>
      </>
      )}
    </div>
  );
}
