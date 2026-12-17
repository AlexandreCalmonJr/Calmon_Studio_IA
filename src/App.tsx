import React, { useState, useEffect, useMemo, Suspense, lazy } from 'react';
import { AuthGate } from './features/auth/AuthGate';
import { PrimaryRail } from './shared/navigation/PrimaryRail';
import { AppTopBar } from './shared/layout/AppTopBar';
import { AppShell } from './shared/layout/AppShell';
import { VOICE_HUD_STATE_EVENT, VOICE_HUD_TOGGLE_EVENT } from './shared/navigation/AiOrbButton';
import { LaunchpadGlyph } from './shared/navigation/NavIcon';
import { AgentInfo } from './types';
import { fetchAgents } from './api';
import {
  ShieldAlert,
  PanelLeft,
  PanelBottom,
} from 'lucide-react';
import { useWakeWordListener } from './hooks/useWakeWordListener';
import { usePageVisibility } from './hooks/usePageVisibility';
import { useShellPreferences } from './hooks/useShellPreferences';
import { useSystemPolling } from './hooks/useSystemPolling';
import { subscribeAppEvent } from './shared/state/appBus';
import { getUserProfile, type UserProfileData } from './services/security/userProfile';
import { ToastContainer, notify } from './shared/common/Toast';
import {
  computeDockClearancePx,
  resolveDockFavoriteItems,
  resolveVisibleNavModules,
} from './services/system/navigationShell';
import { ErrorBanner } from './shared/layout/StateFeedback';
import { isSubRoutePath, pathForTab, tabFromLocation, updateDocumentTitle } from './router';
import { API_BASE } from './services/api/client';
import { apiFetch } from './services/chat/sessionTransport';
import { consumeAssistantStream } from './services/assistant/sessions/assistantStream';
import { reportClientError } from './services/system/clientErrors';
import { Button } from './components/ui';
import {
  AssistantIdentityProvider,
  useAssistantIdentity,
} from './context/AssistantIdentityContext';
import {
  fetchModulePacks,
  installModulePack,
  PACKS_UPDATED_EVENT,
  type ModulePacksPayload,
} from './services/api/packs';
import {
  findPackProvidingTab,
  isTabUnlockedByPacks,
  type ModulePackDefinition,
} from './services/store/modulePackEngine';

