import { useState } from 'react';
import { AgentItem } from './data/agents';
import { ChatTab, ChatWorkspace } from './components/ChatWorkspace';
import { OverviewPage } from './components/OverviewPage';
import { ProjectsPage } from './components/ProjectsPage';
import { MediaStudioPage } from './components/MediaStudioPage';
import { PackagesStudioPage } from './components/PackagesStudioPage';
import { UnifiedStorePage } from './components/UnifiedStorePage';
import { PromptsLibraryPage } from './components/PromptsLibraryPage';
import { CompareModelsPage } from './components/CompareModelsPage';
import { ArtifactsWorkspacePage } from './components/ArtifactsWorkspacePage';
import { BackupsPage } from './components/BackupsPage';
import { AuditLogsPage } from './components/AuditLogsPage';
import { HardwareMonitorPage } from './components/HardwareMonitorPage';
import { TasksPage } from './components/TasksPage';
import { FlowsPage } from './components/FlowsPage';
import { AgentsPage } from './components/AgentsPage';
import { KnowledgePage } from './components/KnowledgePage';
import { SettingsPage } from './components/SettingsPage';
import { HelpPage } from './components/HelpPage';
import { LiveModePage } from './components/LiveModePage';
import { SetupWizardPage } from './components/SetupWizardPage';
import { NavSectionId, SidebarNav } from './components/SidebarNav';
import { StudioDrawer } from './components/StudioDrawer';

function createTab(index: number): ChatTab {
  return {
    id: `tab-${Date.now()}-${index}`,
    title: index === 1 ? 'Novo Chat' : `Novo Chat ${index}`,
    messages: [],
  };
}

export function App() {
  const [activeNav, setActiveNav] = useState<NavSectionId>('ai-studio');
  const [showSetup, setShowSetup] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(true);
  const [tabs, setTabs] = useState<ChatTab[]>(() => [createTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [selectedAgentPrompt, setSelectedAgentPrompt] = useState<string | null>(null);

  const handleNewTab = () => {
    const next = createTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
  };

  const handleCloseTab = (id: string) => {
    setTabs((prev) => {
      if (prev.length <= 1) return prev;
      const filtered = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        setActiveTabId(filtered[filtered.length - 1].id);
      }
      return filtered;
    });
  };

  const handleSelectAgent = (agent: AgentItem) => {
    const mention = agent.badge.startsWith('@')
      ? agent.badge
      : `@${agent.name.toLowerCase()}`;
    setSelectedAgentPrompt(`${mention} `);
  };

  const handleSendMessage = (tabId: string, content: string) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.id !== tabId) return tab;
        const nextTitle =
          tab.messages.length === 0 ? content.slice(0, 28) : tab.title;
        return {
          ...tab,
          title: nextTitle,
          messages: [
            ...tab.messages,
            { id: `u-${Date.now()}`, role: 'user', content },
            {
              id: `a-${Date.now() + 1}`,
              role: 'assistant',
              content: `Entendido. Processando sua solicitação no Calmon Studio: "${content}"`,
            },
          ],
        };
      })
    );
  };

  if (showSetup) {
    return (
      <SetupWizardPage
        onFinishToStudio={() => {
          setShowSetup(false);
          setActiveNav('ai-studio');
        }}
        onGoToSettings={() => {
          setShowSetup(false);
          setActiveNav('configuracoes');
        }}
      />
    );
  }

  if (activeNav === 'modo-live') {
    return <LiveModePage onExit={() => setActiveNav('ai-studio')} />;
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[#F7F5F0] text-[#1E1D1B]">
      <SidebarNav
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />

      {activeNav === 'ai-studio' ? (
        <>
          <StudioDrawer
            visible={drawerVisible}
            onNewChat={handleNewTab}
            onSelectAgent={handleSelectAgent}
          />

          <ChatWorkspace
            drawerVisible={drawerVisible}
            onToggleDrawer={() => setDrawerVisible((v) => !v)}
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={setActiveTabId}
            onNewTab={handleNewTab}
            onCloseTab={handleCloseTab}
            onSendMessage={handleSendMessage}
            selectedAgentPrompt={selectedAgentPrompt}
            onClearSelectedAgentPrompt={() => setSelectedAgentPrompt(null)}
            onNavigate={setActiveNav}
          />
        </>
      ) : activeNav === 'visao-geral' ? (
        <OverviewPage />
      ) : activeNav === 'projetos' ? (
        <ProjectsPage />
      ) : activeNav === 'estudio-midias' ? (
        <MediaStudioPage />
      ) : activeNav === 'estudio-pacotes' ? (
        <PackagesStudioPage />
      ) : activeNav === 'loja-unificada' ? (
        <UnifiedStorePage />
      ) : activeNav === 'biblioteca-prompts' ? (
        <PromptsLibraryPage />
      ) : activeNav === 'modo-comparar' ? (
        <CompareModelsPage />
      ) : activeNav === 'workspace-artefatos' ? (
        <ArtifactsWorkspacePage />
      ) : activeNav === 'backups-sincronizacao' ? (
        <BackupsPage />
      ) : activeNav === 'auditoria-logs' ? (
        <AuditLogsPage />
      ) : activeNav === 'monitor-hardware' ? (
        <HardwareMonitorPage />
      ) : activeNav === 'tarefas' ? (
        <TasksPage />
      ) : activeNav === 'fluxos' ? (
        <FlowsPage />
      ) : activeNav === 'agentes' ? (
        <AgentsPage />
      ) : activeNav === 'conhecimento' ? (
        <KnowledgePage />
      ) : activeNav === 'ajuda-guias' ? (
        <HelpPage />
      ) : (
        <SettingsPage onOpenSetup={() => setShowSetup(true)} />
      )}
    </div>
  );
}

export default App;
