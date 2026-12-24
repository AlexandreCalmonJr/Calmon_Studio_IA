import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  KeyRound,
  MessageCircle,
  Play,
  Send,
  Trash2,
} from 'lucide-react';
import {
  clearPersonalChannel,
  fetchPersonalChannels,
  savePersonalChannel,
  testPersonalChannel,
  type PersonalChannelId,
  type PersonalChannelStatus,
} from '../lib/personalChannels';
import { Alert, Badge, Button, Card, Field, Spinner, TextInput } from './ui';

type Feedback = {
  tone: 'success' | 'danger' | 'warning' | 'info';
  title?: string;
  message: string;
} | null;

const CHANNEL_ICONS: Record<PersonalChannelId, typeof KeyRound> = {
  google: KeyRound,
  whatsapp: MessageCircle,
  telegram: Send,
};

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * Configuração por interface das contas pessoais do assistente: Google
 * (Gmail/Agenda), WhatsApp Cloud API e Telegram. Os valores são criptografados
 * no cérebro SQLite — nenhuma variável de ambiente é necessária.
 */
export function PersonalChannelsPanel() {
  const [channels, setChannels] = useState<PersonalChannelStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<PersonalChannelId | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchPersonalChannels();
      setChannels(Array.isArray(data.channels) ? data.channels : []);
    } catch (reason) {
      setLoadError(errorMessage(reason, 'Falha ao carregar as credenciais dos canais.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setDraft = (channel: PersonalChannelId, key: string, value: string) =>
    setDrafts((prev) => ({
      ...prev,
      [channel]: { ...(prev[channel] || {}), [key]: value },
    }));

  const handleSave = async (channel: PersonalChannelStatus) => {
    const values: Record<string, string> = {};
    for (const field of channel.fields) {
      const raw = (drafts[channel.id]?.[field.key] ?? '').trim();
      if (raw) values[field.key] = raw;
    }
    if (Object.keys(values).length === 0) {
      setFeedback({
        tone: 'warning',
        message: 'Preencha ao menos um campo antes de salvar.',
      });
      return;
    }
    setBusy(`save:${channel.id}`);
    setFeedback(null);
    try {
      const result = await savePersonalChannel(channel.id, values);
      setChannels(result.channels);
      setDrafts((prev) => ({ ...prev, [channel.id]: {} }));
      setFeedback({
        tone: 'success',
        message: `Credenciais de ${channel.label} salvas com criptografia no backend.`,
      });
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        title: 'Falha ao salvar',
        message: errorMessage(reason, 'Não foi possível salvar as credenciais do canal.'),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleTest = async (channel: PersonalChannelStatus) => {
    setBusy(`test:${channel.id}`);
    setFeedback(null);
    try {
      const result = await testPersonalChannel(channel.id);
      setTestResults((prev) => ({
        ...prev,
        [channel.id]: { ok: result.ok, message: result.message },
      }));
    } catch (reason) {
      setTestResults((prev) => ({
        ...prev,
        [channel.id]: {
          ok: false,
          message: errorMessage(reason, 'Falha ao testar as credenciais do canal.'),
        },
      }));
    } finally {
      setBusy(null);
    }
  };

  const handleClear = async (channel: PersonalChannelStatus) => {
    if (confirmClear !== channel.id) {
      setConfirmClear(channel.id);
      return;
    }
    setBusy(`clear:${channel.id}`);
    setFeedback(null);
    try {
      const result = await clearPersonalChannel(channel.id);
      setChannels(result.channels);
      setDrafts((prev) => ({ ...prev, [channel.id]: {} }));
      setConfirmClear(null);
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[channel.id];
        return next;
      });
      setFeedback({
        tone: 'info',
        message: `Credenciais de ${channel.label} removidas.`,
      });
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        title: 'Falha ao remover',
        message: errorMessage(reason, 'Não foi possível remover as credenciais do canal.'),
      });
    } finally {
      setBusy(null);
    }
  };

  if (loading && channels.length === 0) {
    return (
      <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
        <Spinner label="Carregando canais" /> Carregando canais pessoais…
      </div>
    );
  }

  if (loadError) {
    return (
      <Alert tone="danger" title="Canais pessoais indisponíveis">
        <div className="flex flex-wrap items-center gap-2">
          <span>{loadError}</span>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Tentar novamente
          </Button>
        </div>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {feedback ? (
        <Alert tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Alert>
      ) : null}

      <Alert tone="info" title="Configuração pela interface">
        As credenciais ficam criptografadas no cérebro local (SQLite) e valem
        imediatamente para o assistente e o Modo Live. Variáveis de ambiente ainda
        funcionam como fallback, mas não são necessárias.
      </Alert>

      {channels.map((channel) => {
        const Icon = CHANNEL_ICONS[channel.id] ?? KeyRound;
        return (
          <Card
            key={channel.id}
            title={
              <span className="inline-flex items-center gap-1.5">
                <Icon size={14} aria-hidden="true" className="text-[#8C877E]" />
                {channel.label}
              </span>
            }
            description={channel.description}
            actions={
              <Badge tone={channel.configured ? 'success' : 'neutral'}>
                {channel.configured
                  ? channel.stored
                    ? 'Configurado'
                    : 'Via ambiente'
                  : 'Não configurado'}
              </Badge>
            }
          >
            <div className="flex flex-col gap-3.5">
              <div className="flex flex-wrap gap-1.5">
                {channel.capabilities.map((capability) => (
                  <Badge key={capability} tone="neutral">
                    {capability}
                  </Badge>
                ))}
              </div>

              <p className="m-0 text-[11.5px] leading-relaxed text-[#7A756C]">
                {channel.needs}
              </p>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {channel.fields.map((field) => (
                  <Field
                    key={field.key}
                    label={field.label}
                    htmlFor={`channel-${channel.id}-${field.key}`}
                    hint={
                      field.configured
                        ? `${field.source === 'interface' ? 'Salvo na interface' : 'Via ambiente'}: ${field.masked}${field.hint ? ` · ${field.hint}` : ''}`
                        : field.hint
                    }
                  >
                    <TextInput
                      id={`channel-${channel.id}-${field.key}`}
                      type={field.secret ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        field.configured
                          ? 'Deixe vazio para manter o valor salvo'
                          : field.secret
                            ? 'Cole o valor aqui'
                            : 'Informe o valor'
                      }
                      value={drafts[channel.id]?.[field.key] ?? ''}
                      onChange={(event) => setDraft(channel.id, field.key, event.target.value)}
                      disabled={busy !== null}
                    />
                  </Field>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSave(channel)}
                  disabled={busy !== null}
                  icon={
                    busy === `save:${channel.id}` ? (
                      <Spinner label="Salvando" className="h-3 w-3 text-white" />
                    ) : (
                      <Check size={13} aria-hidden="true" />
                    )
                  }
                >
                  {busy === `save:${channel.id}` ? 'Salvando…' : 'Salvar credenciais'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleTest(channel)}
                  disabled={busy !== null}
                  icon={
                    busy === `test:${channel.id}` ? (
                      <Spinner label="Testando" className="h-3 w-3" />
                    ) : (
                      <Play size={13} aria-hidden="true" />
                    )
                  }
                >
                  {busy === `test:${channel.id}` ? 'Testando…' : 'Testar conexão'}
                </Button>
                {channel.stored ? (
                  <Button
                    variant={confirmClear === channel.id ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => void handleClear(channel)}
                    disabled={busy !== null}
                    icon={<Trash2 size={13} aria-hidden="true" />}
                  >
                    {confirmClear === channel.id ? 'Confirmar remoção?' : 'Remover credenciais'}
                  </Button>
                ) : null}
                <a
                  href={channel.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-[#7A756C] hover:text-[#1E1D1B] hover:underline"
                >
                  Documentação <ExternalLink size={11} aria-hidden="true" />
                </a>
              </div>

              {testResults[channel.id] ? (
                <Alert
                  tone={testResults[channel.id].ok ? 'success' : 'danger'}
                  title={
                    testResults[channel.id].ok ? 'Conexão validada' : 'Falha no teste'
                  }
                >
                  {testResults[channel.id].message}
                </Alert>
              ) : null}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