const LaunchpadOverlay = lazy(() =>
  import('./shared/navigation/LaunchpadOverlay').then((m) => ({ default: m.LaunchpadOverlay }))
);
const SetupWizardModal = lazy(() =>
  import('./shared/common/SetupWizardModal').then((m) => ({ default: m.SetupWizardModal }))
);
const InitialPasswordChangeModal = lazy(() =>
  import('./shared/common/InitialPasswordChangeModal').then((m) => ({
    default: m.InitialPasswordChangeModal,
  }))
);
const GuidedTour = lazy(() =>
  import('./shared/common/GuidedTour').then((m) => ({ default: m.GuidedTour }))
);
const CommandPalette = lazy(() =>
  import('./shared/common/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const VoiceLiveHudModal = lazy(() =>
  import('./features/companion/VoiceLiveHudModal').then((m) => ({ default: m.VoiceLiveHudModal }))
);
const VoiceCalibrationModal = lazy(() =>
  import('./features/companion/VoiceCalibrationModal').then((m) => ({
    default: m.VoiceCalibrationModal,
  }))
);
const UserProfileModal = lazy(() =>
  import('./shared/common/UserProfileModal').then((m) => ({ default: m.UserProfileModal }))
);
const AgentDock = lazy(() =>
  import('./shared/navigation/AgentDock').then((m) => ({ default: m.AgentDock }))
);
const UpdateBanner = lazy(() =>
  import('./shared/common/UpdateBanner').then((m) => ({ default: m.UpdateBanner }))
);
const OfflineIndicator = lazy(() =>
  import('./shared/network/OfflineIndicator').then((m) => ({ default: m.OfflineIndicator }))
);
const ApprovalPromptHost = lazy(() =>
  import('./shared/common/ApprovalPromptHost').then((m) => ({ default: m.ApprovalPromptHost }))
);

// Code splitting: cada tela é carregada sob demanda
const Overview = lazy(() =>
  import('./features/overview/Overview').then((m) => ({ default: m.Overview }))
);
const AssistantHudView = lazy(() =>
  import('./features/assistant/hud/AssistantHudView').then((m) => ({ default: m.AssistantHudView }))
);
const MobileCompanionShell = lazy(() =>
  import('./features/mobile/MobileCompanionShell').then((m) => ({
    default: m.MobileCompanionShell,
  }))
);
const ChatMaster = lazy(() =>
  import('./features/chat/ChatMaster').then((m) => ({ default: m.ChatMaster }))
);
const ApprovalCenter = lazy(() =>
  import('./features/approvals/ApprovalCenter').then((m) => ({ default: m.ApprovalCenter }))
);
const ProjectWorkspaceView = lazy(() =>
  import('./features/workspace/ProjectWorkspaceView').then((m) => ({ default: m.ProjectWorkspaceView }))
);
const AgentCenterView = lazy(() =>
  import('./features/agents/AgentCenterView').then((m) => ({ default: m.AgentCenterView }))
);
const TaskManagerView = lazy(() =>
  import('./features/tasks/TaskManagerView').then((m) => ({ default: m.TaskManagerView }))
);

const SkillsManagerView = lazy(() =>
  import('./features/skills/SkillsManagerView').then((m) => ({ default: m.SkillsManagerView }))
);
const PackStoreView = lazy(() =>
  import('./features/store/PackStoreView').then((m) => ({ default: m.PackStoreView }))
);
const PackStudioAdminView = lazy(() =>
  import('./features/store/PackStudioAdminView').then((m) => ({ default: m.PackStudioAdminView }))
);
const ArchitectureAgentView = lazy(() =>
  import('./features/architecture/ArchitectureAgentView').then((m) => ({
    default: m.ArchitectureAgentView,
  }))
);
const ServerLogsView = lazy(() =>
  import('./features/logs/ServerLogsView').then((m) => ({ default: m.ServerLogsView }))
);
const HardwareAdvisorView = lazy(() =>
  import('./features/hardware/HardwareAdvisorView').then((m) => ({ default: m.HardwareAdvisorView }))
);
const KnowledgeVaultView = lazy(() =>
  import('./features/knowledge/KnowledgeVaultView').then((m) => ({ default: m.KnowledgeVaultView }))
);
const BackendStudioView = lazy(() =>
  import('./features/studios/BackendStudioView').then((m) => ({ default: m.BackendStudioView }))
);
const QualityStudioView = lazy(() =>
  import('./features/studios/QualityStudioView').then((m) => ({ default: m.QualityStudioView }))
);
const DesignStudioView = lazy(() =>
  import('./features/studios/DesignStudioView').then((m) => ({ default: m.DesignStudioView }))
);
const ExecutiveReportView = lazy(() =>
  import('./features/executive/ExecutiveReportView').then((m) => ({ default: m.ExecutiveReportView }))
);
const CodingAgentView = lazy(() =>
  import('./features/coding/CodingAgentView').then((m) => ({ default: m.CodingAgentView }))
);
const LearningCenterView = lazy(() =>
  import('./features/learning/LearningCenterView').then((m) => ({ default: m.LearningCenterView }))
);
const AgentOfficeView = lazy(() =>
  import('./features/office/AgentOfficeView').then((m) => ({ default: m.AgentOfficeView }))
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const ModelManagerView = lazy(() =>
  import('./features/models/ModelManagerView').then((m) => ({ default: m.ModelManagerView }))
);
const WorkflowCanvasView = lazy(() =>
  import('./features/workflows/WorkflowCanvasView').then((m) => ({ default: m.WorkflowCanvasView }))
);
const UsageAnalyticsView = lazy(() =>
  import('./features/usage/UsageAnalyticsView').then((m) => ({ default: m.UsageAnalyticsView }))
);
const CompanionHubView = lazy(() =>
  import('./features/companion/CompanionHubView').then((m) => ({ default: m.CompanionHubView }))
);
const RemoteControlView = lazy(() =>
  import('./features/remote/RemoteControlView').then((m) => ({ default: m.RemoteControlView }))
);
const CreativeMediaStudioView = lazy(() =>
  import('./features/studio/CreativeMediaStudioView').then((m) => ({
    default: m.CreativeMediaStudioView,
  }))
);
const AppBuilderView = lazy(() =>
  import('./features/studio/AppBuilderView').then((m) => ({
    default: m.AppBuilderView,
  }))
);
const GitHubImporterView = lazy(() =>
  import('./features/github/GitHubImporterView').then((m) => ({
    default: m.GitHubImporterView,
  }))
);
const AndroidMobileHubView = lazy(() =>
  import('./features/mobile/AndroidMobileHubView').then((m) => ({
    default: m.AndroidMobileHubView,
  }))
);
const BrainServerHubView = lazy(() =>
  import('./features/brain/BrainServerHubView').then((m) => ({
    default: m.BrainServerHubView,
  }))
);
const StudiosHubView = lazy(() =>
  import('./features/studios/StudiosHubView').then((m) => ({
    default: m.StudiosHubView,
  }))
);
const OpsCenterView = lazy(() =>
  import('./features/ops/OpsCenterView').then((m) => ({
    default: m.OpsCenterView,
  }))
);
const MonitoringView = lazy(() =>
  import('./features/monitoring/MonitoringView').then((m) => ({
    default: m.MonitoringView,
  }))
);
const ServicesView = lazy(() =>
  import('./features/services/ServicesView').then((m) => ({
    default: m.ServicesView,
  }))
);
const StorageView = lazy(() =>
  import('./features/storage/StorageView').then((m) => ({
    default: m.StorageView,
  }))
);
const AboutView = lazy(() =>
  import('./features/about/AboutView').then((m) => ({
    default: m.AboutView,
  }))
);
const FilesView = lazy(() =>
  import('./features/files/FilesView').then((m) => ({
    default: m.FilesView,
  }))
);
const GitRepositoriesView = lazy(() =>
  import('./features/git/GitRepositoriesView').then((m) => ({
    default: m.GitRepositoriesView,
  }))
);
const ExecutionsView = lazy(() =>
  import('./features/executions/ExecutionsView').then((m) => ({
    default: m.ExecutionsView,
  }))
);

/**
 * Telas que ocupam toda a área útil com layout e cabeçalho internos próprios.
 */
const FULLSCREEN_TABS = new Set(['assistant', 'chat', 'workflows', 'settings', 'learning', 'skills', 'store']);
const NO_HEADER_TABS = new Set(['assistant', 'chat', 'workflows']);

const TAB_LABELS: Record<string, { section: string; title: string }> = {
  assistant: { section: 'Estúdio', title: 'Assistente' },
  overview: { section: 'Principal', title: 'Visão Geral' },
  chat: { section: 'Estúdio', title: 'AI Studio' },
  tasks: { section: 'Produtividade', title: 'Tarefas' },
  workflows: { section: 'Produtividade', title: 'Monitor de Fluxo de Tarefas' },
  workspace: { section: 'Principal', title: 'Projetos & Biblioteca' },
  coding: { section: 'Engenharia', title: 'Code Studio' },
  agents: { section: 'Inteligência', title: 'Central de Agentes' },
  architecture: { section: 'Engenharia', title: 'Agente de Arquitetura' },
  models: { section: 'Inteligência', title: 'Central de Modelos & Hardware' },
  knowledge: { section: 'Inteligência', title: 'Conhecimento & RAG' },
  skills: { section: 'Inteligência', title: 'Habilidades & Ferramentas' },
  store: { section: 'Loja Unificada', title: 'Loja de Pacotes, Núcleos & Habilidades' },
  pack_studio: { section: 'Admin & Dev', title: 'Estúdio de Pacotes' },
  approvals: { section: 'Governança', title: 'Central de Aprovações' },
  usage: { section: 'Governança', title: 'Uso & Custos' },
  security: { section: 'Governança', title: 'Segurança & Auditoria' },
  backend_studio: { section: 'Estúdios', title: 'Backend Studio' },
  quality: { section: 'Estúdios', title: 'Qualidade & QA' },
  design: { section: 'Estúdios', title: 'Design Studio' },
  office: { section: 'Principal', title: 'Escritório Isométrico' },
  executive_report: { section: 'Governança', title: 'Relatório Executivo ROI' },
  advisor: { section: 'Inteligência', title: 'Diagnóstico de Hardware' },
  server_logs: { section: 'Sistema', title: 'Logs do Servidor' },
  remote: { section: 'Ecossistema', title: 'Controle Remoto' },
  learning: { section: 'Suporte', title: 'Central de Ajuda' },
  settings: { section: 'Sistema', title: 'Configurações' },
  companion: { section: 'Ecossistema', title: 'Voz, PWA & Companion' },
  creative_studio: { section: 'Principal', title: 'Estúdio Criativo' },
  app_builder: { section: 'Principal', title: 'Construtor de Apps' },
  github_import: { section: 'Engenharia', title: 'Importar do GitHub' },
  android_app: { section: 'Ecossistema', title: 'App Mobile Android' },
  brain_server: { section: 'Ecossistema', title: 'Cérebros & Servidor' },
  studios_hub: { section: 'Estúdios & Extensões', title: 'Hub de Estúdios' },
  ops: { section: 'Sistema & Loja', title: 'Central de Operações' },
  monitoring: { section: 'Sistema', title: 'Monitoramento' },
  services: { section: 'Sistema', title: 'Serviços' },
  storage: { section: 'Sistema', title: 'Armazenamento & Backup' },
  about: { section: 'Sistema', title: 'Sobre o Calmon Studio' },
  files: { section: 'Engenharia', title: 'Arquivos do Workspace' },
  git: { section: 'Engenharia', title: 'Git & Repositórios' },
  executions: { section: 'Engenharia', title: 'Histórico de Execuções' },
  not_found: { section: 'calmon', title: 'Página não encontrada' },
};

const ViewFallback: React.FC = () => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '56px 16px',
      color: 'var(--text-secondary)',
      fontSize: '0.86rem',
    }}
  >
    Carregando módulo...
  </div>
);

class ModuleErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    void reportClientError({
      source: 'react.boundary',
      message: error.message || 'Falha ao renderizar módulo',
      stack: error.stack,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: '24px' }}>
          <ErrorBanner
            message={`Não foi possível renderizar este módulo (${this.state.error.message}).`}
            onRetry={() => this.setState({ error: null })}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

const NotFoundView: React.FC<{ onGoHome: () => void }> = ({ onGoHome }) => (
  <section
    role="status"
    aria-labelledby="not-found-title"
    style={{
      minHeight: '60vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '12px',
      textAlign: 'center',
      color: 'var(--text-secondary)',
    }}
  >
    <div style={{ fontSize: '3rem', color: 'var(--accent-light)', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
      404
    </div>
    <h1 id="not-found-title" style={{ color: 'var(--text-primary)', fontSize: '1.35rem' }}>
      Página não encontrada
    </h1>
    <p style={{ maxWidth: '420px', fontSize: '0.9rem' }}>
      Este endereço não corresponde a uma página disponível no Calmon Studio.
    </p>
    <Button type="button"
      variant="primary" onClick={onGoHome}>
      Ir para a Visão Geral
    </Button>
  </section>
);

const DashboardApp: React.FC = () => {
  const { assistantName, experienceMode, setExperienceMode, profile: identityProfile, updateIdentityProfile } = useAssistantIdentity();
  const isSimpleMode = experienceMode === 'simple';
  const [authPermissions, setAuthPermissions] = useState<string[]>([]);
  const [authRole, setAuthRole] = useState<string | null>(null);
  const [authKind, setAuthKind] = useState<string | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [authMustChangePassword, setAuthMustChangePassword] = useState(false);
  const [guidedTourOpen, setGuidedTourOpen] = useState(false);
  const [learningContextTab, setLearningContextTab] = useState('overview');

  const hasPermission = (permission: string) =>
    authPermissions.includes('*') || authPermissions.includes(permission);

  const canAccessTab = (tab: string) => {
    if (tab === 'not_found') return true;
    if (tab === 'advisor' || tab === 'server_logs' || tab === 'remote')
      return authKind === 'human' && authRole === 'admin';
    const required: Record<string, string> = {
      chat: 'chat:read',
      overview: 'system:read',
      approvals: 'approvals:read',
      design: 'studios:read',
      office: 'agents:read',
      workspace: 'workspace:read',
      models: 'models:read',
      coding: 'coding:read',
      agents: 'agents:read',
      knowledge: 'knowledge:read',
      tasks: 'tasks:read',
      backend_studio: 'studios:read',
      quality: 'studios:read',
      skills: 'skills:read',
      security: 'security:read',
      executive_report: 'studios:read',
      learning: 'profile:read',
      settings: 'profile:read',
      workflows: 'studios:read',
      usage: 'system:read',
      store: 'skills:read',
      ops: 'system:read',
      monitoring: 'system:read',
      services: 'system:read',
      storage: 'system:read',
      files: 'workspace:read',
      git: 'workspace:read',
      executions: 'system:read',
    };
    return !required[tab] || hasPermission(required[tab]);
  };

  const [activeTab, setActiveTab] = useState<string>(() =>
    tabFromLocation(window.location.pathname, window.location.search)
  );
  const [showSetupWizard, setShowSetupWizard] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showVoiceHud, setShowVoiceHud] = useState(false);
  const [showVoiceCalibration, setShowVoiceCalibration] = useState(false);
  const [pendingVoiceCommand, setPendingVoiceCommand] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileData>(getUserProfile);
  const [launchpadOpen, setLaunchpadOpen] = useState(false);
  const [installedAgents, setInstalledAgents] = useState<AgentInfo[]>([]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const {
    themeMode,
    themeQuickLabel,
    handleCycleTheme,
    isSidebarCollapsed,
    isSidebarHidden,
    dockFavorites,
    showDynamicIsland,
    showAgentDock,
    effectiveDockMinimized,
    handleToggleSidebar,
    handleToggleSidebarHidden,
    handleToggleAgentDock,
    handleToggleDockMinimized,
    handleToggleDockFavorite,
  } = useShellPreferences({ activeTab, setMobileNavOpen });

  const wakeWord = useWakeWordListener({
    assistantName,
    paused: showVoiceHud || showVoiceCalibration,
    onWakeDetected: ({ command }) => {
      setPendingVoiceCommand(command || null);
      setShowVoiceHud(true);
    },
  });

  useEffect(() => {
    const handleToggle = () => {
      setPendingVoiceCommand(null);
      setShowVoiceHud((prev) => !prev);
    };
    const handleOpenCalibration = () => {
      setShowVoiceHud(false);
      setShowVoiceCalibration(true);
    };
    window.addEventListener(VOICE_HUD_TOGGLE_EVENT, handleToggle);
    window.addEventListener('calmon:open-voice-calibration', handleOpenCalibration);
    return () => {
      window.removeEventListener(VOICE_HUD_TOGGLE_EVENT, handleToggle);
      window.removeEventListener('calmon:open-voice-calibration', handleOpenCalibration);
    };
  }, []);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent(VOICE_HUD_STATE_EVENT, {
        detail: { active: showVoiceHud || wakeWord.enabled },
      })
    );
  }, [showVoiceHud, wakeWord.enabled]);

  useEffect(() => {
    setUserProfile(identityProfile);
  }, [identityProfile]);
  const [attachedProjectId, setAttachedProjectId] = useState<string | null>(null);
  const [targetChatSessionId, setTargetChatSessionId] = useState<string | null>(null);
  const [pendingChatPrompt, setPendingChatPrompt] = useState<string | null>(null);
  const {
    health,
    approvals,
    healthLoading,
    approvalsLoading,
    healthError,
    approvalsError,
    systemResources,
    loadData,
  } = useSystemPolling();
  const [installedPackIds, setInstalledPackIds] = useState<string[] | null>(null);
  const [customPacks, setCustomPacks] = useState<ModulePackDefinition[]>([]);
  const [installingRequiredPack, setInstallingRequiredPack] = useState(false);

  const canManagePacks = authRole === 'admin' || authRole === 'developer';

  useEffect(() => {
    if (!authLoaded) return;
    let active = true;
    fetchModulePacks()
      .then((res) => {
        if (active) {
          setInstalledPackIds(res.installed_pack_ids);
          setCustomPacks(res.custom_packs || []);
        }
      })
      .catch(() => {
        if (active) setInstalledPackIds(null);
      });

    const onPacksUpdated = (e: Event) => {
      const detail = (e as CustomEvent<ModulePacksPayload>).detail;
      if (detail?.installed_pack_ids) {
        setInstalledPackIds(detail.installed_pack_ids);
      }
      if (detail?.custom_packs) {
        setCustomPacks(detail.custom_packs);
      }
    };
    window.addEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
    return () => {
      active = false;
      window.removeEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
    };
  }, [authLoaded]);

  useEffect(() => {
    if (!authLoaded) return;
    let active = true;
    const syncAgents = () => {
      fetchAgents()
        .then((list) => {
          if (active && Array.isArray(list)) setInstalledAgents(list);
        })
        .catch((err) => {
          if (!active) return;
          console.error('[agents] falha ao carregar agentes', err);
          notify('Não foi possível carregar os agentes.', 'error');
        });
    };
    syncAgents();
    const unsubAgents = subscribeAppEvent('calmon:agents-updated', syncAgents);
    window.addEventListener('calmon:dock-updated', syncAgents);
    window.addEventListener(PACKS_UPDATED_EVENT, syncAgents);
    return () => {
      active = false;
      unsubAgents();
      window.removeEventListener('calmon:dock-updated', syncAgents);
      window.removeEventListener(PACKS_UPDATED_EVENT, syncAgents);
    };
  }, [authLoaded]);

  const [chatLoaded, setChatLoaded] = useState(
    () => tabFromLocation(window.location.pathname, window.location.search) === 'chat'
  );

  useEffect(() => {
    const controller = new AbortController();
    apiFetch(`${API_BASE}/auth/me`, { credentials: 'include', signal: controller.signal })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (controller.signal.aborted) return;
        setAuthPermissions(Array.isArray(principal?.permissions) ? principal.permissions : []);
        setAuthRole(typeof principal?.role === 'string' ? principal.role : null);
        setAuthKind(typeof principal?.kind === 'string' ? principal.kind : null);
        setAuthMustChangePassword(principal?.must_change_password === true);
        setAuthLoaded(true);
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setAuthPermissions([]);
        setAuthRole(null);
        setAuthKind(null);
        setAuthMustChangePassword(false);
        setAuthLoaded(true);
      });
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!authLoaded || authKind !== 'human' || authRole !== 'admin') return;
    const controller = new AbortController();
    apiFetch(`${API_BASE}/system/onboarding`, { credentials: 'include', signal: controller.signal })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (!controller.signal.aborted) setShowSetupWizard(status?.completed !== true);
      })
      .catch((err) => {
        if (!controller.signal.aborted && !(err instanceof Error && err.name === 'AbortError')) {
          setShowSetupWizard(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [authLoaded, authKind, authRole]);

  const navigate = (tab: string) => {
    if (tab === 'learning' && activeTab !== 'learning') setLearningContextTab(activeTab);
    const path = pathForTab(tab);
    if (path === '/404') return;
    setActiveTab(tab);
    setMobileNavOpen(false);
    setLaunchpadOpen(false);
    if (tab === 'chat') setChatLoaded(true);
    if (window.location.pathname !== path) {
      window.history.pushState({ tab }, '', path);
    }
  };

  const handleStartChatFromOverview = (prompt?: string) => {
    if (prompt && prompt.trim()) {
      setTargetChatSessionId('new_' + Date.now());
      setPendingChatPrompt(prompt.trim());
    }
    navigate('chat');
  };

  useEffect(() => {
    const initialTab = tabFromLocation(window.location.pathname, window.location.search);
    const initialPath = pathForTab(initialTab);
    if (
      initialTab !== 'not_found' &&
      window.location.pathname !== initialPath &&
      !isSubRoutePath(window.location.pathname)
    ) {
      window.history.replaceState({ tab: initialTab }, '', initialPath);
    }

    const handlePopState = () => {
      const tab = tabFromLocation(window.location.pathname, window.location.search);
      setActiveTab(tab);
      if (tab === 'chat') setChatLoaded(true);
    };

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.altKey) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((prev) => !prev);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setShowCommandPalette(false);
        setLaunchpadOpen((prev) => !prev);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleToggleSidebar();
      }
    };

    const handleToggleLaunchpadEvent = () => {
      setLaunchpadOpen((prev) => !prev);
    };

    const handleToggleSidebarHiddenEvent = () => {
      handleToggleSidebarHidden();
    };

    const handleOpenAndroidPairing = () => {
      navigate('android_app');
    };

    const handleOpenBrainManager = () => {
      navigate('brain_server');
    };

    const unsubAndroidPairing = subscribeAppEvent('calmon:open-android-pairing', handleOpenAndroidPairing);
    const unsubAgentChat = subscribeAppEvent('calmon:open-agent-chat', (detail) => {
      if (detail?.agentId) {
        setTargetChatSessionId(`agent_${detail.agentId}`);
        navigate('chat');
      }
    });

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('calmon:open-brain-manager', handleOpenBrainManager);
    window.addEventListener('calmon:toggle-launchpad', handleToggleLaunchpadEvent);
    window.addEventListener('calmon:toggle-sidebar-hidden', handleToggleSidebarHiddenEvent);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleGlobalKeyDown);
      unsubAndroidPairing();
      window.removeEventListener('calmon:open-brain-manager', handleOpenBrainManager);
      unsubAgentChat();
      window.removeEventListener('calmon:toggle-launchpad', handleToggleLaunchpadEvent);
      window.removeEventListener('calmon:toggle-sidebar-hidden', handleToggleSidebarHiddenEvent);
    };
  }, []);

  const pendingApprovalsCount = approvals.filter((a) => a.status === 'pending').length;
  const activeMeta = TAB_LABELS[activeTab] || { section: 'JARVIS', title: 'Workspace' };

  useEffect(() => {
    updateDocumentTitle(activeTab, activeMeta.title);
  }, [activeTab, activeMeta.title]);
  const isFullscreenTab = FULLSCREEN_TABS.has(activeTab);
  const showEscapePill = isSidebarHidden && !showAgentDock && NO_HEADER_TABS.has(activeTab);
  const dockClearance = computeDockClearancePx({
    showDock: showAgentDock,
    isMinimized: effectiveDockMinimized,
    showEscapePill,
  });

  const launchpadModules = useMemo(
    () =>
      resolveVisibleNavModules({
        // O modo simples compacta o rail; o Launchpad continua sendo a porta
        // de entrada para todos os módulos que o usuário pode acessar.
        isSimpleMode: false,
        installedPackIds,
        customPacks,
        canManagePacks,
        canAccessTab,
        includeLaunchpadOnly: true,
      }),
    [installedPackIds, customPacks, canManagePacks, authPermissions, authRole, authKind]
  );

  const dockFavoriteItems = useMemo(
    () =>
      resolveDockFavoriteItems(dockFavorites, {
        isSimpleMode,
        installedPackIds,
        customPacks,
        canManagePacks,
        canAccessTab,
      }),
    [dockFavorites, isSimpleMode, installedPackIds, customPacks, canManagePacks, authPermissions, authRole, authKind]
  );

  return (
    <AppShell
      style={{ '--calmon-dock-clearance': dockClearance } as React.CSSProperties}
      railOpen={mobileNavOpen}
      onRailClose={() => setMobileNavOpen(false)}
      mainInset={isFullscreenTab ? 'none' : activeTab === 'coding' ? 'compact' : 'page'}
      mainScroll={isFullscreenTab ? 'hidden' : 'auto'}
      rail={
        /* Sidebar Flutuante macOS (256px expandida / 74px compacta / ocultável / gaveta no mobile) */
        <PrimaryRail
        activeTab={activeTab}
        onNavigate={navigate}
        collapsed={isSidebarCollapsed}
        hidden={isSidebarHidden}
        mobileOpen={mobileNavOpen}
        onToggleCollapse={handleToggleSidebar}
        onToggleHidden={handleToggleSidebarHidden}
        pendingApprovalsCount={pendingApprovalsCount}
        installedPackIds={installedPackIds}
        customPacks={customPacks}
        canManagePacks={canManagePacks}
        canAccessTab={canAccessTab}
        assistantName={assistantName}
        experienceMode={experienceMode}
        onToggleExperienceMode={() => void setExperienceMode(isSimpleMode ? 'engineering' : 'simple')}
        onOpenSettings={() => navigate('settings')}
        onOpenHelp={() => navigate('learning')}
        onOpenProfile={() => setShowProfileModal(true)}
        />
      }
      topbar={
        <>
          <Suspense fallback={null}>
            <UpdateBanner />
          </Suspense>
          {/* Top Bar Global (Contrato SaaS limpo, sem sobreposição) */}
          {!NO_HEADER_TABS.has(activeTab) && (
            <AppTopBar
            isSidebarHidden={isSidebarHidden}
            onToggleSidebar={handleToggleSidebar}
            isSimpleMode={isSimpleMode}
            launchpadOpen={launchpadOpen}
            onToggleLaunchpad={() => setLaunchpadOpen((prev) => !prev)}
            activeMeta={activeMeta}
            showDynamicIsland={showDynamicIsland}
            systemResources={systemResources}
            onOpenVoiceHud={() => setShowVoiceHud(true)}
            onOpenCommandPalette={() => setShowCommandPalette(true)}
            pendingApprovalsCount={pendingApprovalsCount}
            onNavigate={navigate}
            onNewChat={() => {
              setTargetChatSessionId('new_' + Date.now());
              navigate('chat');
            }}
            showAgentDock={showAgentDock}
            onToggleAgentDock={handleToggleAgentDock}
            themeMode={themeMode}
            themeQuickLabel={themeQuickLabel}
            onCycleTheme={handleCycleTheme}
            avatarText={
              userProfile.avatarIcon ||
              (userProfile.displayName ? userProfile.displayName.charAt(0).toUpperCase() : 'A')
            }
            onOpenProfileModal={() => setShowProfileModal(true)}
          />
        )}
        </>
      }
    >
          {!authLoaded ? (
            <ViewFallback />
          ) : !canAccessTab(activeTab) ? (
            <section
              role="alert"
              style={{
                minHeight: '55vh',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '12px',
                textAlign: 'center',
                color: 'var(--text-secondary)',
              }}
            >
              <ShieldAlert size={30} color="var(--accent-light)" />
              <h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.15rem' }}>
                Acesso não disponível
              </h2>
              <p style={{ maxWidth: '440px', margin: 0, fontSize: '0.88rem' }}>
                O seu perfil não possui a permissão necessária para abrir este módulo. Se precisar
                de acesso, contate o administrador da plataforma.
              </p>
              <Button
                type="button"
                variant="primary"
                onClick={() => navigate(hasPermission('system:read') ? 'overview' : 'chat')}
              >
                Voltar
              </Button>
            </section>
          ) : activeTab === 'not_found' ? (
            <NotFoundView onGoHome={() => navigate('overview')} />
          ) : installedPackIds &&
            !isTabUnlockedByPacks(activeTab, installedPackIds, customPacks) ? (
            (() => {
              const requiredPack = findPackProvidingTab(activeTab, customPacks);
              return (
                <section className="calmon-locked-module-card" aria-label="Módulo modular não instalado">
                  <p className="calmon-kicker-text">
                    <span>Módulo sob demanda</span>
                    {requiredPack && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>{requiredPack.category_label}</span>
                      </>
                    )}
                  </p>
                  <h2 className="calmon-locked-module-title">
                    {requiredPack
                      ? `Instale o pacote "${requiredPack.name}" para liberar este módulo`
                      : 'Este módulo faz parte de um pacote opcional'}
                  </h2>
                  <p className="calmon-locked-module-desc">
                    {requiredPack
                      ? requiredPack.description
                      : 'Abra a Loja de Pacotes para ativar este conjunto de módulos, agentes especialistas e trilhas de estudo.'}
                  </p>
                  <div className="calmon-locked-module-actions">
                    {requiredPack && (
                      <Button
                        type="button"
                        variant="primary"
                        disabled={installingRequiredPack}
                        onClick={async () => {
                          setInstallingRequiredPack(true);
                          try {
                            const updated = await installModulePack(requiredPack.id);
                            setInstalledPackIds(updated.installed_pack_ids);
                            if (updated.custom_packs) setCustomPacks(updated.custom_packs);
                          } finally {
                            setInstallingRequiredPack(false);
                          }
                        }}
                      >
                        {installingRequiredPack
                          ? 'Instalando pacote...'
                          : `Instalar ${requiredPack.name}`}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => navigate('store')}
                    >
                      Abrir Loja de Pacotes
                    </Button>
                  </div>
                </section>
              );
            })()
          ) : (
            activeTab !== 'chat' && (
            <div
              className="calmon-view-enter"
              key={`view-${activeTab}`}
              style={
                isFullscreenTab
                  ? { width: '100%', height: '100%', minHeight: 0 }
                  : activeTab === 'coding'
                    ? { width: '100%', maxWidth: '1380px', height: '100%', margin: '0 auto', minHeight: 0 }
                    : { width: '100%', maxWidth: '1380px', margin: '0 auto' }
              }
            >
              <ModuleErrorBoundary key={activeTab}>
                <Suspense fallback={<ViewFallback />}>
                  {activeTab === 'assistant' && (
                    <AssistantHudView
                      systemResources={systemResources}
                      pendingApprovalsCount={pendingApprovalsCount}
                      onSwitchToStudio={(targetTab) => navigate(targetTab || 'overview')}
                      onSendToMaestro={async (promptText, onProgress, context) => {
                        const sessionId = context?.sessionId;
                        // A2/A3: tenta o SSE primeiro. O endpoint cobre tanto a
                        // resposta incremental do LLM quanto os comandos
                        // determinísticos (evento `final` único) e persiste o
                        // turno quando há `sessionId`.
                        try {
                          const streamRes = await apiFetch(
                            `${API_BASE}/assistant/command/stream`,
                            {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                Accept: 'text/event-stream',
                              },
                              body: JSON.stringify({
                                prompt: promptText,
                                ...(sessionId ? { sessionId } : {}),
                              }),
                            },
                            { timeoutMs: 90_000 }
                          );
                          if (streamRes.ok && streamRes.body) {
                            const streamed = await consumeAssistantStream(streamRes.body, {
                              onToken: onProgress,
                            });
                            if (streamed?.payload) {
                              const payload = streamed.payload as {
                                reply?: string;
                                route?: { actionKind?: string };
                                disambiguation?: unknown;
                              };
                              if (
                                payload.route?.actionKind &&
                                payload.route.actionKind !== 'chat' &&
                                payload.reply
                              ) {
                                return payload as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                              }
                              if (payload.disambiguation && payload.reply) {
                                return payload as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                              }
                              // F6-A: o HUD precisa do aviso de tools indisponíveis.
                              if (
                                (payload as { llm?: { toolsUnavailable?: boolean } }).llm
                                  ?.toolsUnavailable &&
                                payload.reply
                              ) {
                                return payload as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                              }
                            }
                            if (streamed?.reply) return streamed.reply;
                          }
                        } catch {
                          // segue para o caminho não-streaming abaixo
                        }

                        try {
                          const cmdRes = await apiFetch(`${API_BASE}/assistant/command`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              prompt: promptText,
                              ...(sessionId ? { sessionId } : {}),
                            }),
                          });
                          if (cmdRes.ok) {
                            const cmdData = (await cmdRes.json()) as {
                              reply?: string;
                              route?: { actionKind?: string };
                            };
                            if (cmdData.route?.actionKind && cmdData.route.actionKind !== 'chat' && cmdData.reply) {
                              return cmdData as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                            }
                            if ((cmdData as { disambiguation?: unknown }).disambiguation && cmdData.reply) {
                              return cmdData as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                            }
                            if (
                              (cmdData as { llm?: { toolsUnavailable?: boolean } }).llm
                                ?.toolsUnavailable &&
                              cmdData.reply
                            ) {
                              return cmdData as unknown as import('./features/assistant/hud/AssistantHudView').MaestroHudResponse;
                            }
                          }
                        } catch {
                          // fallback para chat principal
                        }
                        const res = await apiFetch(`${API_BASE}/chat`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            prompt: promptText,
                            session_id: 'assistant_hud_main',
                          }),
                        });
                        if (!res.ok) throw new Error('Falha ao consultar Maestro');
                        const data = (await res.json()) as { response?: string; text?: string };
                        return String(data.response || data.text || '').trim();
                      }}
                    />
                  )}
                  {activeTab === 'overview' && (
                    <Overview
                      health={health}
                      approvals={approvals}
                      healthLoading={healthLoading}
                      approvalsLoading={approvalsLoading}
                      healthError={healthError}
                      approvalsError={approvalsError}
                      onStartChat={handleStartChatFromOverview}
                      onNavigate={navigate}
                    />
                  )}
                  {activeTab === 'coding' && <CodingAgentView />}
                  {activeTab === 'workflows' && <WorkflowCanvasView />}
                  {activeTab === 'usage' && <UsageAnalyticsView />}
                  {activeTab === 'store' && (
                    <PackStoreView
                      onNavigate={navigate}
                      canManagePacks={canManagePacks}
                      onOpenAgentChat={(agentRole) => {
                        setTargetChatSessionId(`agent_${agentRole}`);
                        navigate('chat');
                      }}
                    />
                  )}
                  {activeTab === 'pack_studio' &&
                    (canManagePacks ? (
                      <PackStudioAdminView onNavigate={navigate} />
                    ) : (
                      <section className="calmon-locked-module-card" aria-label="Acesso restrito">
                        <h2 className="calmon-locked-module-title">
                          Acesso restrito a administradores e desenvolvedores
                        </h2>
                        <p className="calmon-locked-module-desc">
                          O Estúdio de Pacotes permite criar e publicar novos pacotes na Loja.
                          Solicite permissão de desenvolvedor ou administrador para acessar.
                        </p>
                        <div className="calmon-locked-module-actions">
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => navigate('store')}
                          >
                            Voltar para a Loja de Pacotes
                          </Button>
                        </div>
                      </section>
                    ))}
                  {activeTab === 'architecture' && (
                    <ArchitectureAgentView
                      onAskArchitect={handleStartChatFromOverview}
                      onNavigate={navigate}
                    />
                  )}
                  {activeTab === 'skills' && (
                    <SkillsManagerView
                      initialTab="skills"
                      onOpenGitHubImport={() => navigate('github_import')}
                    />
                  )}
                  {activeTab === 'approvals' && (
                    <ApprovalCenter
                      approvals={approvals}
                      onRefresh={loadData}
                      loading={approvalsLoading}
                      error={approvalsError}
                    />
                  )}
                  {activeTab === 'workspace' && (
                    <ProjectWorkspaceView
                      onSelectForChat={(id) => {
                        setAttachedProjectId(id);
                        navigate('chat');
                      }}
                    />
                  )}
                  {activeTab === 'office' && (
                    <AgentOfficeView
                      onSelectForChat={() => {
                        navigate('chat');
                      }}
                    />
                  )}
                  {activeTab === 'agents' && (
                    <AgentCenterView
                      onOpenGitHubImport={() => navigate('github_import')}
                      onOpenPackStore={() => navigate('store')}
                      onOpenArchitecture={() => navigate('architecture')}
                    />
                  )}
                  {activeTab === 'tasks' && <TaskManagerView />}
                  {activeTab === 'backend_studio' && <BackendStudioView />}
                  {activeTab === 'quality' && <QualityStudioView />}
                  {activeTab === 'design' && <DesignStudioView />}
                  {activeTab === 'executive_report' && <ExecutiveReportView />}
                  {activeTab === 'models' && <ModelManagerView />}
                  {activeTab === 'knowledge' && <KnowledgeVaultView />}
                  {activeTab === 'security' && (
                    <SettingsView
                      initialSubTab="security"
                      onNavigate={navigate}
                      onOpenVoiceHud={() => setShowVoiceHud(true)}
                      onRefreshSecurity={loadData}
                      onAskArchitect={handleStartChatFromOverview}
                      canManagePacks={canManagePacks}
                      canManageNetworkIsolation={authRole === 'admin'}
                    />
                  )}
                  {activeTab === 'advisor' && <HardwareAdvisorView />}
                  {activeTab === 'server_logs' && <ServerLogsView />}
                  {activeTab === 'learning' && (
                    <LearningCenterView
                      activeTab={learningContextTab}
                      onNavigate={navigate}
                      onStartTour={() => setGuidedTourOpen(true)}
                      onOpenProfile={() => setShowProfileModal(true)}
                    />
                  )}
                  {activeTab === 'settings' && (
                    <SettingsView
                      onNavigate={navigate}
                      onOpenVoiceHud={() => setShowVoiceHud(true)}
                      onRefreshSecurity={loadData}
                      onAskArchitect={handleStartChatFromOverview}
                      canManagePacks={canManagePacks}
                      canManageNetworkIsolation={authRole === 'admin'}
                    />
                  )}
                  {activeTab === 'companion' && (
                    <CompanionHubView
                      onOpenVoiceHud={() => setShowVoiceHud(true)}
                      onNavigate={navigate}
                    />
                  )}
                  {activeTab === 'remote' && <RemoteControlView />}
                  {activeTab === 'creative_studio' && <CreativeMediaStudioView />}
                  {activeTab === 'app_builder' && <AppBuilderView />}
                  {activeTab === 'github_import' && <GitHubImporterView onNavigate={navigate} />}
                  {activeTab === 'android_app' && <AndroidMobileHubView />}
                  {activeTab === 'brain_server' && (
                    <BrainServerHubView onNavigate={navigate} canManagePacks={canManagePacks} />
                  )}
                  {activeTab === 'studios_hub' && (
                    <StudiosHubView onNavigate={navigate} canAccessTab={canAccessTab} />
                  )}
                  {activeTab === 'ops' && <OpsCenterView />}
                  {activeTab === 'monitoring' && (
                    <MonitoringView
                      health={health}
                      healthLoading={healthLoading}
                      healthError={healthError}
                      systemResources={systemResources}
                      onNavigate={navigate}
                    />
                  )}
                  {activeTab === 'services' && (
                    <ServicesView
                      health={health}
                      healthLoading={healthLoading}
                      healthError={healthError}
                      onNavigate={navigate}
                    />
                  )}
                  {activeTab === 'storage' && (
                    <StorageView systemResources={systemResources} onNavigate={navigate} />
                  )}
                  {activeTab === 'about' && <AboutView onNavigate={navigate} />}
                  {activeTab === 'files' && <FilesView onNavigate={navigate} />}
                  {activeTab === 'git' && <GitRepositoriesView onNavigate={navigate} />}
                  {activeTab === 'executions' && <ExecutionsView onNavigate={navigate} />}
                </Suspense>
              </ModuleErrorBoundary>
            </div>
            )
          )}
          {/* ChatMaster persistente fora do container key={activeTab} para não desmontar nem abortar streaming ao trocar de aba */}
          {chatLoaded && (
            <div
              style={{
                display: activeTab === 'chat' && authLoaded && canAccessTab(activeTab) ? 'block' : 'none',
                width: '100%',
                height: '100%',
                minHeight: 0,
              }}
            >
              <ModuleErrorBoundary key="chat-persistent-boundary">
                <Suspense fallback={<ViewFallback />}>
                  <ChatMaster
                    attachedProjectId={attachedProjectId}
                    onDetachProject={() => setAttachedProjectId(null)}
                    targetSessionId={targetChatSessionId}
                    initialPrompt={pendingChatPrompt}
                    onInitialPromptConsumed={() => setPendingChatPrompt(null)}
                    onNavigateTab={navigate}
                  />
                </Suspense>
              </ModuleErrorBoundary>
            </div>
          )}
      dock={
        <>
        {/* Dock Flutuante Inferior Estilo macOS (Favoritos | Agentes Instalados | Controles) */}
        {showAgentDock && (
          <Suspense fallback={null}>
            <AgentDock
              activeAgentId={
                activeTab === 'chat' && targetChatSessionId?.startsWith('agent_')
                  ? targetChatSessionId.slice(6)
                  : undefined
              }
              onSelectAgent={(agentId) => {
                setTargetChatSessionId('agent_' + agentId);
                navigate('chat');
              }}
              onAddAgent={() => navigate('agents')}
              onHideDock={handleToggleAgentDock}
              activeTab={activeTab}
              onNavigate={navigate}
              favoriteItems={dockFavoriteItems}
              pendingApprovalsCount={pendingApprovalsCount}
              isLaunchpadOpen={launchpadOpen}
              onToggleLaunchpad={() => setLaunchpadOpen((prev) => !prev)}
              isSidebarHidden={isSidebarHidden}
              onToggleSidebarHidden={handleToggleSidebarHidden}
              isMinimized={effectiveDockMinimized}
              onToggleMinimized={handleToggleDockMinimized}
            />
          </Suspense>
        )}

        {/* Válvula de escape centralizada caso barra lateral e Dock estejam ocultos em tela sem cabeçalho */}
        {showEscapePill && (
          <div className="calmon-macos-dock-layer hide-mobile" aria-label="Restaurar navegação">
            <div className="calmon-macos-dock-mini">
              <button
                type="button"
                onClick={handleToggleSidebarHidden}
                className="calmon-macos-dock-mini__btn"
                title="Mostrar barra lateral (Ctrl+B)"
                aria-label="Mostrar barra lateral"
              >
                <PanelLeft size={13} />
                <span>Barra</span>
              </button>
              <button
                type="button"
                onClick={handleToggleAgentDock}
                className="calmon-macos-dock-mini__btn"
                title="Mostrar Dock macOS"
                aria-label="Mostrar Dock macOS"
              >
                <PanelBottom size={13} />
                <span>Dock</span>
              </button>
              <button
                type="button"
                onClick={() => setLaunchpadOpen(true)}
                className="calmon-macos-dock-mini__btn"
                title="Abrir Launchpad (Ctrl+Shift+L)"
                aria-label="Abrir Launchpad"
              >
                <LaunchpadGlyph size={13} />
                <span>Launchpad</span>
              </button>
            </div>
          </div>
        )}
        </>
      }
      overlays={
        <>
      {/* Launchpad macOS (Grade de Módulos) */}
      {launchpadOpen && (
        <Suspense fallback={null}>
          <LaunchpadOverlay
            isOpen={launchpadOpen}
            onClose={() => setLaunchpadOpen(false)}
            activeTab={activeTab}
            onNavigate={navigate}
            modules={launchpadModules}
            favoriteIds={dockFavorites}
            onToggleFavorite={handleToggleDockFavorite}
            pendingApprovalsCount={pendingApprovalsCount}
            isSidebarHidden={isSidebarHidden}
            onToggleSidebarHidden={handleToggleSidebarHidden}
            isSimpleMode={isSimpleMode}
            onToggleSimpleMode={() => void setExperienceMode(isSimpleMode ? 'engineering' : 'simple')}
            assistantName={assistantName}
            installedAgents={installedAgents}
            onSelectAgent={(agentId) => {
              setTargetChatSessionId('agent_' + agentId);
              navigate('chat');
            }}
          />
        </Suspense>
      )}

      {/* Modais e Overlays Globais */}
      {authLoaded && authMustChangePassword && (
        <Suspense fallback={null}>
          <InitialPasswordChangeModal
            isOpen
            onCompleted={() => {
              setAuthMustChangePassword(false);
              setShowSetupWizard(true);
            }}
          />
        </Suspense>
      )}

      {guidedTourOpen && (
        <Suspense fallback={null}>
          <GuidedTour
            isOpen={guidedTourOpen}
            permissions={authPermissions}
            onNavigate={navigate}
            onClose={() => setGuidedTourOpen(false)}
          />
        </Suspense>
      )}

      {showSetupWizard &&
        authLoaded &&
        !authMustChangePassword &&
        authKind === 'human' &&
        authRole === 'admin' && (
          <Suspense fallback={null}>
            <SetupWizardModal
              isOpen
              onClose={() => setShowSetupWizard(false)}
              onCompleted={loadData}
            />
          </Suspense>
        )}

      {showProfileModal && (
        <Suspense fallback={null}>
          <UserProfileModal
            isOpen={showProfileModal}
            onClose={() => setShowProfileModal(false)}
            onNavigate={navigate}
            onOpenSetupWizard={
              authKind === 'human' && authRole === 'admin'
                ? () => {
                    setShowProfileModal(false);
                    setShowSetupWizard(true);
                  }
                : undefined
            }
            onProfileUpdated={(updated) => {
              setUserProfile(updated);
              void updateIdentityProfile(updated);
            }}
          />
        </Suspense>
      )}

      {showCommandPalette && (
        <Suspense fallback={null}>
          <CommandPalette
            isOpen={showCommandPalette}
            permissions={authPermissions}
            role={authRole || undefined}
            principalKind={authKind || undefined}
            permissionsLoaded={authLoaded}
            onClose={() => setShowCommandPalette(false)}
            onNavigate={(tab) => {
              navigate(tab);
              setShowCommandPalette(false);
            }}
            onOpenProfile={() => setShowProfileModal(true)}
          />
        </Suspense>
      )}

      {showVoiceHud && (
        <Suspense fallback={null}>
          <VoiceLiveHudModal
            isOpen={showVoiceHud}
            onClose={() => {
              setShowVoiceHud(false);
              setPendingVoiceCommand(null);
            }}
            autoListenOnOpen
            initialCommand={pendingVoiceCommand}
            onInitialCommandConsumed={() => setPendingVoiceCommand(null)}
            wakeWordEnabled={wakeWord.enabled}
            onToggleWakeWord={wakeWord.toggle}
            onOpenChat={(prompt) => {
              setShowVoiceHud(false);
              setPendingVoiceCommand(null);
              if (prompt) setPendingChatPrompt(prompt);
              navigate('chat');
            }}
            onNavigate={(tab) => navigate(tab)}
          />
        </Suspense>
      )}

      {showVoiceCalibration && (
        <Suspense fallback={null}>
          <VoiceCalibrationModal
            isOpen={showVoiceCalibration}
            onClose={() => setShowVoiceCalibration(false)}
            assistantName={assistantName}
            onCalibrationComplete={() => {
              setShowVoiceCalibration(false);
              wakeWord.setEnabled(true);
            }}
          />
        </Suspense>
      )}

      <Suspense fallback={null}>
        <OfflineIndicator />
      </Suspense>
      <Suspense fallback={null}>
        <ApprovalPromptHost />
      </Suspense>
      <ToastContainer />
        </>
      }
    </AppShell>
  );
};

const App: React.FC = () => {
  // Mantém a classe global de visibilidade em <html> (pausa animações CSS quando oculto).
  usePageVisibility();
  const [isMobileCompanionRoute, setIsMobileCompanionRoute] = useState(
    () => typeof window !== 'undefined' && tabFromLocation(window.location.pathname) === 'mobile_companion'
  );

  if (isMobileCompanionRoute) {
    return (
      <AssistantIdentityProvider>
        <Suspense fallback={<ViewFallback />}>
          <MobileCompanionShell
            onOpenStudio={(tab) => {
              if (typeof window !== 'undefined') {
                window.history.pushState({}, '', pathForTab(tab || 'overview'));
                setIsMobileCompanionRoute(false);
              }
            }}
          />
        </Suspense>
      </AssistantIdentityProvider>
    );
  }

  return (
    <AuthGate>
      <AssistantIdentityProvider>
        <DashboardApp />
      </AssistantIdentityProvider>
    </AuthGate>
  );
};

export default App;
