import React, { useState, lazy, Suspense } from 'react';
import type { LucideIcon } from 'lucide-react';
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
  ChevronRight,
  Terminal,
  ShieldCheck,
  TrendingUp,
  Compass,
  Server,
  Bot,
  HardDrive,
  Info,
} from 'lucide-react';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { Segmented, SearchField } from '../../components/ui';
import {
  EmptyState,
  FormField,
  Page,
  PageHeader,
  Toolbar,
} from '../../components/ui/layout';
import styles from './SettingsView.module.css';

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

/** Itens que levam a páginas próprias (rotas), não a sub-abas embutidas. */
const ROUTE_SHORTCUTS = new Set(['storage', 'about']);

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
  /** Habilita o botão de isolamento de rede no Cyber Shield (admin). */
  canManageNetworkIsolation?: boolean;
}

const SectionFallback: React.FC<{ label?: string }> = ({ label = 'A carregar seção…' }) => (
  <p role="status" className={styles.fallback}>
    {label}
  </p>
);

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialSubTab = 'general',
  onNavigate,
  onOpenVoiceHud,
  onRefreshSecurity,
  onAskArchitect,
  canManagePacks = false,
  canManageNetworkIsolation = false,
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
  const [providersSubMode, setProvidersSubMode] = useState<'models' | 'keys' | 'keyvault'>('keys');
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
    {
      title: 'Páginas do sistema',
      items: [
        { id: 'storage', label: 'Armazenamento & Backup', icon: HardDrive },
        { id: 'about', label: 'Sobre o Calmon Studio', icon: Info },
      ],
    },
  ];

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const visibleSections = MENU_SECTIONS.map((sec) => ({
    ...sec,
    items: sec.items.filter((item) => !normalizedSearch || item.label.toLowerCase().includes(normalizedSearch)),
  })).filter((sec) => sec.items.length > 0);

  const isWide =
    WIDE_SETTINGS_TABS.has(activeSubTab) ||
    (activeSubTab === 'voice' && voiceSubMode === 'companion') ||
    (activeSubTab === 'mobile' && mobileSubMode === 'android_app');

  const renderNavItem = (
    id: string,
    label: string,
    Icon: LucideIcon,
    trailing?: React.ReactNode,
  ) => {
    const isActive = activeSubTab === id;
    const isRouteShortcut = ROUTE_SHORTCUTS.has(id);
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          if (isRouteShortcut) {
            onNavigate?.(id);
            return;
          }
          setActiveSubTab(id);
        }}
        aria-current={isActive ? 'page' : undefined}
        className={styles.navItem}
      >
        <Icon size={15} aria-hidden />
        <span className={styles.navItemLabel}>{label}</span>
        {isRouteShortcut && <ChevronRight size={13} aria-hidden className={styles.navItemChevron} />}
        {trailing}
      </button>
    );
  };

  return (
    <div className={styles.layout}>
      <aside className={styles.nav} aria-label="Menu de configurações">
        <PageHeader headingLevel={2} title="Configurações" className={styles.navHeader} />

        <div className={styles.navSearch}>
          <FormField id="settings-filter" label="Filtrar seções">
            <SearchField
              id="settings-filter"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onClear={() => setSearchTerm('')}
              placeholder="Filtrar seções…"
              aria-label="Filtrar seções de configurações"
            />
          </FormField>
        </div>

        <nav className={styles.navList} aria-label="Seções de configurações">
          {visibleSections.length === 0 ? (
            <EmptyState
              compact
              title="Nenhuma seção encontrada"
              description={`Nada corresponde a “${searchTerm}”.`}
            />
          ) : (
            visibleSections.map((sec) => (
              <div key={sec.title} className={styles.navGroup}>
                <p className={styles.navGroupTitle}>{sec.title}</p>
                {sec.items.map((item) => renderNavItem(item.id, item.label, item.icon))}
              </div>
            ))
          )}
        </nav>

        <div className={styles.navFooter}>
          {identity.experienceMode === 'simple' && (
            <button
              type="button"
              onClick={() => setShowAdvancedInSimple((prev) => !prev)}
              className={styles.navItem}
            >
              <Settings size={15} aria-hidden />
              <span className={styles.navItemLabel}>
                {showAdvancedInSimple ? 'Ocultar avançadas' : 'Opções avançadas'}
              </span>
            </button>
          )}
          {isAdvancedVisible && (
            <button
              type="button"
              onClick={() => setActiveSubTab('server')}
              aria-current={activeSubTab === 'server' ? 'page' : undefined}
              className={styles.navItem}
            >
              <Server size={15} aria-hidden />
              <span className={styles.navItemLabel}>Servidor &amp; Cérebro</span>
              <ChevronRight size={13} aria-hidden className={styles.navItemChevron} />
            </button>
          )}
        </div>
      </aside>

      <div className={styles.content} id="settings-content" tabIndex={-1}>
        <Page width={isWide ? 'catalog' : 'narrow'}>
          <Suspense fallback={<SectionFallback />}>
            {(activeSubTab === 'general' ||
              activeSubTab === 'profile' ||
              activeSubTab === 'notifications' ||
              activeSubTab === 'billing') && (
              <GeneralAndAccountSection
                activeSubTab={activeSubTab}
                onNavigate={onNavigate}
                onOpenProviders={() => setActiveSubTab('providers')}
              />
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
            <div className={styles.embedded}>
              {activeSubTab === 'server_logs' && (
                <>
                  <PageHeader
                    icon={<Terminal size={18} aria-hidden />}
                    title="Logs & Custos"
                    subtitle="Acompanhe logs em tempo real, métricas operacionais e consumo por provedor."
                  />
                  <Toolbar label="Seções de logs e custos">
                    <Segmented
                      aria-label="Logs e custos"
                      size="sm"
                      value={logsSubMode}
                      onChange={setLogsSubMode}
                      options={[
                        { id: 'logs', label: 'Logs & Métricas', icon: <Terminal size={14} aria-hidden /> },
                        { id: 'usage', label: 'Uso e Custos', icon: <TrendingUp size={14} aria-hidden /> },
                      ]}
                    />
                  </Toolbar>
                </>
              )}
              <Suspense fallback={<SectionFallback label="A carregar módulo…" />}>
                {activeSubTab === 'security' && (
                  <SecurityCenterView
                    onRefresh={onRefreshSecurity || (() => {})}
                    canManageNetworkIsolation={canManageNetworkIsolation}
                  />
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
        </Page>
      </div>
    </div>
  );
};
