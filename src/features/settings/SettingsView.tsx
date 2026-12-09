import React, { useState, lazy, Suspense } from 'react';
import {
  Settings,
  Palette,
  Bell,
  Mic,
  User,
  CreditCard,
  Smartphone,
  Power,
  Layers,
  Cpu,
  RefreshCw,
  Search,
  ChevronRight,
  Terminal,
  X,
  ShieldCheck,
  TrendingUp,
  Compass,
  Server,
  Bot,
} from 'lucide-react';
import { PageHeader } from '../../shared/layout/PageHeader';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { Button } from '../../components/ui';

const GeneralAndAccountSection = lazy(() =>
  import('./sections/GeneralAndAccountSection').then((m) => ({ default: m.GeneralAndAccountSection })),
);
const MobileSection = lazy(() =>
  import('./sections/MobileSection').then((m) => ({ default: m.MobileSection })),
);
const LocalSecuritySection = lazy(() =>
  import('./sections/LocalSecuritySection').then((m) => ({ default: m.LocalSecuritySection })),
);
const VoiceSection = lazy(() =>
  import('./sections/VoiceSection').then((m) => ({ default: m.VoiceSection })),
);
const AssistantSection = lazy(() =>
  import('./sections/AssistantSection').then((m) => ({ default: m.AssistantSection })),
);
const IntegrationsSection = lazy(() =>
  import('./sections/IntegrationsSection').then((m) => ({ default: m.IntegrationsSection })),
);
const ModelsAndBehaviorSection = lazy(() =>
  import('./sections/ModelsAndBehaviorSection').then((m) => ({ default: m.ModelsAndBehaviorSection })),
);
const AppearanceSection = lazy(() =>
  import('./sections/AppearanceSection').then((m) => ({ default: m.AppearanceSection })),
);
const ServerAndSystemSection = lazy(() =>
  import('./sections/ServerAndSystemSection').then((m) => ({ default: m.ServerAndSystemSection })),
);

const SecurityCenterView = lazy(() =>
  import('../security/SecurityCenterView').then((m) => ({ default: m.SecurityCenterView })),
);
const ServerLogsView = lazy(() =>
  import('../logs/ServerLogsView').then((m) => ({ default: m.ServerLogsView })),
);
const UsageAnalyticsView = lazy(() =>
  import('../usage/UsageAnalyticsView').then((m) => ({ default: m.UsageAnalyticsView })),
);
const ArchitectureAgentView = lazy(() =>
  import('../architecture/ArchitectureAgentView').then((m) => ({ default: m.ArchitectureAgentView })),
);

const EMBEDDED_SETTINGS_TABS = new Set(['security', 'server_logs', 'architecture']);

const WIDE_SETTINGS_TABS = new Set([
  'providers',
  'security',
  'server_logs',
  'architecture',
  'server',
]);

function normalizeInitialSettingsTab(tab: string): string {
  if (tab === 'companion') return 'voice';
  if (tab === 'android_app') return 'mobile';
  if (tab === 'brain_server') return 'server';
  if (tab === 'usage') return 'server_logs';
  if (tab === 'models') return 'providers';
  return tab;
}

interface SettingsViewProps {
  initialSubTab?: string;
  onNavigate?: (tab: string) => void;
  onOpenVoiceHud?: () => void;
  onRefreshSecurity?: () => void;
  onAskArchitect?: (prompt: string) => void;
  canManagePacks?: boolean;
}

