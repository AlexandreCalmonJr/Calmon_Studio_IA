import React, { useEffect, useState } from 'react';
import { Bell, CreditCard, Save, Settings, User, Volume2 } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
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
import { renderSettingToggle, useGeneralSettings } from './settingsUiHelpers';
import { Button } from '../../../components/ui';

export interface GeneralAndAccountSectionProps {
  activeSubTab: 'general' | 'profile' | 'notifications' | 'billing';
  onNavigate?: (tab: string) => void;
}

export const GeneralAndAccountSection: React.FC<GeneralAndAccountSectionProps> = ({
  activeSubTab,
  onNavigate,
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
          icon={<Settings size={18} />}
          title="Geral"
          subtitle="Comportamento padrão das conversas, atalhos de envio e privacidade neste dispositivo."
        />

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Conversas</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Atalho de envio</div>
                <div className="calmon-setting-row__desc">
                  Escolha as teclas que enviam uma mensagem neste dispositivo e navegador.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                <select
                  aria-label="Atalho de envio"
                  value={settings.sendShortcut}
                  onChange={(e) => {
                    const val = e.target.value as 'enter' | 'ctrl_enter';
                    updateGeneralSettings({ sendShortcut: val });
                  }}
                  className="calmon-select"
                  style={{ width: 'auto', minWidth: '190px' }}
                >
                  <option value="enter">Enter para enviar</option>
                  <option value="ctrl_enter">Ctrl + Enter para enviar</option>
                </select>
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Ordenar conversas</div>
                <div className="calmon-setting-row__desc">
                  Define como a barra lateral ordena as conversas neste dispositivo. Manual e Atividade recente desativam o grupo Não lidas.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                <select
                  aria-label="Ordenar conversas"
                  value={settings.orderConversations}
                  onChange={(e) => {
                    const val = e.target.value as 'unread_group' | 'recent' | 'manual';
                    updateGeneralSettings({ orderConversations: val });
                  }}
                  className="calmon-select"
                  style={{ width: 'auto', minWidth: '190px' }}
                >
                  <option value="unread_group">Não lidas em um grupo</option>
                  <option value="recent">Atividade recente</option>
                  <option value="manual">Manual</option>
                </select>
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Mostrar etapas do agente</div>
                <div className="calmon-setting-row__desc">
                  Expande por padrão o raciocínio, as chamadas de ferramentas e as mudanças de memória de cada turno.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  settings.showAgentSteps,
                  () => updateGeneralSettings({ showAgentSteps: !settings.showAgentSteps }),
                  'Mostrar etapas do agente',
                )}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Ações de mensagem compactas</div>
                <div className="calmon-setting-row__desc">
                  Mostra Reagir, Responder e Mais ao lado da mensagem, com horário condensado entre turnos.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  settings.compactMessageActions,
                  () => updateGeneralSettings({ compactMessageActions: !settings.compactMessageActions }),
                  'Ações de mensagem compactas',
                )}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Abrir links externos em</div>
                <div className="calmon-setting-row__desc">
                  Define o destino padrão para links de chats, documentação e páginas externas.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                <select
                  aria-label="Abrir links externos em"
                  value={settings.openExternalLinksIn}
                  onChange={(e) => {
                    const val = e.target.value as 'default_browser' | 'embedded';
                    updateGeneralSettings({ openExternalLinksIn: val });
                  }}
                  className="calmon-select"
                  style={{ width: 'auto', minWidth: '190px' }}
                >
                  <option value="default_browser">Navegador padrão</option>
                  <option value="embedded">Navegador embutido</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Permissões & Privacidade</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Vincular telemetria à minha conta</div>
                <div className="calmon-setting-row__desc">
                  Ativado: os metadados de uso e confiabilidade são associados à sua conta local no Calmon Studio, incluindo ferramentas acionadas e resumo diário. Desativado: apenas métricas básicas de turnos e tokens são registradas de forma anônima.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  settings.linkTelemetryToAccount,
                  () => updateGeneralSettings({ linkTelemetryToAccount: !settings.linkTelemetryToAccount }),
                  'Vincular telemetria à minha conta',
                )}
              </div>
            </div>
          </div>
        </section>
      </>
    );
  }

  if (activeSubTab === 'profile') {
    return (
      <>
        <PageHeader
          icon={<User size={18} />}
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
              <Save size={14} />
              <span>{savingProfile ? 'Salvando…' : 'Salvar Perfil'}</span>
            </Button>
          }
        />

        <section
          className="calmon-settings-card"
          style={{
            background: 'linear-gradient(135deg, rgba(249,115,22,0.11) 0%, rgba(17,22,33,0.95) 68%)',
            borderColor: 'var(--border-accent)',
          }}
        >
          <div className="calmon-setting-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div
                style={{
                  width: '52px',
                  height: '52px',
                  borderRadius: '14px',
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-accent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.55rem',
                  flexShrink: 0,
                }}
              >
                {profile.avatarIcon || '🙂'}
              </div>
              <div>
                <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {profile.displayName || 'Usuário'}
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Assistente ativo:{' '}
                  <strong style={{ color: 'var(--accent-light)' }}>
                    {normalizeAssistantName(profile.assistantName)}
                  </strong>{' '}
                  · {identity.experienceMode === 'simple' ? 'Modo Dia a Dia' : 'Modo Avançado'}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '3px' }}>
                  Comando de voz: &ldquo;Ei {normalizeAssistantName(profile.assistantName)}, como posso ajudar?&rdquo;
                </div>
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
              <Volume2 size={14} color="var(--accent-light)" />
              <span>Ouvir saudação</span>
            </Button>
          </div>
        </section>

        <section className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <label className="user-profile-field-label" htmlFor="settings-assistant-name">
              Nome do seu Assistente Principal
            </label>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '0 0 10px' }}>
              Escolha o nome que você quer falar para chamar o assistente (ex.: calmon, Luna, Maria, João).
            </p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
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
                  className={
                    normalizeAssistantName(profile.assistantName) === preset.name ? 'is-active' : undefined
                  }
                >
                  {preset.name}
                </Button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <input
                id="settings-assistant-name"
                type="text"
                maxLength={40}
                value={profile.assistantName || DEFAULT_ASSISTANT_NAME}
                onChange={(e) => setProfile({ ...profile, assistantName: e.target.value })}
                className="calmon-input"
                style={{ flex: 1, minWidth: '200px' }}
                placeholder="Ex: calmon, Luna, João, Maria..."
              />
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
          </div>

          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
            <div className="user-profile-field-label">Modo de Uso do Hub</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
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
                  className={`calmon-choice-card ${identity.experienceMode === opt.id ? 'is-active' : ''}`}
                >
                  <div style={{ fontSize: '0.83rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {opt.label}
                  </div>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">
                Ouvir &ldquo;Ei {normalizeAssistantName(profile.assistantName)}&rdquo; automaticamente
              </div>
              <div className="calmon-setting-row__desc">
                Permite chamar seu assistente por voz sem precisar clicar no botão do microfone.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(
                wakeWordEnabled,
                () => {
                  const next = !wakeWordEnabled;
                  setWakeWordEnabled(next);
                  setWakeWordEnabledPref(next);
                  notify(
                    next
                      ? `Escuta mãos-livres ativada para "Ei ${normalizeAssistantName(profile.assistantName)}".`
                      : 'Escuta mãos-livres pausada.',
                    'info',
                  );
                },
                'Ativar escuta contínua por nome',
              )}
            </div>
          </div>

          <div className="calmon-setting-row" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' }}>
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Responder falando em voz alta</div>
              <div className="calmon-setting-row__desc">
                Reproduz as respostas em áudio automaticamente durante conversas por voz.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(
                autoSpeakEnabled,
                () => {
                  const next = !autoSpeakEnabled;
                  setAutoSpeakEnabled(next);
                  setVoiceAutoSpeakPref(next);
                },
                'Ativar resposta falada automática',
              )}
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' }}>
            <div className="user-profile-field-label">Estilo de resposta preferido</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '8px' }}>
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
                  className={`calmon-choice-card ${profile.responseStyle === st.id ? 'is-active' : ''}`}
                >
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>{st.label}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{st.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="user-profile-grid">
            <div>
              <label className="user-profile-field-label" htmlFor="settings-display-name">
                Seu nome
              </label>
              <input
                id="settings-display-name"
                type="text"
                value={profile.displayName}
                onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
                className="calmon-input"
                placeholder="Ex: Ana Souza"
              />
            </div>

            <div>
              <label className="user-profile-field-label" htmlFor="settings-role-title">
                Seu foco principal (opcional)
              </label>
              <input
                id="settings-role-title"
                type="text"
                value={profile.roleTitle}
                onChange={(e) => setProfile({ ...profile, roleTitle: e.target.value })}
                className="calmon-input"
                placeholder="Ex: Estudos, Negócios, Casa ou Tecnologia"
              />
            </div>
          </div>

          <div>
            <label className="user-profile-field-label" htmlFor="settings-user-bg">
              Sobre você e sua rotina (opcional)
            </label>
            <textarea
              id="settings-user-bg"
              value={profile.userBackground}
              onChange={(e) => setProfile({ ...profile, userBackground: e.target.value })}
              rows={2}
              className="calmon-textarea"
              style={{ resize: 'vertical' }}
              placeholder="Ex: Quero organizar finanças da casa, estudar inglês e criar planilhas rapidamente."
            />
          </div>

          <div>
            <label className="user-profile-field-label" htmlFor="settings-guidelines">
              Preferências extras de resposta (opcional)
            </label>
            <textarea
              id="settings-guidelines"
              value={profile.responseGuidelines}
              onChange={(e) => setProfile({ ...profile, responseGuidelines: e.target.value })}
              rows={2}
              className="calmon-textarea"
              style={{ resize: 'vertical' }}
              placeholder="Ex: Evite termos complicados e destaque sempre os próximos passos."
            />
          </div>
        </section>
      </>
    );
  }

  if (activeSubTab === 'notifications') {
    return (
      <>
        <PageHeader
          icon={<Bell size={18} />}
          title="Notificações"
          subtitle="Preferências locais de alertas visuais e sonoros."
        />

        <div className="calmon-callout calmon-callout--warning" role="note">
          Estas opções ainda não estão ligadas ao sistema de notificações do sistema operacional; ficam guardadas apenas nesta sessão da interface.
        </div>

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Preferências de Alerta</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Conclusão de Tarefas Longas</div>
                <div className="calmon-setting-row__desc">
                  Emite alerta quando um especialista concluir geração de código ou auditoria.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  notifyTaskCompletion,
                  () => setNotifyTaskCompletion(!notifyTaskCompletion),
                  'Conclusão de Tarefas Longas',
                )}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Alertas de Segurança & Aprovações</div>
                <div className="calmon-setting-row__desc">
                  Alerta imediatamente quando uma ferramenta exigir aprovação humana (Approval Center).
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  notifySecurityAlerts,
                  () => setNotifySecurityAlerts(!notifySecurityAlerts),
                  'Alertas de Segurança e Aprovações',
                )}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Efeitos Sonoros Sutis</div>
                <div className="calmon-setting-row__desc">
                  Reproduz áudio discreto ao receber mensagens ou alertas do sistema.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(soundEffects, () => setSoundEffects(!soundEffects), 'Efeitos Sonoros Sutis')}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Resumo Diário de Atividades</div>
                <div className="calmon-setting-row__desc">
                  Apresenta ao final do dia um resumo de tokens processados e tarefas executadas.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(dailyDigest, () => setDailyDigest(!dailyDigest), 'Resumo Diário de Atividades')}
              </div>
            </div>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        icon={<CreditCard size={18} />}
        title="Cobrança & Quotas"
        subtitle="Calmon Studio é auto-hospedado: execute modelos locais no Ollama ou use chaves próprias no cofre sem cobranças da plataforma."
      />

      <div className="calmon-callout calmon-callout--info">
        <div className="calmon-setting-row">
          <div className="calmon-setting-row__info">
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                Plano da Instância: Community Edition
              </strong>
              <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#4ade80' }}>
                Gratuito Vitalício
              </span>
            </div>
            <div className="calmon-setting-row__desc">
              Sua instalação é local, independente e sem limites arbitrários de mensagens ou de especialistas.
            </div>
          </div>
          <div className="calmon-tabular" style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
            <span style={{ fontSize: '1.35rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
              R$ 0,00
            </span>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>/mês</span>
          </div>
        </div>
      </div>

      <section className="calmon-settings-section">
        <h3 className="calmon-settings-section__title">Política de Consumo</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
          <div className="calmon-kpi-card">
            <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Inferências Locais (Ollama)</span>
            <strong style={{ fontSize: '1.2rem', color: '#4ade80' }}>Ilimitadas</strong>
            <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              Custo zero · processamento local em GPU/CPU
            </span>
          </div>

          <div className="calmon-kpi-card">
            <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Provedores em Nuvem</span>
            <strong style={{ fontSize: '1.2rem', color: 'var(--accent-light)' }}>BYOK Ativo</strong>
            <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              Cobrado diretamente pela OpenAI, Anthropic ou Google
            </span>
          </div>
        </div>

        {onNavigate && (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '4px' }}>
            <Button
              type="button"
              onClick={() => onNavigate('models')}
              variant="secondary"
              size="sm"
            >
              <CreditCard size={14} />
              <span>Gerenciar Provedores & Chaves Privadas</span>
            </Button>
            <Button
              type="button"
              onClick={() => onNavigate('usage')}
              variant="ghost"
              size="sm"
            >
              <span>Abrir Relatório de Uso & Custos</span>
            </Button>
          </div>
        )}
      </section>
    </>
  );
};

