import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { subscribeAppEvent } from '../../shared/state/appBus';
import { Code2, ShieldCheck, Users, Compass, ArrowUpRight, Sparkles, Globe, Coins, MessagesSquare } from 'lucide-react';
import {
  fetchWorkspaceProjects,
  fetchModels,
  fetchChatSessionDetails,
  fetchAgents,
  fetchChatPreflight,
  forkChatSession,
  switchChatBranch,
  patchChatSession,
} from '../../api';
import { FormattedChatModel, parseChatModelOptions } from '../../services/chat/chatModels';
import { useChatStream } from '../../hooks/useChatStream';
import { ArtifactCanvas, CanvasArtifact } from './ArtifactCanvas';
import { MessageBubble } from './MessageBubble';
import { ChatInput } from './ChatInput';
import { ChatProjectModal } from './ChatProjectModal';
import { StudioProjectModal } from './StudioProjectModal';
import { CitationInspectorDrawer } from './CitationInspectorDrawer';
import { CompareSplitView } from './CompareSplitView';
import { PromptLibraryModal } from './PromptLibraryModal';
import { ChatSessionSettingsDrawer } from './ChatSessionSettingsDrawer';
import { getLocalSessionsCatalog, getSessionMessagesLocally, saveSessionMessagesLocally } from './ChatHistoryDrawer';
import { OpenBotConversationRail } from './OpenBotConversationRail';
import { OpenBotChatHeader, ChatTabItem } from './OpenBotChatHeader';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { getAgentDisplayColor, getAgentProperName } from '../../services/agents/agentSync';
import {
  AgentInfo,
  ChatAttachmentItem,
  ChatMessage,
  ChatPreflightStatus,
  ChatSessionSettings,
  MessageCitation,
  StudioProjectItem,
} from '../../types';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { AgentRunWorkspacePanel } from './AgentRunWorkspacePanel';
import { ExcelGenUiCard, type ExcelGenUiDashboardData } from '../assistant/cards/ExcelGenUiCard';
import { apiFetch } from '../../services/chat/sessionTransport';
import { API_BASE } from '../../services/api/client';
import {
  fetchAgentRunDetail,
  fetchAgentRuns,
  resumeAgentRun,
  type AgentRunDetailResponse,
  type AgentRunRecord,
  type StreamRunEventPayload,
} from '../../services/api/chat';
import { notify } from '../../shared/common/Toast';
import { Page, Toolbar } from '../../components/ui/layout';
import { Chip, Presence } from '../../components/ui/ai';
import assistantUiStyles from './assistantUi/AssistantUiThread.module.css';
import styles from './ChatMaster.module.css';

// POC do assistant-ui carregada sob demanda: o chat clássico não paga o peso
// do runtime novo enquanto a flag estiver desligada.
const AssistantUiThread = React.lazy(() =>
  import('./assistantUi/AssistantUiThread').then((module) => ({
    default: module.AssistantUiThread,
  }))
);

