import React, { useEffect, useState } from 'react';
import { Bell, CreditCard, Save, Settings, User, Volume2 } from 'lucide-react';
import { Alert, Button, Switch } from '../../../components/ui';
import { FormField, Grid, getFormFieldAria, PageHeader, Section } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { getUserProfile, UserProfileData } from '../../../shared/common/UserProfileModal';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
import {
  ASSISTANT_NAME_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  normalizeAssistantName,
} from '../../../services/assistant/core/assistantIdentity';
import {
  getVoiceAutoSpeakPref,
  getWakeWordEnabledPref,
  setVoiceAutoSpeakPref,
  setWakeWordEnabledPref,
} from '../../../hooks/useWakeWordListener';
import { useGeneralSettings } from './settingsUiHelpers';
import styles from './GeneralAndAccountSection.module.css';

export interface GeneralAndAccountSectionProps {
  activeSubTab: 'general' | 'profile' | 'notifications' | 'billing';
  onNavigate?: (tab: string) => void;
  /** Abre Settings > Provedores (chaves e cofre) sem sair da tela. */
  onOpenProviders?: () => void;
}

export const GeneralAndAccountSection: React.FC<GeneralAndAccountSectionProps> = ({
  activeSubTab,
  onNavigate,
  onOpenProviders,
}) => {
  const { settings, updateGeneralSettings } = useGeneralSettings();
  const identity = useAssistantIdentity();

  const [profile, setProfile] = useState<UserProfileData>(() => ({
    ...getUserProfile(),
    assistantName: identity.assistantName,
    experienceMode: identity.experienceMode,
  }));
  const [savingProfile, setSavingProfile] = useState(false);
  const [wakeWordEnabled, setWakeWordEnabled] = useState<boolean>(() => getWakeWordEnabledPref());
  const [autoSpeakEnabled, setAutoSpeakEnabled] = useState<boolean>(() => getVoiceAutoSpeakPref());

  const [notifyTaskCompletion, setNotifyTaskCompletion] = useState(true);
  const [notifySecurityAlerts, setNotifySecurityAlerts] = useState(true);
  const [soundEffects, setSoundEffects] = useState(true);
  const [dailyDigest, setDailyDigest] = useState(false);

  useEffect(() => {
    const syncVoice = () => {
      setWakeWordEnabled(getWakeWordEnabledPref());
      setAutoSpeakEnabled(getVoiceAutoSpeakPref());
    };
    window.addEventListener('calmon_voice_prefs_changed', syncVoice);
    return () => window.removeEventListener('calmon_voice_prefs_changed', syncVoice);
  }, []);

  useEffect(() => {
    setProfile((prev) => ({
      ...prev,
      ...identity.profile,
      assistantName: identity.assistantName,
      experienceMode: identity.experienceMode,
    }));
  }, [identity.assistantName, identity.experienceMode, identity.profile]);

  const handleSaveProfile = async () => {
    setSavingProfile(true);
    try {
      const cleanName = normalizeAssistantName(profile.assistantName);
      await identity.updateIdentityProfile({
        ...profile,
        assistantName: cleanName,
      });
      notify(`Perfil e identidade de ${cleanName} salvos com sucesso.`, 'success');
    } catch (e: any) {
      notify(`Erro ao salvar perfil: ${e.message}`, 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  if (activeSubTab === 'general') {
    return (
      <>
        <PageHeader
          icon={<Settings size={18} aria-hidden />}
          title="Geral"
          subtitle="Comportamento padrão das conversas, atalhos de envio e privacidade neste dispositivo."
        />

        <Section title="Conversas" subtitle="Preferências aplicadas ao chat neste navegador.">
          <div className={styles.rows}>
            <FormField id="general-send-shortcut" label="Atalho de envio" hint="Escolha as teclas que enviam uma mensagem neste dispositivo e navegador.">
              <select
                id="general-send-shortcut"
                aria-describedby={getFormFieldAria('general-send-shortcut', { hint: true }).describedBy}
                value={settings.sendShortcut}
                onChange={(e) => {
                  const val = e.target.value as 'enter' | 'ctrl_enter';
                  updateGeneralSettings({ sendShortcut: val });
                }}
                className="ds-control"
              >
                <option value="enter">Enter para enviar</option>
                <option value="ctrl_enter">Ctrl + Enter para enviar</option>
              </select>
            </FormField>

            <FormField
              id="general-order-conversations"
              label="Ordenar conversas"
              hint="Define como a barra lateral ordena as conversas. Manual e Atividade recente desativam o grupo Não lidas."
            >
              <select
                id="general-order-conversations"
                aria-describedby={getFormFieldAria('general-order-conversations', { hint: true }).describedBy}
                value={settings.orderConversations}
                onChange={(e) => {
                  const val = e.target.value as 'unread_group' | 'recent' | 'manual';
                  updateGeneralSettings({ orderConversations: val });
                }}
                className="ds-control"
              >
                <option value="unread_group">Não lidas em um grupo</option>
                <option value="recent">Atividade recente</option>
                <option value="manual">Manual</option>
              </select>
            </FormField>

            <FormField
              id="general-external-links"
              label="Abrir links externos em"
              hint="Define o destino padrão para links de chats, documentação e páginas externas."
            >
              <select
                id="general-external-links"
                aria-describedby={getFormFieldAria('general-external-links', { hint: true }).describedBy}
                value={settings.openExternalLinksIn}
                onChange={(e) => {
                  const val = e.target.value as 'default_browser' | 'embedded';
                  updateGeneralSettings({ openExternalLinksIn: val });
                }}
                className="ds-control"
              >
                <option value="default_browser">Navegador padrão</option>
                <option value="embedded">Navegador embutido</option>
              </select>
            </FormField>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Mostrar etapas do agente</span>
                <span className={styles.rowDesc}>
                  Expande por padrão o raciocínio, as chamadas de ferramentas e as mudanças de memória de cada turno.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={settings.showAgentSteps}
                  onChange={() => updateGeneralSettings({ showAgentSteps: !settings.showAgentSteps })}
                  aria-label="Mostrar etapas do agente"
                />
              </div>
            </div>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Ações de mensagem compactas</span>
                <span className={styles.rowDesc}>
                  Mostra Reagir, Responder e Mais ao lado da mensagem, com horário condensado entre turnos.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={settings.compactMessageActions}
                  onChange={() => updateGeneralSettings({ compactMessageActions: !settings.compactMessageActions })}
                  aria-label="Ações de mensagem compactas"
                />
              </div>
            </div>
          </div>
        </Section>

        <Section title="Permissões & Privacidade" subtitle="Como os metadados de uso são associados à sua conta local.">
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Vincular telemetria à minha conta</span>
              <span className={styles.rowDesc}>
                Ativado: os metadados de uso e confiabilidade são associados à sua conta local no Calmon
                Studio, incluindo ferramentas acionadas e resumo diário. Desativado: apenas métricas
                básicas de turnos e tokens são registradas de forma anônima.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={settings.linkTelemetryToAccount}
                onChange={() => updateGeneralSettings({ linkTelemetryToAccount: !settings.linkTelemetryToAccount })}
                aria-label="Vincular telemetria à minha conta"
              />
            </div>
          </div>
        </Section>
      </>
    );
  }

  if (activeSubTab === 'profile') {
    return (
      <>
        <PageHeader
          icon={<User size={18} aria-hidden />}
          title="Perfil & Identidade do Assistente"
          subtitle="Personalize seu nome, como chamar o assistente por voz e o estilo ideal de resposta."
          actions={
            <Button
              type="button"
              onClick={handleSaveProfile}
              disabled={savingProfile}
              variant="primary"
              size="sm"
            >
              <Save size={14} aria-hidden />
              <span>{savingProfile ? 'Salvando…' : 'Salvar Perfil'}</span>
            </Button>
          }
        />

        <div className={styles.profileHero}>
          <div className={styles.profileIdentity}>
            <div className={styles.avatar} aria-hidden="true">
              {profile.avatarIcon || '🙂'}
            </div>
            <div className={styles.profileText}>
              <span className={styles.profileName}>{profile.displayName || 'Usuário'}</span>
              <span className={styles.profileMeta}>
                Assistente ativo: <strong>{normalizeAssistantName(profile.assistantName)}</strong> ·{' '}
                {identity.experienceMode === 'simple' ? 'Modo Dia a Dia' : 'Modo Avançado'}
              </span>
              <span className={styles.profileVoice}>
                Comando de voz: “Ei {normalizeAssistantName(profile.assistantName)}, como posso ajudar?”
              </span>
            </div>
          </div>

          <Button
            type="button"
            onClick={() => {
              const clean = normalizeAssistantName(profile.assistantName);
              try {
                if ('speechSynthesis' in window) {
                  window.speechSynthesis.cancel();
                  const utter = new SpeechSynthesisUtterance(`Oi! Aqui é ${clean}. Como posso ajudar você hoje?`);
                  utter.lang = 'pt-BR';
                  window.speechSynthesis.speak(utter);
                } else {
                  notify(`Prévia: "Ei ${clean}, como posso ajudar?"`, 'info');
                }
              } catch {
                notify(`Prévia: "Ei ${clean}, como posso ajudar?"`, 'info');
              }
            }}
            variant="secondary"
            size="sm"
          >
            <Volume2 size={14} aria-hidden />
            <span>Ouvir saudação</span>
          </Button>
        </div>

        <Section title="Identidade" subtitle="Nome do assistente e modo de uso do hub.">
          <FormField
            id="settings-assistant-name"
            label="Nome do seu Assistente Principal"
            hint="Escolha o nome que você quer falar para chamar o assistente (ex.: calmon, Luna, Maria, João)."
          >
            <input
              id="settings-assistant-name"
              type="text"
              maxLength={40}
              value={profile.assistantName || DEFAULT_ASSISTANT_NAME}
              onChange={(e) => setProfile({ ...profile, assistantName: e.target.value })}
              aria-describedby={getFormFieldAria('settings-assistant-name', { hint: true }).describedBy}
              className="ds-control"
              placeholder="Ex: calmon, Luna, João, Maria..."
            />
          </FormField>

          <div className={styles.inlineGroup} role="group" aria-label="Sugestões de nome do assistente">
            {ASSISTANT_NAME_PRESETS.map((preset) => (
              <Button
                key={preset.name}
                type="button"
                onClick={() => {
                  setProfile((prev) => ({ ...prev, assistantName: preset.name }));
                  void identity.setAssistantName(preset.name);
                  notify(`Assistente renomeado para ${preset.name}.`, 'success');
                }}
                variant={normalizeAssistantName(profile.assistantName) === preset.name ? 'secondary' : 'ghost'}
                size="xs"
                aria-pressed={normalizeAssistantName(profile.assistantName) === preset.name}
              >
                {preset.name}
              </Button>
            ))}
            <Button
              type="button"
              onClick={() => {
                const clean = normalizeAssistantName(profile.assistantName);
                void identity.setAssistantName(clean);
                notify(`Assistente renomeado para ${clean}.`, 'success');
              }}
              variant="secondary"
              size="sm"
            >
              Aplicar nome
            </Button>
          </div>

          <div className={styles.dividerTop}>
            <span className={styles.fieldLabel}>Modo de Uso do Hub</span>
            <Grid minItemWidth="panel" gap="sm">
              {[
                {
                  id: 'simple' as const,
                  label: 'Modo Dia a Dia (Simples e Intuitivo)',
                  desc: 'Interface limpa com Início, Conversas, Meus Agentes, Fluxos, Tarefas e Cadernos.',
                },
                {
                  id: 'engineering' as const,
                  label: 'Modo Avançado (Engenharia & Segurança)',
                  desc: 'Acesso completo a Coding Agent, Estúdios, Governança e diagnósticos.',
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={identity.experienceMode === opt.id}
                  onClick={() => {
                    setProfile((prev) => ({ ...prev, experienceMode: opt.id }));
                    void identity.setExperienceMode(opt.id);
                    notify(
                      opt.id === 'simple'
                        ? 'Modo Dia a Dia (Simples) ativado.'
                        : 'Modo Avançado (Engenharia) ativado.',
                      'info',
                    );
                  }}
                  className={styles.choiceCard}
                >
                  <span className={styles.choiceTitle}>{opt.label}</span>
                  <span className={styles.choiceDesc}>{opt.desc}</span>
                </button>
              ))}
            </Grid>
          </div>
        </Section>

        <Section title="Voz & Resposta" subtitle="Escuta contínua, leitura em voz alta e estilo padrão.">
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>
                Ouvir “Ei {normalizeAssistantName(profile.assistantName)}” automaticamente
              </span>
              <span className={styles.rowDesc}>
                Permite chamar seu assistente por voz sem precisar clicar no botão do microfone.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={wakeWordEnabled}
                onChange={() => {
                  const next = !wakeWordEnabled;
                  setWakeWordEnabled(next);
                  setWakeWordEnabledPref(next);
                  notify(
                    next
                      ? `Escuta mãos-livres ativada para "Ei ${normalizeAssistantName(profile.assistantName)}".`
                      : 'Escuta mãos-livres pausada.',
                    'info',
                  );
                }}
                aria-label="Ativar escuta contínua por nome"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Responder falando em voz alta</span>
              <span className={styles.rowDesc}>
                Reproduz as respostas em áudio automaticamente durante conversas por voz.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={autoSpeakEnabled}
                onChange={() => {
                  const next = !autoSpeakEnabled;
                  setAutoSpeakEnabled(next);
                  setVoiceAutoSpeakPref(next);
                }}
                aria-label="Ativar resposta falada automática"
              />
            </div>
          </div>

          <div className={styles.dividerTop}>
            <span className={styles.fieldLabel}>Estilo de resposta preferido</span>
            <Grid minItemWidth="panel" gap="sm">
              {[
                { id: 'concise' as const, label: 'Direto ao ponto', desc: 'Curto, claro e prático.' },
                { id: 'educational' as const, label: 'Explicativo', desc: 'Didático com exemplos simples.' },
                { id: 'detailed' as const, label: 'Passo a passo', desc: 'Completo e bem detalhado.' },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  aria-pressed={profile.responseStyle === st.id}
                  onClick={() => setProfile((prev) => ({ ...prev, responseStyle: st.id }))}
                  className={styles.choiceCard}
                >
                  <span className={styles.choiceTitle}>{st.label}</span>
                  <span className={styles.choiceDesc}>{st.desc}</span>
                </button>
              ))}
            </Grid>
          </div>
        </Section>

        <Section title="Sobre você" subtitle="Contexto opcional usado para personalizar as respostas.">
          <Grid minItemWidth="panel" gap="md">
            <FormField id="settings-display-name" label="Seu nome">
              <input
                id="settings-display-name"
                type="text"
                value={profile.displayName}
                onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
                className="ds-control"
                placeholder="Ex: Ana Souza"
              />
            </FormField>

            <FormField id="settings-role-title" label="Seu foco principal (opcional)">
              <input
                id="settings-role-title"
                type="text"
                value={profile.roleTitle}
                onChange={(e) => setProfile({ ...profile, roleTitle: e.target.value })}
                className="ds-control"
                placeholder="Ex: Estudos, Negócios, Casa ou Tecnologia"
              />
            </FormField>
          </Grid>

          <FormField id="settings-user-bg" label="Sobre você e sua rotina (opcional)">
            <textarea
              id="settings-user-bg"
              value={profile.userBackground}
              onChange={(e) => setProfile({ ...profile, userBackground: e.target.value })}
              rows={2}
              className="ds-control"
              placeholder="Ex: Quero organizar finanças da casa, estudar inglês e criar planilhas rapidamente."
            />
          </FormField>

          <FormField id="settings-guidelines" label="Preferências extras de resposta (opcional)">
            <textarea
              id="settings-guidelines"
              value={profile.responseGuidelines}
              onChange={(e) => setProfile({ ...profile, responseGuidelines: e.target.value })}
              rows={2}
              className="ds-control"
              placeholder="Ex: Evite termos complicados e destaque sempre os próximos passos."
            />
          </FormField>
        </Section>
      </>
    );
  }

  if (activeSubTab === 'notifications') {
    return (
      <>
        <PageHeader
          icon={<Bell size={18} aria-hidden />}
          title="Notificações"
          subtitle="Preferências locais de alertas visuais e sonoros."
        />

        <Alert tone="warning" title="Preferências locais">
          Estas opções ainda não estão ligadas ao sistema de notificações do sistema operacional;
          ficam guardadas apenas nesta sessão da interface.
        </Alert>

        <Section title="Preferências de Alerta" subtitle="Alertas exibidos dentro do Calmon Studio.">
          <div className={styles.rows}>
            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Conclusão de Tarefas Longas</span>
                <span className={styles.rowDesc}>
                  Emite alerta quando um especialista concluir geração de código ou auditoria.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={notifyTaskCompletion}
                  onChange={() => setNotifyTaskCompletion(!notifyTaskCompletion)}
                  aria-label="Conclusão de Tarefas Longas"
                />
              </div>
            </div>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Alertas de Segurança & Aprovações</span>
                <span className={styles.rowDesc}>
                  Alerta imediatamente quando uma ferramenta exigir aprovação humana (Approval Center).
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={notifySecurityAlerts}
                  onChange={() => setNotifySecurityAlerts(!notifySecurityAlerts)}
                  aria-label="Alertas de Segurança e Aprovações"
                />
              </div>
            </div>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Efeitos Sonoros Sutis</span>
                <span className={styles.rowDesc}>
                  Reproduz áudio discreto ao receber mensagens ou alertas do sistema.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={soundEffects}
                  onChange={() => setSoundEffects(!soundEffects)}
                  aria-label="Efeitos Sonoros Sutis"
                />
              </div>
            </div>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Resumo Diário de Atividades</span>
                <span className={styles.rowDesc}>
                  Apresenta ao final do dia um resumo de tokens processados e tarefas executadas.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={dailyDigest}
                  onChange={() => setDailyDigest(!dailyDigest)}
                  aria-label="Resumo Diário de Atividades"
                />
              </div>
            </div>
          </div>
        </Section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        icon={<CreditCard size={18} aria-hidden />}
        title="Cobrança & Quotas"
        subtitle="Calmon Studio é auto-hospedado: execute modelos locais no Ollama ou use chaves próprias no cofre sem cobranças da plataforma."
      />

      <Alert tone="info" title="Plano da Instância: Community Edition · Gratuito Vitalício">
        Sua instalação é local, independente e sem limites arbitrários de mensagens ou de especialistas.
      </Alert>

      <Section title="Política de Consumo" subtitle="Como o uso é cobrado nesta instância.">
        <Grid minItemWidth="panel" gap="md">
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>Inferências Locais (Ollama)</span>
            <strong className={styles.kpiValue}>Ilimitadas</strong>
            <span className={styles.kpiHint}>Custo zero · processamento local em GPU/CPU</span>
          </div>

          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>Provedores em Nuvem</span>
            <strong className={styles.kpiValue}>BYOK Ativo</strong>
            <span className={styles.kpiHint}>Cobrado diretamente pela OpenAI, Anthropic ou Google</span>
          </div>

          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>Mensalidade da plataforma</span>
            <strong className={styles.kpiValue}>R$ 0,00 / mês</strong>
            <span className={styles.kpiHint}>Sem assinatura; você paga apenas o provedor que escolher.</span>
          </div>
        </Grid>

        {(onOpenProviders || onNavigate) && (
          <div className={styles.actionsRow}>
            <Button
              type="button"
              onClick={() => (onOpenProviders ? onOpenProviders() : onNavigate?.('models'))}
              variant="secondary"
              size="sm"
            >
              <CreditCard size={14} aria-hidden />
              <span>Gerenciar Provedores & Chaves Privadas</span>
            </Button>
            {onNavigate ? (
              <Button type="button" onClick={() => onNavigate('usage')} variant="ghost" size="sm">
                <span>Abrir Relatório de Uso & Custos</span>
              </Button>
            ) : null}
          </div>
        )}
      </Section>
    </>
  );
};
