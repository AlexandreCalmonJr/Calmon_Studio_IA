import { useEffect, useRef, useState } from 'react';
import { AgentItem } from './data/agents';
import { streamChat } from './lib/chat';
import { fetchChatSessionDetails } from './lib/conversations';
import { ChatTab, ChatWorkspace } from './components/ChatWorkspace';
import { OverviewPage } from './components/OverviewPage';
import { ProjectsPage } from './components/ProjectsPage';
import { MediaStudioPage } from './components/MediaStudioPage';
import { VideoStudioPage } from './components/VideoStudioPage';
import { PresentationStudioPage } from './components/PresentationStudioPage';
import { EditAgentPage } from './components/EditAgentPage';
import { VoiceAudioStudioPage } from './components/VoiceAudioStudioPage';
import { GitRepositoriesPage } from './components/GitRepositoriesPage';
import { BackendStudioPage } from './components/BackendStudioPage';
import { AppBuilderPage } from './components/AppBuilderPage';
import { PackagesStudioPage } from './components/PackagesStudioPage';
import { UnifiedStorePage } from './components/UnifiedStorePage';
import { PromptsLibraryPage } from './components/PromptsLibraryPage';
import { CompareModelsPage } from './components/CompareModelsPage';
import { ArtifactsWorkspacePage } from './components/ArtifactsWorkspacePage';
import { FlowsPage } from './components/FlowsPage';
import { AgentsPage } from './components/AgentsPage';
import { ApprovalsPage } from './components/ApprovalsPage';
import { SkillsPage } from './components/SkillsPage';
import { OfficePage } from './components/OfficePage';
import { FilesStudioPage } from './components/FilesStudioPage';
import { SettingsPage } from './components/SettingsPage';
import { HelpPage } from './components/HelpPage';
import { LiveModePage } from './components/LiveModePage';
import { SetupWizardPage } from './components/SetupWizardPage';
import { TasksStudioPage } from './components/TasksStudioPage';
import { KnowledgeStudioPage } from './components/KnowledgeStudioPage';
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  );
  const [drawerVisible, setDrawerVisible] = useState(() => {
    try {
      return localStorage.getItem('calmon_new_ui_studio_drawer') !== 'hidden';
    } catch {
      return true;
    }
  });

  // Atalho global do HUD: Ctrl+Shift+L abre o Modo Live (listado em Atalhos).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && (event.key === 'L' || event.key === 'l')) {
        event.preventDefault();
        setActiveNav('modo-live');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /** Alterna a coluna de contexto e guarda a escolha no navegador. */
  const toggleDrawer = (next?: boolean) => {
    setDrawerVisible((prev) => {
      const value = next ?? !prev;
      try {
        localStorage.setItem('calmon_new_ui_studio_drawer', value ? 'visible' : 'hidden');
      } catch {
        // storage indisponível
      }
      return value;
    });
  };
  const [tabs, setTabs] = useState<ChatTab[]>(() => [createTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [selectedAgentPrompt, setSelectedAgentPrompt] = useState<string | null>(null);
  // Sessão do backend por aba (histórico fica no servidor) e cancelamento do stream.
  const sessionsRef = useRef(new Map<string, string>());
  const controllersRef = useRef(new Map<string, AbortController>());

  const updateMessage = (tabId: string, messageId: string, content: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id !== tabId
          ? tab
          : {
              ...tab,
              messages: tab.messages.map((message) =>
                message.id === messageId ? { ...message, content } : message
              ),
            }
      )
    );
  };

  const handleNewTab = () => {
    const next = createTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
  };

  const handleCloseTab = (id: string) => {
    controllersRef.current.get(id)?.abort();
    controllersRef.current.delete(id);
    sessionsRef.current.delete(id);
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

  /** Abre uma conversa existente do backend em uma nova aba do chat. */
  const openConversation = async (sessionId: string, title: string) => {
    const tabId = `tab-${Date.now()}`;
    setTabs((prev) => [...prev, { id: tabId, title, messages: [] }]);
    setActiveTabId(tabId);
    sessionsRef.current.set(tabId, sessionId);
    try {
      const detail = await fetchChatSessionDetails(sessionId);
      const messages = (detail.messages ?? [])
        .filter(
          (message) =>
            (message.role === 'user' || message.role === 'assistant') &&
            (message.content ?? '').trim()
        )
        .map((message, index) => ({
          id: message.id || `${tabId}-m${index}`,
          role: message.role as 'user' | 'assistant',
          content: message.content ?? '',
        }));
      setTabs((prev) => prev.map((tab) => (tab.id === tabId ? { ...tab, messages } : tab)));
    } catch {
      // Histórico indisponível: a aba segue vinculada à sessão, só sem mensagens.
    }
  };

  const handleSendMessage = (tabId: string, content: string) => {
    const prompt = content.trim();
    if (!prompt) return;

    let sessionId = sessionsRef.current.get(tabId);
    if (!sessionId) {
      sessionId = `sess_ui_${crypto.randomUUID()}`;
      sessionsRef.current.set(tabId, sessionId);
    }
    controllersRef.current.get(tabId)?.abort();
    const controller = new AbortController();
    controllersRef.current.set(tabId, controller);

    const userId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id !== tabId
          ? tab
          : {
              ...tab,
              title: tab.messages.length === 0 ? prompt.slice(0, 28) : tab.title,
              messages: [
                ...tab.messages,
                { id: userId, role: 'user', content: prompt },
                { id: assistantId, role: 'assistant', content: '' },
              ],
            }
      )
    );

    void streamChat({
      prompt,
      sessionId,
      signal: controller.signal,
      onDelta: (text) => updateMessage(tabId, assistantId, text),
      onDone: (text) => {
        controllersRef.current.delete(tabId);
        updateMessage(tabId, assistantId, text || 'Sem resposta do assistente.');
      },
      onError: (message) => {
        controllersRef.current.delete(tabId);
        updateMessage(tabId, assistantId, `⚠️ ${message}`);
      },
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      controllersRef.current.delete(tabId);
      updateMessage(
        tabId,
        assistantId,
        `⚠️ ${error instanceof Error ? error.message : 'Falha de rede ao falar com o backend.'}`
      );
    });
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
          <ChatWorkspace
            drawerVisible={drawerVisible}
            onToggleDrawer={() => toggleDrawer()}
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

          {/* Coluna de contexto do chat: à direita do conteúdo principal. */}
          <StudioDrawer
            visible={drawerVisible}
            onNewChat={handleNewTab}
            onSelectAgent={handleSelectAgent}
            onOpenConversation={(sessionId, title) => void openConversation(sessionId, title)}
            onCollapse={() => toggleDrawer(false)}
          />
        </>
      ) : activeNav === 'visao-geral' ? (
        <OverviewPage />
      ) : activeNav === 'projetos' ? (
        <ProjectsPage />
      ) : activeNav === 'estudio-video' ? (
        <VideoStudioPage />
      ) : activeNav === 'estudio-apresentacoes' ? (
        <PresentationStudioPage />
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
      ) : activeNav === 'tarefas' ? (
        <TasksStudioPage />
      ) : activeNav === 'fluxos' ? (
        <FlowsPage />
      ) : activeNav === 'editar-agente' ? (
        <EditAgentPage />
      ) : activeNav === 'estudio-voz-audio' ? (
        <VoiceAudioStudioPage />
      ) : activeNav === 'git-repositorios' ? (
        <GitRepositoriesPage />
      ) : activeNav === 'backend-studio' ? (
        <BackendStudioPage />
      ) : activeNav === 'app-builder' ? (
        <AppBuilderPage />
      ) : activeNav === 'agentes' ? (
        <AgentsPage onCreateAgent={() => setActiveNav('editar-agente')} />
      ) : activeNav === 'approvals' ? (
        <ApprovalsPage />
      ) : activeNav === 'skills' ? (
        <SkillsPage />
      ) : activeNav === 'office' ? (
        <OfficePage />
      ) : activeNav === 'files' ? (
        <FilesStudioPage />
      ) : activeNav === 'conhecimento' ? (
        <KnowledgeStudioPage />
      ) : activeNav === 'ajuda-guias' ? (
        <HelpPage />
      ) : (
        <SettingsPage onOpenSetup={() => setShowSetup(true)} />
      )}
    </div>
  );
}

export default App;
