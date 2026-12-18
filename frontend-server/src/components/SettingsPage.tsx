import { useState } from 'react';
import {
  Check,
  Copy,
  HardDrive,
  Monitor,
  Moon,
  Pencil,
  Repeat,
  SlidersHorizontal,
  Sparkles,
  Sun,
  UserCheck,
} from 'lucide-react';
import { AuditLogsPage } from './AuditLogsPage';
import { BackupsPage } from './BackupsPage';
import { HardwareMonitorPage } from './HardwareMonitorPage';
import { MonitoringPage } from './MonitoringPage';
import { PermissionsPrivacyPage } from './PermissionsPrivacyPage';
import { ShortcutsPage } from './ShortcutsPage';
import { UsageReportsPage } from './UsageReportsPage';
import { SchedulerPage } from './SchedulerPage';
import { IntegrationMcpPage } from './IntegrationMcpPage';
import { ProviderKeysPanel } from './ProviderKeysPanel';
import { GeneralSettingsPanel } from './GeneralSettingsPanel';
import { ProfileAccountPanel } from './ProfileAccountPanel';
import { PreferencesPanel } from './PreferencesPanel';
import { AssistantLivePanel } from './AssistantLivePanel';
import { AgentsApiPanel } from './AgentsApiPanel';
import { NotificationsPanel } from './NotificationsPanel';
import { NotificationsCenterPage } from './NotificationsCenterPage';
import { IntegrationsPanel } from './IntegrationsPanel';
import { SecurityKeysPanel } from './SecurityKeysPanel';
import { BillingPanel } from './BillingPanel';
import { AboutUpdatesPanel } from './AboutUpdatesPanel';
import { MobilePanel } from './MobilePanel';
import { ServerPanel } from './ServerPanel';
import { ArchitectureCard } from './ArchitectureCard';
import { ComputerUsePanel } from './ComputerUsePanel';
import { Button, Switch } from './ui';

interface SettingsPageProps {
  onOpenSetup?: () => void;
}

type SettingsSection =
  | 'Geral'
  | 'Perfil & Conta'
  | 'Preferências'
  | 'Assistente & Live'
  | 'Agentes & API'
  | 'Hardware & Modelos'
  | 'Chaves & Provedores'
  | 'Planos & Faturamento'
  | 'Segurança'
  | 'Canais de Notificação'
  | 'Notificações & Alertas'
  | 'Integrações'
  | 'Integrações & MCP'
  | 'Armazenamento & Backups'
  | 'Auditoria & Logs'
  | 'Sobre & Atualizações'
  | 'Celular & Mobile'
  | 'Servidor & Cérebro'
  | 'Arquitetura'
  | 'Uso do computador'
  | 'Permissões & Privacidade'
  | 'Monitoramento'
  | 'Relatórios & Métricas'
  | 'Agendador & Automações'
  | 'Atalhos & Comandos'
  ;

const SETTINGS_GROUPS: Array<{ label: string; items: SettingsSection[] }> = [
  { label: 'Geral & Conta', items: ['Geral', 'Perfil & Conta', 'Preferências', 'Atalhos & Comandos'] },
  { label: 'IA & Agentes', items: ['Assistente & Live', 'Agentes & API'] },
  {
    label: 'Modelos & Hardware',
    items: ['Hardware & Modelos', 'Chaves & Provedores', 'Planos & Faturamento'],
  },
  {
    label: 'Segurança & Dados',
    items: [
      'Segurança',
      'Permissões & Privacidade',
      'Uso do computador',
      'Canais de Notificação',
      'Notificações & Alertas',
      'Integrações',
      'Integrações & MCP',
      'Armazenamento & Backups',
      'Auditoria & Logs',
    ],
  },
  {
    label: 'Sistema & Dispositivos',
    items: [
      'Monitoramento',
      'Relatórios & Métricas',
      'Agendador & Automações',
      'Celular & Mobile',
      'Servidor & Cérebro',
      'Arquitetura',
      'Sobre & Atualizações',
    ],
  },
];

/** Seções que renderizam a página real já existente em vez do formulário. */
function embeddedPageFor(section: SettingsSection) {
  if (section === 'Hardware & Modelos') return <HardwareMonitorPage />;
  if (section === 'Chaves & Provedores') return <ProviderKeysPanel />;
  if (section === 'Armazenamento & Backups') return <BackupsPage />;
  if (section === 'Auditoria & Logs') return <AuditLogsPage />;
  if (section === 'Permissões & Privacidade') return <PermissionsPrivacyPage />;
  if (section === 'Monitoramento') return <MonitoringPage />;
  if (section === 'Relatórios & Métricas') return <UsageReportsPage />;
  if (section === 'Agendador & Automações') return <SchedulerPage />;
  if (section === 'Integrações & MCP') return <IntegrationMcpPage />;
  if (section === 'Atalhos & Comandos') return <ShortcutsPage />;
  if (section === 'Notificações & Alertas') return <NotificationsCenterPage />;
  return null;
}

