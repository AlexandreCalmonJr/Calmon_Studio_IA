import { useEffect, useRef, useState } from 'react';
import { AgentItem } from './data/agents';
import { fetchChatPreflight, streamChat, type ChatSendOptions } from './lib/chat';
import { fetchChatSessionDetails, forkChatSession } from './lib/conversations';
import { dispatchAssistantTimerPrompt } from './lib/timers';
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
import { StoreIntegrationsPage } from './components/StoreIntegrationsPage';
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
import { useWakeWordListener } from './hooks/useWakeWordListener';
import { resolveAssistantTab } from './lib/assistantTabs';
import { executeDesktopAction, type DesktopAction } from './lib/desktopActions';
import { subscribeRealtime } from './lib/realtime';

function createTab(index: number): ChatTab {
  return {
    id: `tab-${Date.now()}-${index}`,
    title: index === 1 ? 'Novo Chat' : `Novo Chat ${index}`,
    messages: [],
  };
}

const CHAT_WORKSPACE_STORAGE_KEY = 'calmon_new_ui_chat_workspace_v1';

interface PersistedChatWorkspace {
  tabs: ChatTab[];
  activeTabId: string;
  sessions: Record<string, string>;
}

/** Restaura abas e sessões do AI Studio; null quando não há nada válido. */
function loadChatWorkspace(): PersistedChatWorkspace | null {
  try {
    const raw = localStorage.getItem(CHAT_WORKSPACE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedChatWorkspace>;
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    const tabs = parsed.tabs.filter(
      (tab): tab is ChatTab =>
        Boolean(tab) &&
        typeof tab.id === 'string' &&
        typeof tab.title === 'string' &&
        Array.isArray(tab.messages)
    );
    if (tabs.length === 0) return null;
    const activeTabId =
      typeof parsed.activeTabId === 'string' && tabs.some((tab) => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs[0].id;
    const sessions =
      parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
    return { tabs, activeTabId, sessions };
  } catch {
    return null;
  }
}

export function App() {
  const [activeNav, setActiveNav] = useState<NavSectionId>('ai-studio');
  const [showSetup, setShowSetup] = useState(false);
  /** Agente aberto pelo card do diretório (null = editor no padrão). */
  const [editingAgentRole, setEditingAgentRole] = useState<string | null>(null);
  /** Comando capturado pelo wake word, entregue ao Modo Live ao abrir. */
  const [pendingWakeCommand, setPendingWakeCommand] = useState<string | null>(null);
  /** “Novo projeto” da Visão Geral abre o diálogo de importação em Projetos. */
  const [pendingProjectsCreate, setPendingProjectsCreate] = useState(false);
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

  // Recebe apenas ações estruturadas e já autorizadas pelo Dispatcher Rust.
  // O comando nativo continua restrito à allowlist dos handlers Tauri.
  useEffect(() => subscribeRealtime((event) => {
    if (event.type !== 'assistant_desktop_action') return;
    if (!event.payload || typeof event.payload !== 'object') return;
    const candidate = (event.payload as { action?: unknown }).action;
    if (!candidate || typeof candidate !== 'object') return;
    const action = candidate as DesktopAction;
    const valid =
      (action.type === 'volume' && ['up', 'down', 'mute'].includes(action.direction ?? '')) ||
      (action.type === 'mediaKey' && ['next', 'prev', 'play_pause'].includes(action.key ?? '')) ||
      (action.type === 'openApp' &&
        ['calc.exe', 'notepad.exe', 'explorer.exe', 'code', 'spotify:', 'https://www.google.com']
          .includes(action.target ?? ''));
    if (!valid) return;
    void executeDesktopAction(action).then((ok) => {
      if (!ok) console.warn('O comando desktop não foi executado pelo Tauri.');
    }).catch((error: unknown) => {
      console.warn('Falha ao executar comando desktop:', error);
    });
  }), []);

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

  // Wake word "Ei Calmon": abre o Modo Live. Pausa enquanto ele está aberto
  // para os dois consumidores não brigarem pelo microfone.
  useWakeWordListener({
    assistantName: 'Calmon',
    paused: activeNav === 'modo-live',
    onWakeDetected: ({ command }) => {
      setPendingWakeCommand(command.trim() || null);
      setActiveNav('modo-live');
    },
  });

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
  const [initialWorkspace] = useState(loadChatWorkspace);
  const [tabs, setTabs] = useState<ChatTab[]>(() => initialWorkspace?.tabs ?? [createTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(
    () => initialWorkspace?.activeTabId ?? tabs[0].id
  );
  /** Abas com stream em andamento (controla parar/gerar de novo na UI). */
  const [streamingTabs, setStreamingTabs] = useState<string[]>([]);
  const [selectedAgentPrompt, setSelectedAgentPrompt] = useState<string | null>(null);
  // Sessão do backend por aba (histórico fica no servidor) e cancelamento do stream.
  const sessionsRef = useRef(new Map<string, string>());
  const controllersRef = useRef(new Map<string, AbortController>());

  // Retoma as abas/sessões salvas: o histórico em si continua no servidor.
  useEffect(() => {
    if (!initialWorkspace) return;
    for (const [tabId, sessionId] of Object.entries(initialWorkspace.sessions)) {
      sessionsRef.current.set(tabId, sessionId);
    }
  }, [initialWorkspace]);

  // Persiste abas, aba ativa e vínculo aba → sessão do backend.
  useEffect(() => {
    const sessions: Record<string, string> = {};
    sessionsRef.current.forEach((value, key) => {
      sessions[key] = value;
    });
    try {
      localStorage.setItem(
        CHAT_WORKSPACE_STORAGE_KEY,
        JSON.stringify({ tabs, activeTabId, sessions } satisfies PersistedChatWorkspace)
      );
    } catch {
      // storage cheio/indisponível: segue só em memória
    }
  }, [tabs, activeTabId]);

  /** Atualiza campos de uma mensagem (conteúdo, agente, artefatos) sem tocar no resto. */
  const patchMessage = (
    tabId: string,
    messageId: string,
    patch: (message: ChatTab['messages'][number]) => Partial<ChatTab['messages'][number]>
  ) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id !== tabId
          ? tab
          : {
              ...tab,
              messages: tab.messages.map((message) =>
                message.id === messageId ? { ...message, ...patch(message) } : message
              ),
            }
      )
    );
  };

  const updateMessage = (tabId: string, messageId: string, content: string) =>
    patchMessage(tabId, messageId, () => ({ content }));

  const markStreamFinished = (tabId: string) =>
    setStreamingTabs((prev) => prev.filter((id) => id !== tabId));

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
  const openConversation = async (sessionId: string, title: string, agentRole?: string) => {
    const tabId = `tab-${Date.now()}`;
    const dedicatedRole =
      agentRole || (sessionId.startsWith('agent_') ? sessionId.slice('agent_'.length) : undefined);
    setTabs((prev) => [
      ...prev,
      { id: tabId, title, messages: [], ...(dedicatedRole ? { agentRole: dedicatedRole } : {}) },
    ]);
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

  /** Abre (ou reativa) uma sessão dedicada `agent_<role>` com um especialista. */
  const handleOpenAgentChat = (agent: AgentItem) => {
    setSelectedAgentPrompt(null);
    const sessionId = `agent_${agent.id}`;
    for (const [tabId, sid] of sessionsRef.current.entries()) {
      if (sid === sessionId) {
        setActiveTabId(tabId);
        return;
      }
    }
    void openConversation(sessionId, agent.name, agent.id);
  };

  const handleSendMessage = (tabId: string, content: string, options: ChatSendOptions = {}) => {
    const prompt = content.trim();
    if (!prompt) return;
    const { attachments = [] } = options;

    let sessionId = sessionsRef.current.get(tabId);
    if (!sessionId) {
      sessionId = `sess_ui_${crypto.randomUUID()}`;
      sessionsRef.current.set(tabId, sessionId);
    }
    controllersRef.current.get(tabId)?.abort();
    const controller = new AbortController();
    controllersRef.current.set(tabId, controller);
    setStreamingTabs((prev) => (prev.includes(tabId) ? prev : [...prev, tabId]));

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
                {
                  id: userId,
                  role: 'user',
                  content: prompt,
                  attachments: attachments.map((attachment) => attachment.name),
                  attachmentPreviews: attachments
                    .filter(
                      (attachment) =>
                        attachment.dataBase64 &&
                        String(attachment.mimeType || '').startsWith('image/')
                    )
                    .map((attachment) => ({
                      name: attachment.name,
                      dataUrl: `data:${attachment.mimeType};base64,${attachment.dataBase64}`,
                    })),
                },
                { id: assistantId, role: 'assistant', content: '' },
              ],
            }
      )
    );

    const runStream = () =>
      streamChat({
        prompt,
        sessionId,
        ...options,
        signal: controller.signal,
        onDelta: (text) => updateMessage(tabId, assistantId, text),
        onAgent: (agentName) => patchMessage(tabId, assistantId, () => ({ agent: agentName })),
        onArtifact: (artifact) =>
          patchMessage(tabId, assistantId, (message) => ({
            artifacts: [...(message.artifacts ?? []), artifact],
          })),
        onArtifactPayload: (payload) =>
          patchMessage(tabId, assistantId, () => ({ artifactPayload: payload })),
        onCitations: (citations) => patchMessage(tabId, assistantId, () => ({ citations })),
        onOrchestration: (info) =>
          patchMessage(tabId, assistantId, () => ({
            agentOutputs: info.agentOutputs,
            selectedAgents: info.selectedAgents,
            orchestrationMode: info.mode,
          })),
        onDone: (text) => {
          controllersRef.current.delete(tabId);
          markStreamFinished(tabId);
          updateMessage(tabId, assistantId, text || 'Sem resposta do assistente.');
        },
        onError: (message) => {
          controllersRef.current.delete(tabId);
          markStreamFinished(tabId);
          updateMessage(tabId, assistantId, `⚠️ ${message}`);
        },
      }).catch((error: unknown) => {
        markStreamFinished(tabId);
        if (error instanceof DOMException && error.name === 'AbortError') return;
        controllersRef.current.delete(tabId);
        updateMessage(
          tabId,
          assistantId,
          `⚠️ ${error instanceof Error ? error.message : 'Falha de rede ao falar com o backend.'}`
        );
      });

    // Intenções de timer são resolvidas pelo Maestro/Rust antes do preflight
    // de IA; assim funcionam sem provedor de modelo configurado.
    void (async () => {
      if (/\b(timers?|temporizadores?|alarmes?|pomodoros?|cron[oô]metros?)\b/i.test(prompt)) {
        try {
          const dispatch = await dispatchAssistantTimerPrompt(prompt);
          if (controller.signal.aborted) return;
          if (dispatch.handled) {
            controllersRef.current.delete(tabId);
            markStreamFinished(tabId);
            updateMessage(tabId, assistantId, dispatch.reply || 'Timer iniciado.');
            return;
          }
        } catch (reason) {
          if (controller.signal.aborted) return;
          controllersRef.current.delete(tabId);
          markStreamFinished(tabId);
          updateMessage(
            tabId,
            assistantId,
            `⚠️ ${reason instanceof Error ? reason.message : 'Não foi possível iniciar o timer.'}`
          );
          return;
        }
      }

      // Preflight barato para os turnos que realmente precisam de inferência.
      const preflight = await fetchChatPreflight().catch(() => null);
      if (controller.signal.aborted) return;
      if (preflight && !preflight.ready) {
        controllersRef.current.delete(tabId);
        markStreamFinished(tabId);
        updateMessage(
          tabId,
          assistantId,
          `⚠️ ${preflight.guidance || 'Nenhum provedor de IA ativo agora.'}`
        );
        return;
      }
      await runStream();
    })();
  };

  /** Aborta o stream da aba mantendo o texto já recebido. */
  const handleStopStreaming = (tabId: string) => {
    controllersRef.current.get(tabId)?.abort();
    controllersRef.current.delete(tabId);
    markStreamFinished(tabId);
  };

  /**
   * Remove o último turno do assistente e reenvia o último comando.
   *
   * Quando a sessão já existe no backend, ramifica (fork) até a mensagem
   * anterior ao comando: o novo turno parte de uma sessão sem o prompt
   * duplicado. Sem histórico no servidor, começa uma sessão nova.
   */
  const handleRegenerate = async (tabId: string) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab || streamingTabs.includes(tabId)) return;
    const lastUserIndex = tab.messages.map((message) => message.role).lastIndexOf('user');
    if (lastUserIndex < 0) return;
    const prompt = tab.messages[lastUserIndex].content;

    let nextSessionId: string | null = null;
    const currentSessionId = sessionsRef.current.get(tabId);
    if (currentSessionId) {
      try {
        const detail = await fetchChatSessionDetails(currentSessionId);
        const serverMessages = detail.messages ?? [];
        let serverUserIndex = -1;
        for (let index = serverMessages.length - 1; index >= 0; index -= 1) {
          if (serverMessages[index].role === 'user') {
            serverUserIndex = index;
            break;
          }
        }
        const upTo = serverUserIndex > 0 ? serverMessages[serverUserIndex - 1].id : null;
        if (upTo) {
          const forked = await forkChatSession(currentSessionId, upTo, tab.title);
          nextSessionId = forked.session.session_id;
        }
      } catch {
        // sem fork: mantém a sessão atual e repete como antes
      }
    }
    if (!nextSessionId) nextSessionId = `sess_ui_${crypto.randomUUID()}`;
    sessionsRef.current.set(tabId, nextSessionId);

    setTabs((prev) =>
      prev.map((item) =>
        item.id !== tabId ? item : { ...item, messages: item.messages.slice(0, lastUserIndex) }
      )
    );
    handleSendMessage(tabId, prompt);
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
    return (
      <LiveModePage
        onExit={() => setActiveNav('ai-studio')}
        onOpenSettings={() => setActiveNav('configuracoes')}
        onNavigate={(tab) => {
          const target = resolveAssistantTab(tab);
          if (target) setActiveNav(target);
        }}
        initialCommand={pendingWakeCommand}
        onInitialCommandConsumed={() => setPendingWakeCommand(null)}
      />
    );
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
            streamingTabIds={streamingTabs}
            onStopStreaming={handleStopStreaming}
            onRegenerate={handleRegenerate}
            selectedAgentPrompt={selectedAgentPrompt}
            onClearSelectedAgentPrompt={() => setSelectedAgentPrompt(null)}
            onNavigate={setActiveNav}
          />

          {/* Coluna de contexto do chat: à direita do conteúdo principal. */}
          <StudioDrawer
            visible={drawerVisible}
            onNewChat={handleNewTab}
            onSelectAgent={handleSelectAgent}
            onOpenAgentChat={handleOpenAgentChat}
            onOpenConversation={(sessionId, title) => void openConversation(sessionId, title)}
            onCollapse={() => toggleDrawer(false)}
          />
        </>
      ) : activeNav === 'visao-geral' ? (
        <OverviewPage
          onCreateProject={() => {
            setPendingProjectsCreate(true);
            setActiveNav('projetos');
          }}
        />
      ) : activeNav === 'projetos' ? (
        <ProjectsPage
          autoCreateOpen={pendingProjectsCreate}
          onAutoCreateConsumed={() => setPendingProjectsCreate(false)}
        />
      ) : activeNav === 'estudio-video' ? (
        <VideoStudioPage />
      ) : activeNav === 'estudio-apresentacoes' ? (
        <PresentationStudioPage />
      ) : activeNav === 'estudio-midias' ? (
        <MediaStudioPage />
      ) : activeNav === 'estudio-pacotes' ? (
        <PackagesStudioPage />
      ) : activeNav === 'loja-unificada' ? (
        <StoreIntegrationsPage />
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
        <EditAgentPage initialRole={editingAgentRole} />
      ) : activeNav === 'estudio-voz-audio' ? (
        <VoiceAudioStudioPage />
      ) : activeNav === 'git-repositorios' ? (
        <GitRepositoriesPage />
      ) : activeNav === 'backend-studio' ? (
        <BackendStudioPage />
      ) : activeNav === 'app-builder' ? (
        <AppBuilderPage />
      ) : activeNav === 'agentes' ? (
        <AgentsPage
          onCreateAgent={() => {
            setEditingAgentRole(null);
            setActiveNav('editar-agente');
          }}
          onEditAgent={(role) => {
            setEditingAgentRole(role);
            setActiveNav('editar-agente');
          }}
        />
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