const SectionFallback: React.FC<{ label?: string }> = ({ label = 'A carregar seção...' }) => (
  <div className="calmon-settings-card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
    {label}
  </div>
);

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialSubTab = 'general',
  onNavigate,
  onOpenVoiceHud,
  onRefreshSecurity,
  onAskArchitect,
  canManagePacks = false,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<string>(() => normalizeInitialSettingsTab(initialSubTab));
  const [voiceSubMode, setVoiceSubMode] = useState<'voice' | 'companion'>(() =>
    initialSubTab === 'companion' ? 'companion' : 'voice',
  );
  const [mobileSubMode, setMobileSubMode] = useState<'pairing' | 'android_app'>(() =>
    initialSubTab === 'android_app' ? 'android_app' : 'pairing',
  );
  const [serverSubMode, setServerSubMode] = useState<'diagnostics' | 'brain_server'>(() =>
    initialSubTab === 'brain_server' ? 'brain_server' : 'diagnostics',
  );
  const [logsSubMode, setLogsSubMode] = useState<'logs' | 'usage'>(() =>
    initialSubTab === 'usage' ? 'usage' : 'logs',
  );
  const [providersSubMode, setProvidersSubMode] = useState<'models' | 'keys' | 'keyvault'>('models');
  const [searchTerm, setSearchTerm] = useState('');
  const [showAdvancedInSimple, setShowAdvancedInSimple] = useState(false);

  const identity = useAssistantIdentity();
  const isAdvancedVisible = identity.experienceMode !== 'simple' || showAdvancedInSimple;

  const MENU_SECTIONS = [
    {
      title: 'Preferências',
      items: [
        { id: 'general', label: 'Geral', icon: Settings },
        { id: 'appearance', label: 'Aparência', icon: Palette },
        { id: 'voice', label: 'Voz & Áudio', icon: Mic },
        { id: 'assistant', label: 'Assistente', icon: Bot },
        { id: 'integrations', label: 'Integrações', icon: Settings },
        { id: 'notifications', label: 'Notificações', icon: Bell },
      ],
    },
    {
      title: 'Conta & Dispositivos',
      items: [
        { id: 'profile', label: 'Perfil', icon: User },
        { id: 'billing', label: 'Cobrança', icon: CreditCard },
        { id: 'mobile', label: 'Celular & Mobile', icon: Smartphone },
        { id: 'local_security', label: 'Segurança Local', icon: ShieldCheck },
      ],
    },
    {
      title: 'IA & Workspace',
      items: [
        { id: 'providers', label: 'Modelos & Provedores', icon: Cpu },
        { id: 'behavior', label: 'Comportamento & Dock', icon: Power },
        ...(isAdvancedVisible ? [{ id: 'computer', label: 'Uso do computador', icon: Layers }] : []),
      ],
    },
    ...(isAdvancedVisible
      ? [
          {
            title: 'Sistema & Infraestrutura',
            items: [
              { id: 'server', label: 'Servidor & Cérebro', icon: Server },
              { id: 'server_logs', label: 'Logs & Custos', icon: Terminal },
              { id: 'security', label: 'Sentinela & Segurança', icon: ShieldCheck },
              { id: 'architecture', label: 'Arquitetura', icon: Compass },
              { id: 'updates', label: 'Atualizações', icon: RefreshCw },
            ],
          },
        ]
      : []),
  ];

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const visibleSections = MENU_SECTIONS.map((sec) => ({
    ...sec,
    items: sec.items.filter((item) => !normalizedSearch || item.label.toLowerCase().includes(normalizedSearch)),
  })).filter((sec) => sec.items.length > 0);

  return (
    <div className="calmon-settings-layout">
      <aside className="calmon-settings-nav" aria-label="Menu de configurações">
        <div className="calmon-settings-nav__header">
          <h2 className="calmon-settings-nav__title">Configurações</h2>

          <div className="calmon-search-box">
            <Search size={13} />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrar seções..."
              aria-label="Filtrar seções de configurações"
              className="calmon-search-box__input"
              style={{ fontSize: '0.8rem', padding: '5px 0' }}
            />
            {searchTerm && (
              <Button
                type="button"
                onClick={() => setSearchTerm('')}
                variant="ghost"
                size="xs"
                className="ds-btn--icon"
                aria-label="Limpar busca"
                style={{ width: '22px', height: '22px', padding: 0 }}
              >
                <X size={12} />
              </Button>
            )}
          </div>
        </div>

        <nav className="calmon-settings-nav__list">
          {visibleSections.length === 0 ? (
            <div style={{ padding: '12px 10px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Nenhuma seção encontrada para &ldquo;{searchTerm}&rdquo;.
            </div>
          ) : (
            visibleSections.map((sec) => (
              <div key={sec.title} className="calmon-settings-nav__group">
                <div className="calmon-settings-nav__group-title">{sec.title}</div>
                {sec.items.map((item) => {
                  const isActive = activeSubTab === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveSubTab(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`calmon-subnav-btn ${isActive ? 'is-active' : ''}`}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '9px' }}>
                        <Icon size={15} color={isActive ? 'var(--accent-light)' : 'var(--text-muted)'} />
                        <span>{item.label}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </nav>

        <div className="calmon-settings-nav__footer">
          {identity.experienceMode === 'simple' && (
            <button
              type="button"
              onClick={() => setShowAdvancedInSimple((prev) => !prev)}
              className="calmon-subnav-btn"
              style={{ marginBottom: '2px' }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                <Settings size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {showAdvancedInSimple ? 'Ocultar avançadas' : 'Opções avançadas'}
                </span>
              </span>
            </button>
          )}
          {isAdvancedVisible && (
            <button
              type="button"
              onClick={() => setActiveSubTab('server')}
              aria-current={activeSubTab === 'server' ? 'page' : undefined}
              className={`calmon-subnav-btn ${activeSubTab === 'server' ? 'is-active' : ''}`}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                <Server
                  size={15}
                  color={activeSubTab === 'server' ? 'var(--accent-light)' : 'var(--text-muted)'}
                  style={{ flexShrink: 0 }}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Servidor &amp; Cérebro
                </span>
              </span>
              <ChevronRight size={13} color="var(--text-muted)" />
            </button>
          )}
        </div>
      </aside>

      <main className="calmon-settings-content">
        <div
          className={`calmon-settings-container ${
            WIDE_SETTINGS_TABS.has(activeSubTab) ||
            (activeSubTab === 'voice' && voiceSubMode === 'companion') ||
            (activeSubTab === 'mobile' && mobileSubMode === 'android_app')
              ? 'is-wide'
              : ''
          }`}
        >
          <Suspense fallback={<SectionFallback />}>
            {(activeSubTab === 'general' ||
              activeSubTab === 'profile' ||
              activeSubTab === 'notifications' ||
              activeSubTab === 'billing') && (
              <GeneralAndAccountSection activeSubTab={activeSubTab} onNavigate={onNavigate} />
            )}

            {activeSubTab === 'mobile' && (
              <MobileSection mobileSubMode={mobileSubMode} setMobileSubMode={setMobileSubMode} />
            )}

            {activeSubTab === 'local_security' && <LocalSecuritySection />}

            {activeSubTab === 'voice' && (
              <VoiceSection
                voiceSubMode={voiceSubMode}
                setVoiceSubMode={setVoiceSubMode}
                onOpenVoiceHud={onOpenVoiceHud}
                onNavigate={onNavigate}
              />
            )}

            {activeSubTab === 'assistant' && <AssistantSection />}

            {activeSubTab === 'integrations' && <IntegrationsSection onNavigate={onNavigate} />}

            {(activeSubTab === 'providers' || activeSubTab === 'behavior' || activeSubTab === 'computer') && (
              <ModelsAndBehaviorSection
                activeSubTab={activeSubTab}
                providersSubMode={providersSubMode}
                setProvidersSubMode={setProvidersSubMode}
                onNavigate={onNavigate}
              />
            )}

            {activeSubTab === 'appearance' && <AppearanceSection />}

            {(activeSubTab === 'server' || activeSubTab === 'updates') && (
              <ServerAndSystemSection
                activeSubTab={activeSubTab}
                serverSubMode={serverSubMode}
                setServerSubMode={setServerSubMode}
                onNavigate={onNavigate}
                onOpenServerLogs={() => setActiveSubTab('server_logs')}
                canManagePacks={canManagePacks}
              />
            )}
          </Suspense>

          {EMBEDDED_SETTINGS_TABS.has(activeSubTab) && (
            <div className="calmon-settings-embedded">
              {activeSubTab === 'server_logs' && (
                <>
                  <PageHeader
                    icon={<Terminal size={18} />}
                    title="Logs & Custos"
                    subtitle="Acompanhe logs em tempo real, métricas operacionais e consumo por provedor."
                  />
                  <div className="calmon-settings-tabs" role="tablist" aria-label="Logs e custos">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={logsSubMode === 'logs'}
                      onClick={() => setLogsSubMode('logs')}
                      className={`calmon-settings-tab-btn ${logsSubMode === 'logs' ? 'is-active' : ''}`}
                    >
                      <Terminal size={14} />
                      <span>Logs &amp; Métricas</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={logsSubMode === 'usage'}
                      onClick={() => setLogsSubMode('usage')}
                      className={`calmon-settings-tab-btn ${logsSubMode === 'usage' ? 'is-active' : ''}`}
                    >
                      <TrendingUp size={14} />
                      <span>Uso e Custos</span>
                    </button>
                  </div>
                </>
              )}
              <Suspense fallback={<SectionFallback label="A carregar módulo..." />}>
                {activeSubTab === 'security' && (
                  <SecurityCenterView onRefresh={onRefreshSecurity || (() => {})} />
                )}
                {activeSubTab === 'server_logs' &&
                  (logsSubMode === 'usage' ? <UsageAnalyticsView embedded /> : <ServerLogsView embedded />)}
                {activeSubTab === 'architecture' && (
                  <ArchitectureAgentView
                    onAskArchitect={onAskArchitect || (() => {})}
                    onNavigate={onNavigate || (() => {})}
                  />
                )}
              </Suspense>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