function createPocSessionId(): string {
  return `sess_poc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}
import { Alert, Button } from '../../components/ui';

/**
 * Callback de identidade estável com semântica de "última versão": a função
 * devolvida nunca muda entre renders, mas sempre executa a closure mais recente.
 * Evita re-render de bolhas memoizadas sem congelar estado (closures velhas).
 */
function useStableCallback<T extends (...args: any[]) => any>(callback: T): T {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);
  return useCallback(((...args: any[]) => callbackRef.current(...args)) as T, []);
}

interface ChatMasterProps {
  attachedProjectId?: string | null;
  onDetachProject?: () => void;
  targetSessionId?: string | null;
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
  onNavigateTab?: (tabId: string) => void;
}

const GREETINGS = [
  'Como posso ajudar hoje?',
  'Pronto para construir juntos',
  'O que vamos resolver agora?',
];

const STARTER_CARDS = [
  {
    title: 'Praticar inglês com a Clara',
    desc: 'Chame um especialista pelo nome próprio com foco estrito no idioma.',
    prompt: 'Clara, me dê 3 frases curtas em inglês para usar no dia a dia com tradução e dica de pronúncia.',
    icon: Compass,
  },
  {
    title: 'Multi-agentes: Kira + Dante',
    desc: 'Acione dois especialistas pelo nome para auditar segurança e gerar slides .PPTX.',
    prompt: 'Chama a Kira para checar segurança de dados e o Dante para montar uma apresentação PowerPoint sobre IA segura.',
    icon: ShieldCheck,
  },
  {
    title: 'Deep Research com Atlas',
    desc: 'Pesquisa profunda em múltiplas fontes com relatório técnico pronto para PDF.',
    prompt: 'Atlas, faça uma pesquisa profunda sobre arquitetura de agentes locais e híbridos em 2026 e gere um relatório PDF.',
    icon: Code2,
  },
  {
    title: 'Mesa redonda de agentes',
    desc: 'Compare pontos de vista entre arquitetura, segurança e qualidade.',
    prompt: '/debate Qual a melhor estratégia para combinar IA local e online com segurança e velocidade?',
    icon: Users,
  },
];

export const ChatMaster: React.FC<ChatMasterProps> = ({
  attachedProjectId: propProjectId,
  onDetachProject,
  targetSessionId,
  initialPrompt,
  onInitialPromptConsumed,
  onNavigateTab,
}) => {
  const { assistantName } = useAssistantIdentity();
  const [input, setInput] = useState('');
  const [activeArtifact, setActiveArtifact] = useState<CanvasArtifact | null>(null);
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(propProjectId || null);
  const [availableProjects, setAvailableProjects] = useState<any[]>([]);
  const [greetingIndex, setGreetingIndex] = useState(0);
  const [isRailOpen, setIsRailOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 960 : true
  );
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [assistantUiPocOpen, setAssistantUiPocOpen] = useState(false);
  const [assistantUiPocSessionId, setAssistantUiPocSessionId] = useState(() =>
    createPocSessionId()
  );

  // Studio Productivity & Organization State
  const [preflight, setPreflight] = useState<ChatPreflightStatus | null>(null);
  const [activeStudioProject, setActiveStudioProject] = useState<StudioProjectItem | null>(null);
  const [studioProjectModalOpen, setStudioProjectModalOpen] = useState(false);
  const [editingStudioProject, setEditingStudioProject] = useState<StudioProjectItem | null>(null);
  const [railRefreshTick, setRailRefreshTick] = useState(0);
  const [chatGenUiDashboard, setChatGenUiDashboard] = useState<ExcelGenUiDashboardData | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [sessionSettings, setSessionSettings] = useState<ChatSessionSettings>({});
  const [inspectedCitation, setInspectedCitation] = useState<MessageCitation | null>(null);

  useEffect(() => {
    let active = true;
    fetchChatPreflight()
      .then((status) => {
        if (active) setPreflight(status);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 960) {
        setIsRailOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [sessionRuns, setSessionRuns] = useState<AgentRunRecord[]>([]);
  const [recoverableRunsCount, setRecoverableRunsCount] = useState(0);
  const [activeRunDetail, setActiveRunDetail] = useState<AgentRunDetailResponse | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [resumingRun, setResumingRun] = useState(false);
  const [availableModels, setAvailableModels] = useState<FormattedChatModel[]>([]);
  // Evita recriar o array a cada render (props do MessageBubble memoizado).
  const bubbleModels = useMemo(
    () => availableModels.map((mod) => ({ id: mod.id, label: mod.label })),
    [availableModels]
  );
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_selected_model')) || 'auto';
    } catch {
      return 'auto';
    }
  });

  // Sincroniza modelos disponíveis do backend preservando modo Automático (Agente) ou escolha explícita
  useEffect(() => {
    let isMounted = true;
    fetchModels()
      .then((data) => {
        if (!isMounted || !data) return;
        const list = parseChatModelOptions(data);
        setAvailableModels(list);
        const saved = localStorage.getItem(getAccountStorageKey('calmon_selected_model'));
        if (!saved || saved === 'auto') {
          setSelectedModel('auto');
        } else {
          setSelectedModel(saved);
        }
      })
      .catch((e) => console.warn('Falha ao listar modelos:', e));
    return () => {
      isMounted = false;
    };
  }, []);

  const handleSelectModel = useCallback((modelId: string) => {
    const normalized = (modelId || '').trim() || 'auto';
    setSelectedModel(normalized);
    try {
      if (normalized === 'auto') {
        localStorage.removeItem(getAccountStorageKey('calmon_selected_model'));
      } else {
        localStorage.setItem(getAccountStorageKey('calmon_selected_model'), normalized);
      }
    } catch {}
  }, []);

  // Sincroniza propriedade de projeto externo
  useEffect(() => {
    if (propProjectId !== undefined) {
      setActiveProjectId(propProjectId);
    }
  }, [propProjectId]);

  const loadProjects = async () => {
    try {
      const data = await fetchWorkspaceProjects();
      setAvailableProjects(data);
    } catch (e) {
      console.warn('Falha ao listar projetos no chat:', e);
    }
  };

  useEffect(() => {
    loadProjects();
  }, [showProjectModal]);

  const activeProject = availableProjects.find((p) => p.id === activeProjectId);

  // Hook desacoplado de streaming e estado da conversa
  const {
    messages,
    setMessages,
    sessionId,
    setSessionId,
    loading,
    isListening,
    handleToggleVoiceInput,
    handleStopGeneration,
    handleNewChat,
    handleExportChat,
    handleSubmit: submitStream,
    handleEditAndResend,
    handleRegenerate,
    handleAdoptComparison,
  } = useChatStream(
    activeProjectId,
    activeProject?.name || null,
    (art) => {
      setWorkspaceOpen(false);
      setSessionSettingsOpen(false);
      setInspectedCitation(null);
      setActiveArtifact(art);
    },
    () => loadProjects(),
    handleSelectModel
  );

  // Rascunho por sessão: preserva o texto digitado ao alternar entre abas/agentes.
  const skipNextDraftSaveRef = useRef(false);
  useEffect(() => {
    if (!sessionId) return;
    try {
      const saved = window.localStorage.getItem(`calmon_chat_draft_${sessionId}`);
      if (saved !== null) {
        skipNextDraftSaveRef.current = true;
        setInput(saved);
      }
    } catch {
      // localStorage indisponível (modo privado/quota)
    }
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    try {
      const key = `calmon_chat_draft_${sessionId}`;
      if (input.trim()) window.localStorage.setItem(key, input);
      else window.localStorage.removeItem(key);
    } catch {
      // quota/localStorage indisponível
    }
  }, [input, sessionId]);

  // Carrega execuções duráveis (runs + checkpoints) da sessão ativa com fallback para execuções recentes/retomáveis da conta
  const loadSessionRuns = useCallback(async (sid: string, preferredRunId?: string) => {
    setLoadingRuns(true);
    try {
      const hasConcreteSession = Boolean(sid && !sid.startsWith('new_'));
      let data = await fetchAgentRuns(hasConcreteSession ? sid : undefined, 20);
      if (hasConcreteSession && (!data.runs || data.runs.length === 0)) {
        data = await fetchAgentRuns(undefined, 20);
      }
      setSessionRuns(data.runs || []);
      setRecoverableRunsCount(data.recoverable_count || 0);
      const targetId = preferredRunId || data.runs?.[0]?.id;
      if (targetId) {
        const detail = await fetchAgentRunDetail(targetId);
        setActiveRunDetail(detail);
      } else {
        setActiveRunDetail(null);
      }
    } catch {
      // Sessão ainda sem runs ou ambiente offline
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    if (sessionId) {
      void loadSessionRuns(sessionId);
    }
  }, [sessionId, loadSessionRuns]);

  const handleSelectRun = useCallback(async (runId: string) => {
    setLoadingRuns(true);
    try {
      const detail = await fetchAgentRunDetail(runId);
      setActiveRunDetail(detail);
    } catch (err: any) {
      notify(err?.message || 'Falha ao carregar detalhes da execução.', 'error');
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  const handleResumeCheckpoint = useCallback(
    async (runId: string, fromStepIndex?: number) => {
      setResumingRun(true);
      try {
        const resumed = await resumeAgentRun(runId, fromStepIndex);
        setActiveRunDetail(resumed);
        setSessionRuns((prev) => {
          const exists = prev.some((r) => r.id === resumed.run.id);
          return exists
            ? prev.map((r) => (r.id === resumed.run.id ? resumed.run : r))
            : [resumed.run, ...prev];
        });
        fetchAgentRuns(undefined, 1)
          .then((meta) => setRecoverableRunsCount(meta.recoverable_count || 0))
          .catch(() => {});
        notify('Execução retomada com continuidade real a partir do checkpoint salvo.', 'success');
      } catch (err: any) {
        notify(err?.message || 'Não foi possível retomar do checkpoint.', 'error');
      } finally {
        setResumingRun(false);
      }
    },
    []
  );

  const handleRunStreamEvent = useCallback((ev: StreamRunEventPayload) => {
    if (ev.type === 'run_started' && ev.run) {
      const startedRun = ev.run;
      setActiveArtifact(null);
      setWorkspaceOpen(true);
      setSessionRuns((prev) => [startedRun, ...prev.filter((r) => r.id !== startedRun.id)]);
      setActiveRunDetail({ run: startedRun, steps: [], artifacts: [] });
      return;
    }
    if (ev.type === 'run_step' && ev.step) {
      const incomingStep = ev.step;
      setActiveRunDetail((prev) => {
        if (!prev || prev.run.id !== incomingStep.run_id) return prev;
        const exists = prev.steps.some((s) => s.id === incomingStep.id);
        const nextSteps = exists
          ? prev.steps.map((s) => (s.id === incomingStep.id ? incomingStep : s))
          : [...prev.steps, incomingStep];
        return {
          ...prev,
          run: {
            ...prev.run,
            current_step_index: Math.max(prev.run.current_step_index, incomingStep.step_index),
            total_steps: Math.max(prev.run.total_steps, nextSteps.length),
          },
          steps: nextSteps,
        };
      });
      return;
    }
    if (ev.type === 'run_artifact' && ev.artifact) {
      const incomingArt = ev.artifact;
      setActiveRunDetail((prev) => {
        if (!prev || prev.run.id !== incomingArt.run_id) return prev;
        const exists = prev.artifacts.some((a) => a.id === incomingArt.id);
        return {
          ...prev,
          artifacts: exists ? prev.artifacts : [...prev.artifacts, incomingArt],
        };
      });
      return;
    }
    if (ev.type === 'run_completed' && ev.run) {
      const finishedRun = ev.run;
      setSessionRuns((prev) =>
        prev.map((r) => (r.id === finishedRun.id ? finishedRun : r))
      );
      setActiveRunDetail((prev) =>
        prev && prev.run.id === finishedRun.id ? { ...prev, run: finishedRun } : prev
      );
    }
  }, []);

  const [tabs, setTabs] = useState<ChatTabItem[]>(() => {
    const firstUser = messages.find((m) => m.sender === 'user')?.text?.trim();
    const initialTitle = firstUser
      ? firstUser.slice(0, 24) + (firstUser.length > 24 ? '...' : '')
      : assistantName;
    return [{ id: sessionId || 'default', title: initialTitle }];
  });
  const [activeTabId, setActiveTabId] = useState(() => sessionId || 'default');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);

  useEffect(() => {
    setTabs((prev) =>
      prev.map((t) =>
        (t.id === 'default' || t.id === sessionId) &&
        (t.title === 'Calmon IA' || t.title === 'calmon' || t.title === 'Calmon')
          ? { ...t, title: assistantName }
          : t
      )
    );
  }, [assistantName, sessionId]);

  const [myAgents, setMyAgents] = useState<AgentInfo[]>([]);

  useEffect(() => {
    let active = true;
    const loadAgents = () => {
      fetchAgents()
        .then((list) => {
          if (active && Array.isArray(list)) setMyAgents(list);
        })
        .catch(() => {});
    };
    loadAgents();
    const unsubAgents = subscribeAppEvent('calmon:agents-updated', loadAgents);
    return () => {
      active = false;
      unsubAgents();
    };
  }, []);

  // Resolve especialista real da equipe caso a sessão tenha sido aberta pelo Dock lateral ou sidebar
  const activeAgent = React.useMemo(() => {
    if (!sessionId) return null;
    const rawKey = sessionId.startsWith('agent_')
      ? sessionId.slice(6)
      : sessionId.startsWith('agent-')
        ? sessionId.slice(6)
        : null;
    if (!rawKey) return null;
    const found = myAgents.find((a) => a.role === rawKey);
    if (!found) return null;
    return {
      id: found.role,
      role: found.role,
      name: getAgentProperName(found),
      categoryLabel: found.name || found.handle || 'Especialista',
      mission: found.mission,
      color: getAgentDisplayColor(found),
    };
  }, [sessionId, myAgents]);

  // Função central para carregar e sincronizar histórico de sessão com o SQLite do backend
  const loadSessionMessages = useCallback(async (sid: string, titleHint?: string) => {
    setSessionId(sid);
    setActiveArtifact(null);

    // 1. Tenta carregar do cache local imediatamente para exibição fluida
    const local = getSessionMessagesLocally(sid);
    if (local && local.length > 0) {
      setMessages(local);
    }

    // 2. Busca do backend (SQLite) para garantir integridade e mensagens persistidas
    let reconstructedMessages: ChatMessage[] = [];
    try {
      const details = await fetchChatSessionDetails(sid);
      if (details) {
        let reconstructed: ChatMessage[] = [];
        const tasksList = Array.isArray(details.tasks) ? details.tasks : [];
        if (details.settings) {
          setSessionSettings(details.settings);
        }
        if (details.messages && details.messages.length > 0) {
          let assistantIdx = 0;
          reconstructed = details.messages.map((m: any) => {
            const isUser = m.role === 'user';
            let matchedTaskData: any = undefined;
            if (!isUser && tasksList.length > 0) {
              const contentStr = String(m.content || '').trim();
              const bySummary = tasksList.find(
                (t: any) =>
                  typeof (t?.state?.final_summary || t?.final_summary) === 'string' &&
                  String(t?.state?.final_summary || t?.final_summary).trim() === contentStr
              );
              const fallbackByOrder = tasksList[assistantIdx];
              const chosen = bySummary || fallbackByOrder;
              if (chosen) {
                matchedTaskData = chosen.state || chosen;
              }
              assistantIdx += 1;
            }
            return {
              id: m.id !== undefined ? String(m.id) : undefined,
              sender: isUser ? 'user' : 'calmon',
              text: m.content || '',
              taskData: matchedTaskData,
              parentMessageId: m.parent_message_id ?? null,
              branchIndex: typeof m.branch_index === 'number' ? m.branch_index : 1,
              branchCount: typeof m.branch_count === 'number' ? m.branch_count : 1,
              siblingIds: Array.isArray(m.sibling_ids) ? m.sibling_ids : undefined,
              attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
              telemetry: m.telemetry || null,
              citations: Array.isArray(m.citations) ? m.citations : undefined,
              timestamp: m.created_at
                ? new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            };
          });
        } else if (tasksList.length > 0) {
          tasksList.forEach((t: any) => {
            const time = t.created_at
              ? new Date(t.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            if (t.prompt) {
              reconstructed.push({ sender: 'user', text: t.prompt, timestamp: time });
            }
            const summary = t.state?.final_summary || t.final_summary;
            if (summary) {
              reconstructed.push({
                sender: 'calmon',
                text: summary,
                taskData: t.state || t,
                timestamp: time,
              });
            }
          });
        }

        if (reconstructed.length > 0) {
          reconstructedMessages = reconstructed;
          setMessages(reconstructed);
          saveSessionMessagesLocally(sid, reconstructed);
        } else if (!local || local.length === 0) {
          setMessages([]);
        }
      }
    } catch (e) {
      console.warn('Falha ao restaurar mensagens da sessão do backend:', e);
      if (!local || local.length === 0) {
        setMessages([]);
      }
    }

    // Atualiza aba da conversa com nome amigável (agente, catálogo local, 1ª mensagem ou 'Novo Chat')
    const agentKey = sid.startsWith('agent_')
      ? sid.slice(6)
      : sid.startsWith('agent-')
        ? sid.slice(6)
        : null;
    const matchedAgent = agentKey
      ? myAgents.find((a) => a.role === agentKey)
      : null;

    const catalogTitle = getLocalSessionsCatalog().find((s) => s.id === sid)?.title;
    const firstUserMsg = (
      reconstructedMessages.find((m) => m.sender === 'user')?.text ||
      local?.find((m) => m.sender === 'user')?.text ||
      ''
    ).trim();
    const derivedMsgTitle = firstUserMsg
      ? firstUserMsg.slice(0, 28) + (firstUserMsg.length > 28 ? '...' : '')
      : '';

    const resolvedTitle =
      (titleHint && !titleHint.startsWith('Chat sess_') ? titleHint : '') ||
      (matchedAgent ? getAgentProperName(matchedAgent) : agentKey ? agentKey.toUpperCase() : '') ||
      (catalogTitle && !catalogTitle.startsWith('Chat sess_') ? catalogTitle : '') ||
      derivedMsgTitle ||
      'Novo Chat';

    setTabs((prev) => {
      const exists = prev.find((t) => t.id === sid);
      if (exists) {
        return resolvedTitle && exists.title !== resolvedTitle
          ? prev.map((t) => (t.id === sid ? { ...t, title: resolvedTitle } : t))
          : prev;
      }
      return [...prev, { id: sid, title: resolvedTitle }];
    });
    setActiveTabId(sid);
  }, [setSessionId, setMessages, myAgents]);

  // Se o App ou Sidebar solicitar carregar uma sessão específica ou iniciar nova conversa
  useEffect(() => {
    if (targetSessionId) {
      if (targetSessionId.startsWith('new_')) {
        handleOpenNewChatTab();
      } else if (targetSessionId !== sessionId) {
        loadSessionMessages(targetSessionId);
      }
    }
  }, [targetSessionId]);

  // Reidratação inicial da sessão ativa caso o banco SQLite tenha dados não sincronizados localmente
  useEffect(() => {
    if (sessionId && !messages.some((m) => m.sender === 'user') && !sessionId.startsWith('new_') && sessionId !== 'default') {
      loadSessionMessages(sessionId);
    }
  }, []);

  // Auto-scroll inteligente: segue o streaming apenas quando o usuário está
  // próximo do fim; interação real (wheel/teclado/toque) destrava o scroll.
  const pauseAutoScroll = () => {
    autoScrollRef.current = false;
  };
  const handleMessagesScroll = () => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoScrollRef.current = distanceFromBottom < 120;
  };
  useEffect(() => {
    if (!autoScrollRef.current) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [messages, loading]);

  const handleDetachProject = () => {
    setActiveProjectId(null);
    if (onDetachProject) {
      onDetachProject();
    }
  };

  const handleSelectSession = (sid: string, titleHint?: string) => {
    loadSessionMessages(sid, titleHint);
  };

  const handleOpenNewChatTab = () => {
    const newId = handleNewChat();
    setActiveArtifact(null);
    setTabs((prev) => [...prev, { id: newId, title: 'Novo Chat' }]);
    setActiveTabId(newId);
  };

  const handleFormSubmit = useCallback(
    (overrideText?: string, modelOverride?: string, attachments?: ChatAttachmentItem[]) => {
      const textToSend = overrideText !== undefined ? overrideText : input;
      const hasAtt = Boolean(attachments && attachments.length > 0);
      if ((!textToSend.trim() && !hasAtt) || loading) return;

      const unknownMentions = Array.from(textToSend.matchAll(/@([A-Za-z0-9_-]+)/g))
        .map((match) => match[1])
        .filter((token) => {
          const normalized = token.toLowerCase();
          return !myAgents.some((agent) => {
            const handle = String(agent.handle || '')
              .replace(/^@/, '')
              .toLowerCase();
            const properName = String(getAgentProperName(agent) || '').toLowerCase();
            return handle === normalized || properName === normalized || agent.role.toLowerCase() === normalized;
          });
        });
      if (unknownMentions.length > 0) {
        const suggestions = unknownMentions
          .map((token) => {
            const normalized = token.toLowerCase();
            let best: { handle: string; score: number } | null = null;
            for (const agent of myAgents) {
              const handle = String(agent.handle || '').replace(/^@/, '');
              const name = getAgentProperName(agent).toLowerCase();
              const score = name.includes(normalized) || handle.toLowerCase().includes(normalized) ? 0 : levenshtein(normalized, name);
              if (!best || score < best.score) best = { handle, score };
            }
            return best && best.score <= 4 ? `@${best.handle}` : null;
          })
          .filter(Boolean) as string[];
        const suffix = suggestions.length > 0 ? ` Talvez você quis dizer ${suggestions.join(', ')}.` : '';
        notify(`Agente não encontrado: ${unknownMentions.map((token) => `@${token}`).join(', ')}.${suffix}`, 'warning');
        return;
      }
      if (overrideText === undefined || overrideText === input) {
        setInput('');
      }

      const displaySnippet = textToSend.trim() || (attachments?.[0]?.name ? `Anexo: ${attachments[0].name}` : 'Novo Chat');
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTabId &&
          (t.title === assistantName ||
            t.title === 'Calmon IA' ||
            t.title === 'Novo Chat' ||
            t.title === 'Calmon Dev' ||
            t.title.startsWith('Chat sess_'))
            ? { ...t, title: displaySnippet.slice(0, 24) + (displaySnippet.length > 24 ? '...' : '') }
            : t
        )
      );

      const rawChosenModel = modelOverride ?? selectedModel;
      const effectiveModelOverride =
        rawChosenModel && rawChosenModel !== 'auto'
          ? rawChosenModel
          : activeStudioProject?.default_model && activeStudioProject.default_model !== 'auto'
            ? activeStudioProject.default_model
            : undefined;

      const sheetAtt = attachments?.find((a) => /\.(xlsx|csv)$/i.test(a.name || ''));
      if (sheetAtt && /\b(dashboard|grafico|gráfico|planilha|excel)\b/i.test(textToSend || '')) {
        const rawPayload = sheetAtt as unknown as { base64?: string; content?: string; dataUrl?: string };
        const b64 =
          rawPayload.base64 ||
          (rawPayload.dataUrl?.includes(',') ? rawPayload.dataUrl.split(',')[1] : undefined);
        void apiFetch(`${API_BASE}/assistant/excel-dashboard`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: sheetAtt.name || 'Planilha',
            ...(b64 ? { fileBase64: b64 } : {}),
            rows: b64
              ? []
              : [
                  { label: 'Item 1', valor: 100 },
                  { label: 'Item 2', valor: 220 },
                ],
          }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data: { dashboard?: ExcelGenUiDashboardData } | null) => {
            if (data?.dashboard) setChatGenUiDashboard(data.dashboard);
          })
          .catch(() => {});
      }

      submitStream(textToSend, effectiveModelOverride, {
        enableWebSearch: webSearchEnabled,
        assistantName,
        onRunEvent: handleRunStreamEvent,
        attachments,
        studioProjectId: activeStudioProject?.id || null,
        sessionSettings,
        onSessionSynced: () => setRailRefreshTick((t) => t + 1),
      });
    },
    [
      input,
      loading,
      activeTabId,
      submitStream,
      selectedModel,
      webSearchEnabled,
      assistantName,
      handleRunStreamEvent,
      activeStudioProject,
      sessionSettings,
    ]
  );

  const handleForkFromMessage = useCallback(
    async (messageId?: string) => {
      try {
        const res = await forkChatSession(sessionId, messageId || null);
        setRailRefreshTick((t) => t + 1);
        notify(`Conversa ramificada: "${res.session.title}".`, 'success');
        await loadSessionMessages(res.session.session_id, res.session.title);
      } catch (err: any) {
        notify(err?.message || 'Não foi possível ramificar esta conversa.', 'error');
      }
    },
    [sessionId, loadSessionMessages]
  );

  const handleSwitchMessageBranch = useCallback(
    async (targetMessageId: string) => {
      try {
        await switchChatBranch(sessionId, targetMessageId);
        await loadSessionMessages(sessionId);
      } catch (err: any) {
        notify(err?.message || 'Erro ao alternar versão da mensagem.', 'error');
      }
    },
    [sessionId, loadSessionMessages]
  );

  // Callbacks estáveis entregues à lista de bolhas: identidade fixa durante o
  // streaming, sempre despachando para a closure mais recente do componente.
  const bubbleOpenArtifact = useCallback((art: CanvasArtifact) => {
    setWorkspaceOpen(false);
    setSessionSettingsOpen(false);
    setInspectedCitation(null);
    setActiveArtifact(art);
  }, []);

  const bubbleInspectCitation = useCallback((citation: MessageCitation) => {
    setActiveArtifact(null);
    setWorkspaceOpen(false);
    setSessionSettingsOpen(false);
    setInspectedCitation(citation);
  }, []);

  const bubbleEditMessage = useStableCallback((index: number, newText: string) => {
    const rawChosenModel = selectedModel;
    const effectiveModelOverride =
      rawChosenModel && rawChosenModel !== 'auto' ? rawChosenModel : undefined;
    void handleEditAndResend(index, newText, effectiveModelOverride, {
      enableWebSearch: webSearchEnabled,
      assistantName,
      onRunEvent: handleRunStreamEvent,
      studioProjectId: activeStudioProject?.id || null,
      sessionSettings,
      onSessionSynced: () => setRailRefreshTick((t) => t + 1),
    });
  });

  const bubbleRegenerate = useStableCallback((index: number, modelSwap?: string) => {
    const chosen = modelSwap || selectedModel;
    const effectiveModelOverride = chosen && chosen !== 'auto' ? chosen : undefined;
    void handleRegenerate(index, effectiveModelOverride, {
      enableWebSearch: webSearchEnabled,
      assistantName,
      onRunEvent: handleRunStreamEvent,
      studioProjectId: activeStudioProject?.id || null,
      sessionSettings,
      onSessionSynced: () => setRailRefreshTick((t) => t + 1),
    });
  });

  const bubbleForkConversation = useStableCallback((messageId?: string) => {
    void handleForkFromMessage(messageId);
  });

  const bubbleSwitchBranch = useStableCallback((targetMessageId: string) => {
    void handleSwitchMessageBranch(targetMessageId);
  });

  const handleSelectStudioProject = useCallback(
    (proj: StudioProjectItem | null) => {
      setActiveStudioProject(proj);
      if (proj) {
        if (proj.default_model && proj.default_model !== 'auto') {
          handleSelectModel(proj.default_model);
        }
        if (sessionId && !sessionId.startsWith('new_') && sessionId !== 'default') {
          void patchChatSession(sessionId, { studio_project_id: proj.id }).catch(() => {});
        }
        notify(`Projeto "${proj.name}" ativo neste chat.`, 'info');
      }
    },
    [handleSelectModel, sessionId]
  );

  // Consome prompt inicial enviado a partir da Visão Geral
  useEffect(() => {
    if (!initialPrompt || !initialPrompt.trim() || loading) return;
    const promptToRun = initialPrompt.trim();
    onInitialPromptConsumed?.();
    handleFormSubmit(promptToRun, selectedModel);
  }, [initialPrompt, loading, handleFormSubmit, onInitialPromptConsumed, selectedModel]);

  const hasUserMessages = messages.some((m) => m.sender === 'user');

  // Indicador de contexto: estimativa determinística (chars/4) da janela usada.
  const contextWindowTokens = 128_000;
  const estimatedContextTokens = useMemo(
    () =>
      messages.reduce(
        (total, message) => total + Math.ceil(String(message.text || '').length / 4),
        0
      ),
    [messages]
  );
  const contextUsagePercent = Math.min(
    100,
    Math.round((estimatedContextTokens / contextWindowTokens) * 100)
  );
  const contextLevel =
    contextUsagePercent >= 95
      ? 'danger'
      : contextUsagePercent >= 80
        ? 'warning'
        : contextUsagePercent >= 50
          ? 'accent'
          : 'muted';
  const formattedContextTokens =
    estimatedContextTokens >= 1000
      ? `${(estimatedContextTokens / 1000).toFixed(1).replace('.', ',')}k`
      : String(estimatedContextTokens);
  const contextPanelOpen = Boolean(
    activeArtifact || workspaceOpen || sessionSettingsOpen || inspectedCitation
  );

  const assistantPresenceState = isListening ? 'listening' : loading ? 'thinking' : 'idle';
  const activeModelLabel =
    selectedModel === 'auto'
      ? 'Automático (Agente)'
      : availableModels.find((model) => model.id === selectedModel)?.label || selectedModel;
  const sessionUsage = useMemo(() => {
    let tokens = 0;
    let cost = 0;
    let metered = 0;
    for (const message of messages) {
      const usage = message.telemetry;
      if (!usage) continue;
      tokens += usage.total_tokens || 0;
      cost += usage.estimated_cost_usd || 0;
      metered += 1;
    }
    return { tokens, cost, metered };
  }, [messages]);
  const sessionTokensLabel =
    sessionUsage.tokens >= 1000
      ? `${(sessionUsage.tokens / 1000).toFixed(1).replace('.', ',')}k tokens`
      : `${sessionUsage.tokens} tokens`;

  return (
    <Page width="fluid" className={styles.page}>
      <div className={styles.layout}>
      {/* Sub-rail Esquerdo de Conversas, Pastas e Projetos */}
      <OpenBotConversationRail
        activeSessionId={sessionId}
        onSelectSession={handleSelectSession}
        onNewChat={handleOpenNewChatTab}
        isCollapsed={!isRailOpen || Boolean(activeArtifact) || Boolean(workspaceOpen)}
        activeStudioProjectId={activeStudioProject?.id || null}
        onSelectStudioProject={handleSelectStudioProject}
        onOpenStudioProjectModal={(proj) => {
          setEditingStudioProject(proj);
          setStudioProjectModalOpen(true);
        }}
        refreshTick={railRefreshTick}
      />

      {/* Coluna Principal do Chat */}
      <div className={styles.chatColumn} data-context-open={contextPanelOpen || undefined}>
        {/* Header enxuto do Chat */}
        <OpenBotChatHeader
          tabs={tabs}
          activeTabId={activeTabId}
          onSelectTab={(tid) => {
            setActiveTabId(tid);
            handleSelectSession(tid);
          }}
          onCloseTab={(tid) => {
            if (tabs.length <= 1) return;
            const remaining = tabs.filter((t) => t.id !== tid);
            setTabs(remaining);
            if (activeTabId === tid) {
              const next = remaining[remaining.length - 1];
              setActiveTabId(next.id);
              handleSelectSession(next.id);
            }
          }}
          onNewTab={handleOpenNewChatTab}
          onToggleRail={() => setIsRailOpen((prev) => !prev)}
          isRailOpen={isRailOpen}
          selectedModel={selectedModel}
          onSelectModel={handleSelectModel}
          availableModels={availableModels}
          activeStudioProjectName={activeStudioProject?.name || null}
          onClearStudioProject={() => setActiveStudioProject(null)}
          compareMode={compareMode}
          onToggleCompare={() => setCompareMode((prev) => !prev)}
          onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
          sessionSettingsOpen={sessionSettingsOpen}
          hasCustomSettings={Boolean(
            (sessionSettings.thinking_level && sessionSettings.thinking_level !== 'AUTO') ||
              sessionSettings.system_prompt_override ||
              (sessionSettings.memory_scope && sessionSettings.memory_scope !== 'auto')
          )}
          onToggleSessionSettings={() => {
            setActiveArtifact(null);
            setWorkspaceOpen(false);
            setInspectedCitation(null);
            setSessionSettingsOpen((prev) => !prev);
          }}
          onOpenArtifactStudio={() => {
            setWorkspaceOpen(false);
            setSessionSettingsOpen(false);
            setInspectedCitation(null);
            setActiveArtifact((prev) =>
              prev?.studioMode
                ? prev
                : {
                    title: 'Estúdio de Artefatos (.PPTX / .PDF / .PNG)',
                    studioMode: true,
                    structuredArtifact: prev?.structuredArtifact || null,
                  }
            );
          }}
          workspaceOpen={workspaceOpen && !activeArtifact}
          onToggleWorkspace={() => {
            setActiveArtifact(null);
            setSessionSettingsOpen(false);
            setInspectedCitation(null);
            setWorkspaceOpen((prev) => {
              const next = !prev;
              if (next && sessionId) {
                void loadSessionRuns(sessionId, activeRunDetail?.run?.id);
              }
              return next;
            });
          }}
          workspaceStepCount={activeRunDetail?.steps?.length || 0}
          workspaceRunning={activeRunDetail?.run?.status === 'running' || loading}
          recoverableRunsCount={recoverableRunsCount}
          assistantName={assistantName}
          assistantState={assistantPresenceState}
          streaming={loading}
          activeAgentName={activeAgent?.name || null}
        />

        {/* AI Studio concentra as superfícies de IA: HUD e thread beta */}
        {(onNavigateTab || !assistantUiPocOpen) && (
          <div className={assistantUiStyles.launcher}>
            {onNavigateTab ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => onNavigateTab('assistant')}
              >
                Abrir HUD
              </Button>
            ) : null}
            {!assistantUiPocOpen && (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => {
                  setAssistantUiPocSessionId(createPocSessionId());
                  setAssistantUiPocOpen(true);
                }}
              >
                Nova thread (beta)
              </Button>
            )}
          </div>
        )}

        {/* Banner Pre-flight discreto exibido APENAS se nenhum provedor de IA estiver pronto */}
        {preflight && !preflight.ready && (
          <Alert
            tone="warning"
            className={styles.preflight}
            data-testid="chat-preflight-banner"
            title="Provedores de IA não configurados"
            actions={
              onNavigateTab ? (
                <Toolbar
                  label="Ações de diagnóstico de provedores"
                  className={styles.preflightActions}
                >
                  <Button
                    type="button"
                    onClick={() => onNavigateTab('models')}
                    variant="secondary"
                    size="xs"
                  >
                    Diagnóstico de Provedores
                  </Button>
                  <Button
                    type="button"
                    onClick={() => onNavigateTab('settings')}
                    variant="secondary"
                    size="xs"
                  >
                    Configurações › Provedores
                  </Button>
                </Toolbar>
              ) : undefined
            }
          >
            {preflight.guidance}
          </Alert>
        )}

        {/* Modo Comparação Lado a Lado ou Chat Principal */}
        {assistantUiPocOpen ? (
          <React.Suspense
            fallback={
              <div className={styles.preflight} role="status">
                Carregando nova thread…
              </div>
            }
          >
            <AssistantUiThread
              sessionId={assistantUiPocSessionId}
              model={selectedModel}
              assistantName={assistantName}
              projectId={activeProjectId || undefined}
              studioProjectId={activeStudioProject?.id || null}
              onClose={() => setAssistantUiPocOpen(false)}
            />
          </React.Suspense>
        ) : compareMode ? (
          <CompareSplitView
            availableModels={availableModels}
            systemPrompt={activeStudioProject?.system_instructions || sessionSettings.system_prompt_override}
            onAdoptResponse={(promptText, modelUsed, answerText, telemetry) => {
              handleAdoptComparison(promptText, modelUsed, answerText, telemetry);
            }}
            onClose={() => setCompareMode(false)}
          />
        ) : !hasUserMessages ? (
          <div className={styles.hero}>
            <div className={styles.heroInner}>
            <Presence
              size="xl"
              state={assistantPresenceState}
              label={activeAgent ? `${activeAgent.name}, especialista` : assistantName}
              className={styles.heroPresence}
            />
            <div
              role="button"
              tabIndex={activeAgent ? -1 : 0}
              onClick={() => !activeAgent && setGreetingIndex((prev) => (prev + 1) % GREETINGS.length)}
              onKeyDown={(e) => {
                if (!activeAgent && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  setGreetingIndex((prev) => (prev + 1) % GREETINGS.length);
                }
              }}
              className={styles.greeting}
              data-interactive={!activeAgent || undefined}
              title={activeAgent ? undefined : 'Clique para alternar saudação'}
            >
              {activeAgent && (
                <div
                  className={styles.agentBadge}
                  style={{ '--agent-color': activeAgent.color || 'var(--accent-light)' } as React.CSSProperties}
                >
                  Especialista ativo · {activeAgent.categoryLabel}
                </div>
              )}
              <h1 className={styles.heroTitle}>
                {activeAgent ? `Conversando com ${activeAgent.name}` : GREETINGS[greetingIndex]}
              </h1>
              <p className={styles.heroSubtitle}>
                {activeAgent
                  ? activeAgent.mission
                  : 'Converse naturalmente, digite @ para chamar um especialista ou / para comandos rápidos.'}
              </p>
              <div className={styles.heroChips}>
                <Chip tone="accent" icon={<Sparkles size={11} />}>
                  {assistantName}
                </Chip>
                <Chip mono tone="neutral">
                  {activeModelLabel}
                </Chip>
                {activeAgent && (
                  <Chip tone="info" icon={<Users size={11} />}>
                    {activeAgent.name}
                  </Chip>
                )}
                <Chip
                  tone={webSearchEnabled ? 'success' : 'muted'}
                  icon={<Globe size={11} />}
                >
                  {webSearchEnabled ? 'Web ao vivo' : 'Web desligada'}
                </Chip>
                <Chip tone="muted" icon={<MessagesSquare size={11} />}>
                  {myAgents.length > 0 ? `${myAgents.length} especialistas` : 'Equipe de especialistas'}
                </Chip>
              </div>
            </div>

            <ChatInput
              input={input}
              onInputChange={(val) => setInput(val)}
              onSubmit={handleFormSubmit}
              loading={loading}
              onStopGeneration={handleStopGeneration}
              isListening={isListening}
              onToggleVoiceInput={() =>
                handleToggleVoiceInput((text, isLive) => {
                  if (isLive) {
                    setInput(text);
                  } else {
                    setInput((prev) => (prev ? `${prev} ${text}` : text));
                  }
                }, input)
              }
              activeProjectId={activeProjectId}
              activeProjectName={activeProject?.name}
              onDetachProject={handleDetachProject}
              onOpenProjectModal={() => setShowProjectModal(true)}
              onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
              isFloatingCenter={true}
              selectedModelId={selectedModel}
              onSelectModelId={handleSelectModel}
              availableModels={availableModels}
              agents={myAgents}
              webSearchEnabled={webSearchEnabled}
              onToggleWebSearch={() => setWebSearchEnabled((prev) => !prev)}
              workspaceOpen={workspaceOpen && !activeArtifact}
              onToggleWorkspace={() => {
                setActiveArtifact(null);
                setWorkspaceOpen((prev) => {
                  const next = !prev;
                  if (next && sessionId) {
                    void loadSessionRuns(sessionId, activeRunDetail?.run?.id);
                  }
                  return next;
                });
              }}
              onExportChat={handleExportChat}
            />

            {/* Sugestões clicáveis para descoberta imediata */}
            <div className={styles.starterGrid} role="group" aria-label="Sugestões para começar">
              {STARTER_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.title}
                    type="button"
                    className={styles.starterCard}
                    onClick={() => handleFormSubmit(card.prompt, selectedModel)}
                  >
                    <div className={styles.starterTop}>
                      <span className={styles.starterTitle}>
                        <Icon size={15} color="var(--accent-light)" aria-hidden="true" />
                        {card.title}
                      </span>
                      <ArrowUpRight size={14} color="var(--text-muted)" aria-hidden="true" />
                    </div>
                    <p className={styles.starterDesc}>{card.desc}</p>
                  </button>
                );
              })}
            </div>
            </div>
          </div>
        ) : (
          <>
            {/* Anunciador discreto para leitores de tela (evita spam por token no stream) */}
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className={styles.srOnly}
            >
              {loading
                ? 'Processando resposta do assistente...'
                : messages.length > 0
                  ? `Conversa atualizada (${messages.length} mensagens).`
                  : ''}
            </div>

            {/* Área de Mensagens centralizada para leitura confortável */}
            <div
              ref={messagesScrollRef}
              role="log"
              aria-live="off"
              aria-label="Mensagens da conversa"
              onScroll={handleMessagesScroll}
              onWheel={pauseAutoScroll}
              onTouchMove={pauseAutoScroll}
              className={styles.messages}
            >
              <div className={styles.messagesInner}>
                {messages.map((m, idx) => (
                  <MessageBubble
                    key={`${m.id || m.timestamp}-${idx}`}
                    message={m}
                    messageIndex={idx}
                    availableModels={bubbleModels}
                    onOpenArtifact={bubbleOpenArtifact}
                    onEditMessage={bubbleEditMessage}
                    onRegenerate={bubbleRegenerate}
                    onForkConversation={bubbleForkConversation}
                    onSwitchBranch={bubbleSwitchBranch}
                    onInspectCitation={bubbleInspectCitation}
                  />
                ))}
                {chatGenUiDashboard && (
                  <div className={styles.genUiBlock}>
                    <ExcelGenUiCard dashboard={chatGenUiDashboard} />
                    <div className={styles.genUiActions}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setChatGenUiDashboard(null)}
                      >
                        Fechar Dashboard
                      </Button>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>

            {/* Cápsula de Entrada Fixada na Base */}
            <div className={styles.composerDock}>
              <ChatInput
                input={input}
                onInputChange={(val) => setInput(val)}
                onSubmit={handleFormSubmit}
                loading={loading}
                onStopGeneration={handleStopGeneration}
                isListening={isListening}
                onToggleVoiceInput={() =>
                  handleToggleVoiceInput((text, isLive) => {
                    if (isLive) {
                      setInput(text);
                    } else {
                      setInput((prev) => (prev ? `${prev} ${text}` : text));
                    }
                  }, input)
                }
                activeProjectId={activeProjectId}
                activeProjectName={activeProject?.name}
                onDetachProject={handleDetachProject}
                onOpenProjectModal={() => setShowProjectModal(true)}
                onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
                isFloatingCenter={false}
                selectedModelId={selectedModel}
                onSelectModelId={handleSelectModel}
                availableModels={availableModels}
                agents={myAgents}
                webSearchEnabled={webSearchEnabled}
                onToggleWebSearch={() => setWebSearchEnabled((prev) => !prev)}
                workspaceOpen={workspaceOpen && !activeArtifact}
                onToggleWorkspace={() => {
                  setActiveArtifact(null);
                  setWorkspaceOpen((prev) => {
                    const next = !prev;
                    if (next && sessionId) {
                      void loadSessionRuns(sessionId, activeRunDetail?.run?.id);
                    }
                    return next;
                  });
                }}
                onExportChat={handleExportChat}
              />
              <div className={styles.dockMeta} role="group" aria-label="Uso da sessão">
                <Chip tone="muted" icon={<Sparkles size={11} />}>
                  {assistantName}
                </Chip>
                <Chip tone="muted" mono icon={<MessagesSquare size={11} />}>
                  {messages.length} {messages.length === 1 ? 'mensagem' : 'mensagens'}
                </Chip>
                <Chip tone="muted" mono>
                  {sessionTokensLabel}
                </Chip>
                <Chip
                  tone={sessionUsage.cost > 0 ? 'accent' : 'muted'}
                  mono
                  icon={<Coins size={11} />}
                >
                  {sessionUsage.cost > 0
                    ? `~US$ ${sessionUsage.cost.toFixed(4)}`
                    : 'Local · gratuito'}
                </Chip>
              </div>
              <div
                className={styles.contextUsage}
                role="status"
                aria-live="off"
                title={`~${estimatedContextTokens.toLocaleString('pt-BR')} de 128.000 tokens estimados na janela de contexto`}
              >
                <span>Contexto</span>
                <span className={`${styles.contextValue} tabular-nums`}>
                  {formattedContextTokens} / 128k
                </span>
                <div className={styles.contextTrack} aria-hidden="true">
                  <div
                    className={styles.contextFill}
                    data-level={contextLevel}
                    style={
                      {
                        '--context-usage':
                          estimatedContextTokens > 0
                            ? `${Math.max(1.5, contextUsagePercent)}%`
                            : '0%',
                      } as React.CSSProperties
                    }
                  />
                </div>
                <span className={`${styles.contextPercent} tabular-nums`} data-level={contextLevel}>
                  {contextUsagePercent}%
                </span>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Coluna Direita: Canvas de Artefatos, Workspace, Ajustes da Sessão ou Inspetor de Citação */}
      {activeArtifact ? (
        <ArtifactCanvas
          artifact={activeArtifact}
          sessionId={sessionId}
          onClose={() => setActiveArtifact(null)}
        />
      ) : inspectedCitation ? (
        <CitationInspectorDrawer
          citation={inspectedCitation}
          onClose={() => setInspectedCitation(null)}
        />
      ) : sessionSettingsOpen ? (
        <ChatSessionSettingsDrawer
          isOpen={sessionSettingsOpen}
          sessionId={sessionId}
          settings={sessionSettings}
          onChange={setSessionSettings}
          onClose={() => setSessionSettingsOpen(false)}
        />
      ) : workspaceOpen ? (
        <AgentRunWorkspacePanel
          runs={sessionRuns}
          activeDetail={activeRunDetail}
          loading={loadingRuns}
          resuming={resumingRun}
          onSelectRun={(runId) => void handleSelectRun(runId)}
          onResumeCheckpoint={(runId, stepIdx) => void handleResumeCheckpoint(runId, stepIdx)}
          onRunDetailUpdated={(detail) => {
            setActiveRunDetail(detail);
            setSessionRuns((prev) =>
              prev.some((r) => r.id === detail.run.id)
                ? prev.map((r) => (r.id === detail.run.id ? detail.run : r))
                : [detail.run, ...prev]
            );
          }}
          onRefresh={() => void loadSessionRuns(sessionId, activeRunDetail?.run?.id)}
          onClose={() => setWorkspaceOpen(false)}
        />
      ) : null}
      </div>

      {/* Modal para Anexar / Selecionar Projeto do Workspace no Chat */}
      <ChatProjectModal
        isOpen={showProjectModal}
        onClose={() => setShowProjectModal(false)}
        availableProjects={availableProjects}
        activeProjectId={activeProjectId}
        onSelectProject={(pId) => setActiveProjectId(pId)}
        onProjectsReload={loadProjects}
      />

      {/* Modal de Projeto do Estúdio (Instruções + RAG) */}
      <StudioProjectModal
        isOpen={studioProjectModalOpen}
        project={editingStudioProject}
        availableModels={availableModels}
        onClose={() => setStudioProjectModalOpen(false)}
        onSaved={(savedProj) => {
          setRailRefreshTick((t) => t + 1);
          if (activeStudioProject?.id === savedProj.id || !editingStudioProject) {
            setActiveStudioProject(savedProj);
          }
        }}
        onDeleted={(deletedId) => {
          setRailRefreshTick((t) => t + 1);
          if (activeStudioProject?.id === deletedId) {
            setActiveStudioProject(null);
          }
        }}
      />

      {/* Modal de Biblioteca de Prompts Versionada */}
      <PromptLibraryModal
        isOpen={promptLibraryOpen}
        onClose={() => setPromptLibraryOpen(false)}
        onInsertPrompt={(rendered) => {
          setInput((prev) => (prev.trim() ? `${prev}\n${rendered}` : rendered));
        }}
      />
    </Page>
  );
};
