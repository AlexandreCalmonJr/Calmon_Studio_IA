import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Bell,
  Check,
  CheckCircle2,
  Cpu,
  Download,
  Laptop,
  Lock,
  Mic,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  CompanionHubState,
  PushBridgeConfig,
  VoiceBriefingResponse,
  decideRemoteCommand,
  enqueueRemoteCommand,
  fetchCompanionScript,
  fetchCompanionState,
  fetchPushConfig,
  fetchVoiceBriefing,
  regenerateCompanionPairing,
  sendTestPushNotification,
  updatePushConfig,
} from '../../services/api';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { useOfflineQueue } from '../../shared/network/useOfflineQueue';
import { notify } from '../../shared/common/Toast';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  Segmented,
  Select,
} from '../../components/ui';
import {
  EmptyState,
  FormField,
  Grid,
  Page,
  PageHeader,
  Section,
  Toolbar,
} from '../../components/ui/layout';
import styles from './CompanionHubView.module.css';

type CompanionTab = 'companion' | 'voice' | 'push' | 'offline';

interface CompanionHubViewProps {
  onOpenVoiceHud: () => void;
  onNavigate: (tab: string) => void;
}

const COMPANION_TABS: Array<{ id: CompanionTab; label: string }> = [
  { id: 'companion', label: 'Desktop Companion & QR' },
  { id: 'voice', label: 'Voz & Fila Offline' },
  { id: 'push', label: 'Push & Telegram' },
  { id: 'offline', label: 'PWA & Instalar App' },
];

const PUSH_CHANNELS: Array<[keyof PushBridgeConfig['channels'], string]> = [
  ['task_completed', 'Tarefa ou fluxo concluído'],
  ['assistant_message', 'Recado João ↔ Maria'],
  ['sentinel_alert', 'Incidente Kira Sentinela'],
  ['approval_required', 'Aprovação pendente'],
];