export function SettingsPage({ onOpenSetup }: SettingsPageProps) {
  const [activeSection, setActiveSection] = useState<SettingsSection>('Geral');
  const [studioName, setStudioName] = useState('Calmon Studio');
  const [workspaceUrl] = useState('calmon.studio/workspace-ia');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [language, setLanguage] = useState('Português (Brasil)');
  const [globalModel, setGlobalModel] = useState('Calmon LLM / GPT-4o (Recomendado)');
  const [execMode, setExecMode] = useState<'Automático (Agente)' | 'Interativo' | 'Assistido'>(
    'Automático (Agente)'
  );
  const [storeHistory, setStoreHistory] = useState(true);
  const [theme, setTheme] = useState<'Claro (Alabastro)' | 'Escuro' | 'Sistema'>(
    'Claro (Alabastro)'
  );
  const [density, setDensity] = useState<'Compacto' | 'Padrão' | 'Espaçoso'>('Padrão');
  const [fontSize, setFontSize] = useState('Padrão (14px)');
  const [retention, setRetention] = useState('90 dias (Padrão do estúdio)');
  const [shareAnonymous, setShareAnonymous] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleCopyUrl = () => {
    navigator.clipboard?.writeText(workspaceUrl).catch(() => {});
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1500);
  };

  const handleDiscard = () => {
    setStudioName('Calmon Studio');
    setLanguage('Português (Brasil)');
    setGlobalModel('Calmon LLM / GPT-4o (Recomendado)');
    setExecMode('Automático (Agente)');
    setStoreHistory(true);
    setTheme('Claro (Alabastro)');
    setDensity('Padrão');
    setFontSize('Padrão (14px)');
    setRetention('90 dias (Padrão do estúdio)');
    setShareAnonymous(false);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col md:flex-row overflow-hidden">
      {/* Secondary Settings Menu */}
      <aside className="w-full md:w-[218px] shrink-0 md:h-full bg-[#F8F6F1] border-b md:border-b-0 md:border-r border-[#EAE6DF] px-3 py-2 md:py-4 flex flex-col select-none">
        <div className="hidden md:block px-2.5 pb-3 text-[13.5px] font-semibold text-[#1E1D1B]">
          Configurações
        </div>
        <nav
          aria-label="Seções de configurações"
          className="hidden md:flex flex-col gap-3 overflow-y-auto thin-scroll pb-1"
        >
          {SETTINGS_GROUPS.map((group) => (
            <div key={group.label} className="flex flex-col gap-0.5">
              <p className="m-0 px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#9A948A]">
                {group.label}
              </p>
              {group.items.map((item) => {
                const active = activeSection === item;
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setActiveSection(item)}
                    aria-current={active ? 'true' : undefined}
                    className={`w-full text-left px-3 py-1.5 rounded-xl text-[12.5px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                        : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Tela pequena: seletor único com os grupos como optgroup. */}
        <div className="md:hidden px-1 pt-1">
          <label htmlFor="settings-section-mobile" className="sr-only">
            Seção de configurações
          </label>
          <select
            id="settings-section-mobile"
            value={activeSection}
            onChange={(event) => setActiveSection(event.target.value as SettingsSection)}
            className="w-full h-9 rounded-xl bg-white border border-[#E5E0D6] px-3 text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
          >
            {SETTINGS_GROUPS.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.items.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {onOpenSetup && (
          <div className="hidden md:block mt-4 pt-3 border-t border-[#EAE6DF]">
            <button
              type="button"
              onClick={onOpenSetup}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] font-medium text-[#1E1D1B] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <HardDrive className="w-3.5 h-3.5 text-[#D98A6C] shrink-0" />
              <span>Setup Local-First</span>
            </button>
          </div>
        )}
      </aside>

      {/* Conteúdo: página embutida (Backups/Auditoria/Hardware) ou formulário */}
      {embeddedPageFor(activeSection) ?? (
      <main className="flex-1 min-w-0 min-h-0 bg-[#F7F5F0] flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 md:px-8 pt-4 md:pt-5 pb-3 md:pb-4 border-b border-[#EAE6DF] flex items-center justify-between gap-4 flex-wrap shrink-0">
          <div className="min-w-0">
            <h1 className="text-[18px] md:text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              {activeSection === 'Geral' ? 'Configurações Gerais' : activeSection}
            </h1>
            <p className="text-[12px] md:text-[12.5px] text-[#7A756C] mt-1">
              Gerencie as configurações do estúdio, preferências globais e chaves de acesso.
            </p>
          </div>
        </header>

        {/* Scrollable Form */}
        <div className="flex-1 overflow-y-auto thin-scroll px-4 md:px-8 py-4 md:py-6">
          {activeSection === 'Geral' ? (
            <div className="max-w-[920px]">
              <GeneralSettingsPanel />
            </div>
          ) : activeSection === 'Preferências' ? (
            <div className="max-w-[920px]">
              <PreferencesPanel />
            </div>
          ) : activeSection === 'Assistente & Live' ? (
            <div className="max-w-[920px]">
              <AssistantLivePanel />
            </div>
          ) : activeSection === 'Perfil & Conta' ? (
            <div className="max-w-[920px]">
              <ProfileAccountPanel />
            </div>
          ) : activeSection === 'Agentes & API' ? (
            <div className="max-w-[920px]">
              <AgentsApiPanel />
            </div>
          ) : activeSection === 'Planos & Faturamento' ? (
            <div className="max-w-[920px]">
              <BillingPanel />
            </div>
          ) : activeSection === 'Segurança' ? (
            <div className="max-w-[920px]">
              <SecurityKeysPanel />
            </div>
          ) : activeSection === 'Canais de Notificação' ? (
            <div className="max-w-[920px]">
              <NotificationsPanel />
            </div>
          ) : activeSection === 'Integrações' ? (
            <div className="max-w-[920px]">
              <IntegrationsPanel />
            </div>
          ) : activeSection === 'Sobre & Atualizações' ? (
            <div className="max-w-[920px]">
              <AboutUpdatesPanel />
            </div>
          ) : activeSection === 'Celular & Mobile' ? (
            <div className="max-w-[920px]">
              <MobilePanel />
            </div>
          ) : activeSection === 'Servidor & Cérebro' ? (
            <div className="max-w-[920px]">
              <ServerPanel />
            </div>
          ) : activeSection === 'Arquitetura' ? (
            <div className="max-w-[920px]">
              <ArchitectureCard />
            </div>
          ) : activeSection === 'Uso do computador' ? (
            <div className="max-w-[920px]">
              <ComputerUsePanel />
            </div>
          ) : (
          <div className="max-w-[920px] flex flex-col gap-7">
            {/* Section 1: Perfil do Estúdio */}
            <section className="pb-6 border-b border-[#EAE6DF]">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-4">
                Perfil do Estúdio
              </h2>

              <div className="flex flex-col gap-3.5">
                {/* Nome do Estúdio */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Nome do Estúdio
                  </label>
                  <div className="md:col-span-8 relative">
                    <input
                      type="text"
                      value={studioName}
                      onChange={(e) => setStudioName(e.target.value)}
                      className="w-full h-9 px-3.5 pr-9 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                    />
                    <Pencil className="w-3.5 h-3.5 text-[#8C877E] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* URL do Workspace */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    URL do Workspace
                  </label>
                  <div className="md:col-span-8 relative flex items-center">
                    <input
                      type="text"
                      readOnly
                      value={workspaceUrl}
                      className="w-full h-9 px-3.5 pr-20 rounded-xl bg-[#FDFBF7] border border-[#E5E0D6] text-[12.5px] text-[#6E6A63] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleCopyUrl}
                      className="absolute right-2.5 flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                    >
                      {copiedUrl ? (
                        <Check className="w-3 h-3 text-[#3A7D52]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedUrl ? 'Copiado' : 'Copiar'}</span>
                    </button>
                  </div>
                </div>

                {/* Língua padrão */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Língua padrão título
                  </label>
                  <div className="md:col-span-8">
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      className="w-full h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                    >
                      <option>Português (Brasil)</option>
                      <option>English (US)</option>
                      <option>Español</option>
                    </select>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Preferências de IA */}
            <section className="pb-6 border-b border-[#EAE6DF]">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-4">
                Preferências de IA
              </h2>

              <div className="flex flex-col gap-3.5">
                {/* Modelo padrão global */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Modelo padrão global
                  </label>
                  <div className="md:col-span-8">
                    <select
                      value={globalModel}
                      onChange={(e) => setGlobalModel(e.target.value)}
                      className="w-full h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                    >
                      <option>Calmon LLM / GPT-4o (Recomendado)</option>
                      <option>Gemini 4 Hydrogen</option>
                      <option>Claude Sonnet 4</option>
                    </select>
                  </div>
                </div>

                {/* Modo de execução */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Modo de execução
                  </label>
                  <div className="md:col-span-8 flex items-center flex-wrap gap-2">
                    {(
                      [
                        { id: 'Automático (Agente)', icon: Sparkles },
                        { id: 'Interativo', icon: Repeat },
                        { id: 'Assistido', icon: UserCheck },
                      ] as const
                    ).map(({ id, icon: Icon }) => {
                      const active = execMode === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setExecMode(id)}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[12px] transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium'
                              : 'bg-white border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 text-[#57534E]" />
                          <span>{id}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Histórico de conversas */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Histórico de conversas
                  </label>
                  <div className="md:col-span-8 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Switch
                        checked={storeHistory}
                        onChange={setStoreHistory}
                        label="Armazenar histórico e artefatos de projetos"
                      />
                      <span className="text-[12px] text-[#4A4640]">
                        Armazenar histórico e artefatos de projetos
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={storeHistory}
                        onClick={() => setStoreHistory((v) => !v)}
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                          storeHistory ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                            storeHistory ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                      <span className="text-[12px] text-[#4A4640]">
                        {storeHistory ? 'Ativado' : 'Desativado'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 3: Interface & Visual */}
            <section className="pb-6 border-b border-[#EAE6DF]">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-4">
                Interface &amp; Visual
              </h2>

              <div className="flex flex-col gap-3.5">
                {/* Tema do sistema */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Tema do sistema
                  </label>
                  <div className="md:col-span-8 flex items-center flex-wrap gap-2">
                    {(
                      [
                        { id: 'Claro (Alabastro)', icon: Sun },
                        { id: 'Escuro', icon: Moon },
                        { id: 'Sistema', icon: Monitor },
                      ] as const
                    ).map(({ id, icon: Icon }) => {
                      const active = theme === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setTheme(id)}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[12px] transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium'
                              : 'bg-white border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 text-[#57534E]" />
                          <span>{id}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Densidade visual */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Densidade visual
                  </label>
                  <div className="md:col-span-8 flex items-center flex-wrap gap-2">
                    {(['Compacto', 'Padrão', 'Espaçoso'] as const).map((item) => {
                      const active = density === item;
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => setDensity(item)}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[12px] transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium'
                              : 'bg-white border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]'
                          }`}
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5 text-[#57534E]" />
                          <span>{item}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Tamanho do texto */}
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Tamanho do texto
                  </label>
                  <div className="md:col-span-8">
                    <select
                      value={fontSize}
                      onChange={(e) => setFontSize(e.target.value)}
                      className="w-full h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                    >
                      <option>Padrão (14px)</option>
                      <option>Compacto (13px)</option>
                      <option>Confortável (15px)</option>
                    </select>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 4: Armazenamento & Privacidade */}
            <section className="pb-4">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-4">
                Armazenamento &amp; Privacidade
              </h2>

              <div className="flex flex-col gap-3.5">
                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Retenção de dados
                  </label>
                  <div className="md:col-span-8">
                    <select
                      value={retention}
                      onChange={(e) => setRetention(e.target.value)}
                      className="w-full h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                    >
                      <option>90 dias (Padrão do estúdio)</option>
                      <option>30 dias</option>
                      <option>1 ano</option>
                      <option>Indeterminado</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-2">
                  <label className="md:col-span-4 text-[12.5px] text-[#2C2A27]">
                    Compartilhamento de dados
                  </label>
                  <div className="md:col-span-8 flex items-center gap-2.5">
                    <Switch
                      checked={shareAnonymous}
                      onChange={setShareAnonymous}
                      label="Compartilhar dados anônimos para melhoria do modelo"
                    />
                    <span className="text-[12px] text-[#4A4640]">
                      Compartilhar dados anônimos para melhoria do modelo
                    </span>
                  </div>
                </div>
              </div>
            </section>
          </div>
          )}
        </div>

        {/* Sticky Footer Actions */}
        {activeSection !== 'Geral' &&
          activeSection !== 'Perfil & Conta' &&
          activeSection !== 'Preferências' &&
          activeSection !== 'Assistente & Live' &&
          activeSection !== 'Agentes & API' &&
          activeSection !== 'Planos & Faturamento' &&
          activeSection !== 'Segurança' &&
          activeSection !== 'Canais de Notificação' &&
          activeSection !== 'Integrações' &&
          activeSection !== 'Sobre & Atualizações' &&
          activeSection !== 'Celular & Mobile' &&
          activeSection !== 'Servidor & Cérebro' &&
          activeSection !== 'Arquitetura' &&
          activeSection !== 'Uso do computador' && (
        <footer className="px-8 py-3.5 border-t border-[#EAE6DF] bg-[#F7F5F0] flex items-center justify-end gap-2.5 shrink-0">
          <Button
            variant="secondary"
            onClick={handleDiscard}
          >
            Descartar
          </Button>
          <button
            type="button"
            onClick={() => {
              setSavedNotice(true);
              setTimeout(() => setSavedNotice(false), 1600);
            }}
            className="px-4 py-2 rounded-xl bg-[#ECE7DD] hover:bg-[#E2DCD0] border border-[#DDD6C8] text-[12.5px] font-medium text-[#1E1D1B] transition-colors cursor-pointer"
          >
            {savedNotice ? 'Alterações salvas!' : 'Salvar alterações'}
          </button>
        </footer>
        )}
      </main>
      )}
    </div>
  );
}