export const CompanionHubView: React.FC<CompanionHubViewProps> = ({
  onOpenVoiceHud,
  onNavigate,
}) => {
  const { assistantName } = useAssistantIdentity();
  const { isOnline, queue, syncing, addCommand, removeCommand, syncNow } = useOfflineQueue();

  const [activeTab, setActiveTab] = useState<CompanionTab>('companion');
  const [companionState, setCompanionState] = useState<CompanionHubState | null>(null);
  const [pushConfig, setPushConfig] = useState<PushBridgeConfig | null>(null);
  const [briefing, setBriefing] = useState<VoiceBriefingResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);

  // Remote command form
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [remoteCommandInput, setRemoteCommandInput] = useState('');
  const [sendingCmd, setSendingCmd] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [downloadingScript, setDownloadingScript] = useState(false);

  // Push form
  const [telegramChatId, setTelegramChatId] = useState('');
  const [telegramToken, setTelegramToken] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [browserPushPerm, setBrowserPushPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  // Offline queue manual entry
  const [offlineDraft, setOfflineDraft] = useState('');

  const loadAll = async () => {
    try {
      const [comp, push, brief] = await Promise.all([
        fetchCompanionState(),
        fetchPushConfig(),
        fetchVoiceBriefing(),
      ]);
      setCompanionState(comp);
      setSelectedDeviceId((curr) => curr || comp.devices[0]?.id || '');
      setPushConfig(push);
      setTelegramChatId(push.telegram_chat_id || '');
      setWebhookUrl(push.webhook_url || '');
      setBriefing(brief);
    } catch (err: any) {
      notify(err?.message || 'Falha ao carregar Central Voz & Companion.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!companionState?.qr_payload) return;
    QRCode.toDataURL(companionState.qr_payload, {
      width: 184,
      margin: 2,
      color: { dark: '#0b0d12', light: '#f8fafc' }, // ds-allow-literal: QR exige contraste próprio
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [companionState?.qr_payload]);

  const handleRegenerateQr = async () => {
    setPairingBusy(true);
    try {
      const next = await regenerateCompanionPairing();
      setCompanionState(next);
      notify(`Novo código de pareamento gerado: ${next.pairing_code}`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao gerar novo QR Code.', 'error');
    } finally {
      setPairingBusy(false);
    }
  };

  const handleDownloadCompanionScript = async () => {
    setDownloadingScript(true);
    try {
      const device = companionState?.devices.find((d) => d.id === selectedDeviceId);
      const data = await fetchCompanionScript(device?.name || 'Notebook Principal');
      const blob = new Blob([data.script], { type: 'text/javascript;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || 'calmon-companion.mjs';
      a.click();
      URL.revokeObjectURL(url);
      notify('Script calmon-companion.mjs baixado! Execute com: node calmon-companion.mjs', 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao exportar script do Companion.', 'error');
    } finally {
      setDownloadingScript(false);
    }
  };

  const handleSendRemoteCommand = async () => {
    const cmd = remoteCommandInput.trim();
    if (!cmd) return;
    if (!isOnline) {
      addCommand(cmd, 'companion');
      setRemoteCommandInput('');
      notify('Sem conexão: comando enfileirado na Fila Offline para envio automático.', 'warning');
      return;
    }
    setSendingCmd(true);
    try {
      const res = await enqueueRemoteCommand({
        device_id: selectedDeviceId || undefined,
        command: cmd,
        source: 'mobile_pwa',
      });
      setCompanionState(res.state);
      setRemoteCommandInput('');
      notify(
        res.command.status === 'pending_approval'
          ? 'Comando sensível enfileirado aguardando sua aprovação em 1 toque.'
          : 'Comando executado no Desktop Companion!',
        'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Falha ao enviar comando remoto.', 'error');
    } finally {
      setSendingCmd(false);
    }
  };

  const handleDecideRemoteCommand = async (id: string, decision: 'approve' | 'reject') => {
    setDecidingId(id);
    try {
      const res = await decideRemoteCommand(id, decision);
      setCompanionState(res.state);
      notify(
        decision === 'approve'
          ? 'Comando remoto aprovado e executado no notebook!'
          : 'Comando remoto pausado e cancelado.',
        'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Falha ao decidir comando remoto.', 'error');
    } finally {
      setDecidingId(null);
    }
  };

  const handleRequestBrowserPush = async () => {
    if (typeof Notification === 'undefined') {
      notify('Este navegador não suporta notificações Web Push.', 'warning');
      return;
    }
    const perm = await Notification.requestPermission();
    setBrowserPushPerm(perm);
    notify(
      perm === 'granted'
        ? 'Notificações Web Push autorizadas neste dispositivo!'
        : 'Permissão de notificação não concedida no navegador.',
      perm === 'granted' ? 'success' : 'warning'
    );
  };

  const handleSavePushConfig = async () => {
    if (!pushConfig) return;
    setPushBusy(true);
    try {
      const next = await updatePushConfig({
        web_push_enabled: pushConfig.web_push_enabled,
        telegram_enabled: pushConfig.telegram_enabled,
        telegram_chat_id: telegramChatId,
        telegram_bot_token: telegramToken.trim() || undefined,
        webhook_url: webhookUrl,
        channels: pushConfig.channels,
      });
      setPushConfig(next);
      setTelegramToken('');
      notify('Configurações de Push & Ponte Telegram salvas!', 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao salvar canais de Push.', 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendTestPush = async () => {
    setPushBusy(true);
    try {
      const res = await sendTestPushNotification({
        channel: 'task_completed',
        title: `${assistantName} AI Hub · Alerta em Tempo Real`,
        body: 'Push validado! Você será avisado sobre tarefas concluídas, recados e aprovações.',
      });
      setPushConfig(res.config);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(res.notification.title, {
            body: res.notification.body,
            icon: '/pwa-192x192.png',
          });
        } catch {
          // ignore headless notification limit
        }
      }
      notify(`Notificação entregue via ${res.notification.delivered_via.join(', ')}!`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao enviar Push de teste.', 'error');
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <Page width="wide" className={styles.view}>
      <PageHeader
        icon={<Smartphone size={18} aria-hidden="true" />}
        title="Voz & Desktop Companion"
        subtitle={`Comando de voz "Ei ${assistantName}", pareamento PC ↔ Celular via QR Code, Web Push/Telegram e fila offline.`}
        actions={
          <div className={styles.headerActions}>
            <Button type="button" onClick={onOpenVoiceHud} variant="primary" size="sm">
              <Mic size={14} aria-hidden="true" /> Abrir Voz &ldquo;Ei {assistantName}&rdquo;
            </Button>
            <Segmented
              options={COMPANION_TABS}
              value={activeTab}
              onChange={(next) => setActiveTab(next as CompanionTab)}
              aria-label="Módulos Voz e Companion"
              size="sm"
              className={styles.tabs}
            />
          </div>
        }
      />

      {loading ? (
        <Alert tone="info">
          Sincronizando Desktop Companion, canais Push e HUD de Voz…
        </Alert>
      ) : (
        <>
          {/* TAB 1: DESKTOP COMPANION & QR CODE */}
          {activeTab === 'companion' && companionState && (
            <div className={styles.tabContent}>
              <Grid minItemWidth="wide" gap="md">
                {companionState.devices.map((dev) => (
                  <Section
                    key={dev.id}
                    panel
                    headingLevel={2}
                    className={styles.card}
                    icon={<Laptop size={17} aria-hidden="true" />}
                    title={dev.name}
                    subtitle={`${dev.owner} · ${dev.platform}`}
                    actions={
                      <Badge tone={dev.status === 'online' ? 'success' : 'warning'}>
                        {dev.status === 'online' ? 'Online' : 'Em espera'}
                      </Badge>
                    }
                  >
                    <div className={styles.telemetryGrid}>
                      <div className={styles.metricBox}>
                        <span className={styles.metricLabel}>CPU</span>
                        <strong className={`tabular-nums ${styles.metricValue}`}>
                          {dev.cpu_percent}%
                        </strong>
                      </div>
                      <div className={styles.metricBox}>
                        <span className={styles.metricLabel}>RAM ({dev.ram_total_gb} GB)</span>
                        <strong className={`tabular-nums ${styles.metricValue}`}>
                          {dev.ram_percent}%
                        </strong>
                      </div>
                      <div className={styles.metricBox}>
                        <span className={styles.metricLabel}>Ollama Local</span>
                        <strong
                          className={styles.metricValue}
                          data-tone={dev.ollama_online ? 'success' : 'muted'}
                        >
                          {dev.ollama_online ? 'Conectado' : 'Pausado'}
                        </strong>
                      </div>
                      <div className={styles.metricBox}>
                        <span className={styles.metricLabel}>Vault Lock</span>
                        <strong
                          className={styles.metricValue}
                          data-tone={dev.vault_locked ? 'warning' : 'success'}
                        >
                          {dev.vault_locked ? 'Travado' : 'Aberto'}
                        </strong>
                      </div>
                    </div>

                    <div className={styles.deviceFooter}>
                      <span>
                        <Cpu size={12} aria-hidden="true" className={styles.inlineIcon} />
                        {dev.gpu_name} ({dev.vram_gb} GB VRAM)
                      </span>
                      <span className={styles.deviceModels}>
                        {dev.ollama_models.join(', ') || 'Sem modelos locais'}
                      </span>
                    </div>
                  </Section>
                ))}
              </Grid>

              {/* QR Pairing + Fila de Comandos Remotos */}
              <Grid minItemWidth="wide" gap="lg">
                {/* Pareamento QR + Export Script */}
                <Section
                  panel
                  headingLevel={2}
                  className={styles.card}
                  icon={<QrCode size={16} aria-hidden="true" />}
                  title="Pareamento PC ↔ Celular & Pacote Companion"
                  actions={
                    <Button
                      type="button"
                      onClick={handleRegenerateQr}
                      disabled={pairingBusy}
                      variant="secondary"
                      size="sm"
                    >
                      <RefreshCw size={13} aria-hidden="true" />{' '}
                      {pairingBusy ? 'Gerando...' : 'Novo Código'}
                    </Button>
                  }
                >
                  <div className={styles.pairingRow}>
                    <div className={styles.qrBox}>
                      {qrDataUrl ? (
                        <img
                          src={qrDataUrl}
                          alt={`QR Code de pareamento ${companionState.pairing_code}`}
                          width={168}
                          height={168}
                          className={styles.qrImage}
                        />
                      ) : (
                        <div className={styles.qrPlaceholder}>Gerando QR...</div>
                      )}
                    </div>

                    <div className={styles.pairingInfo}>
                      <div>
                        <div className={styles.metricLabel}>Código de Pareamento Ativo</div>
                        <div className={styles.pairingCode}>{companionState.pairing_code}</div>
                      </div>
                      <p className={styles.mutedText}>
                        Escaneie no celular PWA ou execute o agente leve em segundo plano no seu PC
                        e no notebook da sua esposa para telemetria real, ponte Ollama e comandos
                        remotos.
                      </p>
                      <div className={styles.rowWrap}>
                        <Button
                          type="button"
                          onClick={handleDownloadCompanionScript}
                          disabled={downloadingScript}
                          variant="primary"
                          size="sm"
                        >
                          <Download size={14} aria-hidden="true" />
                          {downloadingScript ? 'Exportando...' : 'Baixar calmon-companion.mjs'}
                        </Button>
                      </div>
                      <code className={styles.codeSnippet}>node calmon-companion.mjs</code>
                    </div>
                  </div>
                </Section>

                {/* Comandos Remotos PC <-> Celular */}
                <Section
                  panel
                  headingLevel={2}
                  className={styles.card}
                  icon={<Terminal size={16} aria-hidden="true" />}
                  title="Fila de Comandos Remotos (Sob Matriz de Permissões)"
                >
                  <Toolbar label="Enviar comando remoto" className={styles.commandForm}>
                    <Select
                      aria-label="Selecionar notebook de destino"
                      value={selectedDeviceId}
                      onChange={(e) => setSelectedDeviceId(e.target.value)}
                      containerClassName={styles.deviceSelect}
                    >
                      {companionState.devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                    <Input
                      type="text"
                      value={remoteCommandInput}
                      onChange={(e) => setRemoteCommandInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSendRemoteCommand();
                        }
                      }}
                      placeholder="Ex.: Rodar testes no projeto ou checar modelos Ollama..."
                      aria-label="Comando remoto para o Desktop Companion"
                      containerClassName={styles.grow}
                    />
                    <Button
                      type="button"
                      onClick={handleSendRemoteCommand}
                      disabled={sendingCmd || !remoteCommandInput.trim()}
                      variant="primary"
                      size="sm"
                    >
                      <Send size={13} aria-hidden="true" /> Enviar
                    </Button>
                  </Toolbar>

                  {companionState.commands.length === 0 ? (
                    <EmptyState
                      compact
                      title="Nenhum comando remoto"
                      description="Os comandos enviados do celular aparecem aqui com o estado de aprovação."
                    />
                  ) : (
                    <div className={styles.scrollList}>
                      {companionState.commands.map((cmd) => (
                        <div key={cmd.id} className={styles.subCard}>
                          <div className={styles.subCardHead}>
                            <div>
                              <div className={styles.subCardTitle}>{cmd.command}</div>
                              <div className={styles.subCardMeta}>
                                {cmd.device_name} · origem: {cmd.source}
                              </div>
                            </div>
                            <Badge
                              tone={
                                cmd.status === 'executed'
                                  ? 'success'
                                  : cmd.status === 'pending_approval'
                                    ? 'warning'
                                    : 'danger'
                              }
                            >
                              {cmd.status === 'executed'
                                ? 'Executado'
                                : cmd.status === 'pending_approval'
                                  ? 'Aguardando Aprovação'
                                  : 'Cancelado'}
                            </Badge>
                          </div>

                          {cmd.output && <div className={styles.commandOutput}>{cmd.output}</div>}

                          {cmd.status === 'pending_approval' && (
                            <div className={styles.commandActions}>
                              <Button
                                type="button"
                                onClick={() => void handleDecideRemoteCommand(cmd.id, 'approve')}
                                disabled={decidingId === cmd.id}
                                variant="success"
                                size="sm"
                              >
                                <Check size={13} aria-hidden="true" /> Aprovar & Executar
                              </Button>
                              <Button
                                type="button"
                                onClick={() => void handleDecideRemoteCommand(cmd.id, 'reject')}
                                disabled={decidingId === cmd.id}
                                variant="danger"
                                size="sm"
                              >
                                <X size={13} aria-hidden="true" /> Pausar
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Section>
              </Grid>
            </div>
          )}

          {/* TAB 2: VOZ "EI [NOME]" & FILA OFFLINE */}
          {activeTab === 'voice' && (
            <Grid minItemWidth="wide" gap="lg">
              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={<Mic size={16} aria-hidden="true" />}
                title={`Ativação Dinâmica "Ei ${assistantName}" & Briefing Diário`}
              >
                <p className={styles.mutedText}>
                  Acione o HUD animado com sinal sonoro (chime), escuta por voz, saudação
                  contextual, prática de inglês falado e envio de fotos da câmera ou PDFs direto
                  pelo celular.
                </p>

                {briefing && (
                  <div className={styles.briefingBox}>
                    <div className={styles.briefingGreeting}>{briefing.greeting}</div>
                    <p className={styles.briefingLine}>{briefing.briefing_line}</p>
                  </div>
                )}

                <div className={styles.rowWrap}>
                  <Button type="button" onClick={onOpenVoiceHud} variant="primary" size="sm">
                    <Mic size={14} aria-hidden="true" /> Iniciar Sessão de Voz &ldquo;Ei{' '}
                    {assistantName}&rdquo;
                  </Button>
                </div>
              </Section>

              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={
                  isOnline ? (
                    <Wifi size={16} aria-hidden="true" />
                  ) : (
                    <WifiOff size={16} aria-hidden="true" />
                  )
                }
                title={`Fila Offline do PWA (${queue.length})`}
                actions={
                  <Button
                    type="button"
                    onClick={async () => {
                      const res = await syncNow();
                      notify(
                        res.synced > 0
                          ? `${res.synced} comando(s) sincronizado(s) com o servidor!`
                          : 'Nenhum comando pendente na fila offline.',
                        'success'
                      );
                      void loadAll();
                    }}
                    disabled={syncing || queue.length === 0}
                    variant="secondary"
                    size="sm"
                  >
                    <RefreshCw size={13} aria-hidden="true" />{' '}
                    {syncing ? 'Sincronizando...' : 'Sincronizar Agora'}
                  </Button>
                }
              >
                <p className={styles.mutedText}>
                  Quando o celular ficar sem sinal, grave comandos aqui ou no Modo Voz — assim que a
                  conexão voltar, o PWA dispara tudo automaticamente para o Desktop Companion.
                </p>

                <Toolbar label="Adicionar comando à fila offline">
                  <Input
                    type="text"
                    value={offlineDraft}
                    onChange={(e) => setOfflineDraft(e.target.value)}
                    placeholder="Gravar comando na fila offline (ex.: Gerar resumo financeiro)..."
                    aria-label="Comando para fila offline"
                    containerClassName={styles.grow}
                  />
                  <Button
                    type="button"
                    onClick={() => {
                      if (!offlineDraft.trim()) return;
                      addCommand(offlineDraft.trim(), 'companion');
                      setOfflineDraft('');
                      notify('Comando gravado na Fila Offline do dispositivo.', 'success');
                    }}
                    disabled={!offlineDraft.trim()}
                    variant="secondary"
                    size="sm"
                  >
                    Gravar na Fila
                  </Button>
                </Toolbar>

                <div className={styles.queueList}>
                  {queue.length === 0 ? (
                    <div className={styles.queueEmpty}>
                      Fila offline vazia — tudo sincronizado em tempo real.
                    </div>
                  ) : (
                    queue.map((item) => (
                      <div key={item.id} className={`${styles.subCard} ${styles.subCardRow}`}>
                        <div>
                          <div className={styles.subCardTitle}>{item.text}</div>
                          <div className={styles.subCardMeta}>
                            destino: {item.target} ·{' '}
                            {new Date(item.createdAt).toLocaleTimeString('pt-BR')}
                          </div>
                        </div>
                        <IconButton
                          type="button"
                          onClick={() => removeCommand(item.id)}
                          size="xs"
                          icon={<X size={13} aria-hidden="true" />}
                          aria-label="Remover item da fila"
                        />
                      </div>
                    ))
                  )}
                </div>
              </Section>
            </Grid>
          )}

          {/* TAB 3: PUSH & TELEGRAM */}
          {activeTab === 'push' && pushConfig && (
            <Grid minItemWidth="wide" gap="lg">
              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={<Bell size={16} aria-hidden="true" />}
                title="Canais Web Push & Ponte Telegram / Webhook"
                actions={
                  <Button
                    type="button"
                    onClick={handleRequestBrowserPush}
                    variant="secondary"
                    size="sm"
                  >
                    {browserPushPerm === 'granted'
                      ? 'Web Push Autorizado'
                      : 'Autorizar Push no Navegador'}
                  </Button>
                }
              >
                <div className={styles.checkGrid}>
                  {PUSH_CHANNELS.map(([key, label]) => (
                    <Checkbox
                      key={key}
                      checked={Boolean(pushConfig.channels[key])}
                      onChange={(e) =>
                        setPushConfig((prev) =>
                          prev
                            ? { ...prev, channels: { ...prev.channels, [key]: e.target.checked } }
                            : prev
                        )
                      }
                      label={label}
                    />
                  ))}
                </div>

                <div className={styles.pushForm}>
                  <Checkbox
                    checked={pushConfig.telegram_enabled}
                    onChange={(e) =>
                      setPushConfig((prev) =>
                        prev ? { ...prev, telegram_enabled: e.target.checked } : prev
                      )
                    }
                    label="Ativar Ponte Telegram para alertas no celular"
                  />

                  <div className={styles.formGrid2}>
                    <FormField id="companion-telegram-chat-id" label="Telegram Chat ID">
                      <Input
                        id="companion-telegram-chat-id"
                        type="text"
                        value={telegramChatId}
                        onChange={(e) => setTelegramChatId(e.target.value)}
                        placeholder="ex.: 582910442"
                        className={styles.monoInput}
                      />
                    </FormField>
                    <FormField
                      id="companion-telegram-token"
                      label={`Bot Token ${pushConfig.telegram_bot_masked ? `(${pushConfig.telegram_bot_masked})` : ''}`}
                    >
                      <Input
                        id="companion-telegram-token"
                        type="password"
                        value={telegramToken}
                        onChange={(e) => setTelegramToken(e.target.value)}
                        placeholder="Opcional · criptografado no servidor"
                        className={styles.monoInput}
                      />
                    </FormField>
                  </div>

                  <FormField
                    id="companion-webhook-url"
                    label="Webhook Externo (Opcional — n8n, Discord, Slack)"
                  >
                    <Input
                      id="companion-webhook-url"
                      type="url"
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://hooks.exemplo.com/calmon"
                      className={styles.monoInput}
                    />
                  </FormField>
                </div>

                <div className={styles.rowWrap}>
                  <Button
                    type="button"
                    onClick={handleSavePushConfig}
                    disabled={pushBusy}
                    variant="primary"
                    size="sm"
                  >
                    Salvar Canais
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSendTestPush}
                    disabled={pushBusy}
                    variant="secondary"
                    size="sm"
                  >
                    <Bell size={13} aria-hidden="true" /> Enviar Push de Teste
                  </Button>
                </div>
              </Section>

              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={<CheckCircle2 size={16} aria-hidden="true" />}
                title={`Histórico de Notificações Entregues (${pushConfig.recent_notifications.length})`}
              >
                {pushConfig.recent_notifications.length === 0 ? (
                  <EmptyState
                    compact
                    title="Nenhuma notificação entregue"
                    description="Envie um Push de teste para validar os canais configurados."
                  />
                ) : (
                  <div className={styles.scrollList}>
                    {pushConfig.recent_notifications.map((n) => (
                      <div key={n.id} className={styles.subCard}>
                        <div className={styles.notificationHead}>
                          <strong className={styles.subCardTitle}>{n.title}</strong>
                          <span className={styles.timestamp}>
                            {new Date(n.created_at).toLocaleTimeString('pt-BR', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className={styles.notificationBody}>{n.body}</p>
                        <div className={styles.notificationVia}>
                          Entregue via: {n.delivered_via.join(' · ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            </Grid>
          )}

          {/* TAB 4: PWA & ADMINISTRAÇÃO MOBILE */}
          {activeTab === 'offline' && (
            <Grid minItemWidth="wide" gap="lg">
              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={<Smartphone size={16} aria-hidden="true" />}
                title="Aplicativo Instalável (PWA) & Conformidade Mobile"
              >
                <p className={styles.mutedText}>
                  Modo PWA desativado em favor do aplicativo Android nativo (`.apk`) com todas as
                  28 rotas do Calmon Studio, Controle Remoto estilo KDE Connect e fila offline
                  local.
                </p>

                <div className={styles.metricGrid2}>
                  {[
                    { label: 'App Mobile Nativo', status: 'Android APK (Capacitor)', ok: true },
                    { label: 'Modo PWA / Service Worker', status: 'Desativado', ok: true },
                    { label: 'Fila de Comandos Offline', status: `${queue.length} na fila`, ok: true },
                    { label: 'Controle Remoto & Admin', status: 'Integrado via WS', ok: true },
                  ].map((item) => (
                    <div key={item.label} className={styles.metricBox}>
                      <span className={styles.metricLabel}>{item.label}</span>
                      <strong
                        className={styles.metricValue}
                        data-tone={item.ok ? 'success' : 'warning'}
                      >
                        {item.status}
                      </strong>
                    </div>
                  ))}
                </div>
              </Section>

              <Section
                panel
                headingLevel={2}
                className={styles.card}
                icon={<ShieldAlert size={16} aria-hidden="true" />}
                title="Administração Mobile em 1 Toque"
              >
                <p className={styles.mutedText}>
                  Atalhos rápidos desenhados para uso no celular: revise aprovações pendentes,
                  trave o Vault Lock ou acione o Kill Switch instantaneamente.
                </p>
                <div className={styles.stack}>
                  <Button
                    type="button"
                    onClick={() => onNavigate('approvals')}
                    variant="secondary"
                    size="sm"
                    className={styles.betweenBtn}
                  >
                    <span>Abrir Central de Aprovações Pendentes</span>
                    <Check size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    onClick={() => onNavigate('security')}
                    variant="secondary"
                    size="sm"
                    className={styles.betweenBtn}
                  >
                    <span>Abrir Kira Sentinela, Vault Lock & Kill Switch</span>
                    <Lock size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    onClick={() => onNavigate('office')}
                    variant="secondary"
                    size="sm"
                    className={styles.betweenBtn}
                  >
                    <span>Monitorar Escritório Vivo (Habbo)</span>
                    <Laptop size={14} aria-hidden="true" />
                  </Button>
                </div>
              </Section>
            </Grid>
          )}
        </>
      )}
    </Page>
  );
};
