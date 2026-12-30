import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  Code2,
  Columns2,
  Compass,
  FileText,
  LayoutPanelLeft,
  Mic,
  PanelLeft,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import { QUICK_COMMANDS, SUGGESTION_CARDS } from '../data/agents';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import { readFileAsAttachment, type ChatAttachmentInput, type ChatSendOptions } from '../lib/chat';
import { artifactDownloadUrl } from '../lib/executions';
import { fetchModelsInventory } from '../lib/models';
import { fetchAgentPlaybooks, type AgentPlaybookSpec } from '../lib/playbooks';
import { fetchWorkspaceProjects, type WorkspaceProjectSummary } from '../lib/git';
import { NavSectionId } from './SidebarNav';
import { OrbAvatar } from './OrbAvatar';
import { MarkdownMessage } from './MarkdownMessage';
import { ArtifactPreview } from './ArtifactPreview';
import { AssistantTimersPanel } from './AssistantTimersPanel';

export interface ChatTab {
  id: string;
  title: string;
  messages: {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    /** Nomes dos anexos enviados junto da mensagem do usuário. */
    /** Anexos do usuário no turno (nomes). */
    attachments?: string[];
    /** Prévia visual dos anexos de imagem enviados. */
    attachmentPreviews?: Array<{ name: string; dataUrl: string }>;
    /** Agente que respondeu (evento `meta` do stream). */
    agent?: string;
    /** Artefatos persistidos no turno (evento `run_artifact`). */
    artifacts?: Array<{ id: string; title: string; runId: string }>;
    /** Payload rico do artefato (slides/seções/poster) no evento `done`. */
    artifactPayload?: Record<string, unknown> | null;
    /** Citações do RAG de projeto (evento `done`). */
    citations?: Array<{ index: number; title: string; excerpt?: string; sourceType?: string }>;
  }[];
}

interface ChatWorkspaceProps {
  drawerVisible: boolean;
  onToggleDrawer: () => void;
  tabs: ChatTab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onCloseTab: (id: string) => void;
  onSendMessage: (tabId: string, content: string, options?: ChatSendOptions) => void;
  streamingTabIds: string[];
  onStopStreaming: (tabId: string) => void;
  onRegenerate: (tabId: string) => void;
  selectedAgentPrompt?: string | null;
  onClearSelectedAgentPrompt?: () => void;
  onNavigate?: (id: NavSectionId) => void;
}

const MODEL_MENU_LIMIT = 12;

/** Popover de especialistas do backend, usado nos dois composers. */
function SpecialistsPopover({
  agents,
  onPick,
}: {
  agents: AgentSummary[];
  onPick: (token: string) => void;
}) {
  return (
    <div className="absolute left-0 bottom-full mb-2 w-72 max-h-60 overflow-y-auto thin-scroll rounded-xl bg-white border border-[#E5E0D6] shadow-lg p-1.5 z-30">
      <div className="px-2.5 py-1 text-[11px] font-medium text-[#8C877E]">Chamar especialista</div>
      {agents.length === 0 ? (
        <p className="m-0 px-2.5 py-1.5 text-[11.5px] text-[#8C877E]">
          Nenhum especialista carregado.
        </p>
      ) : (
        agents.map((agent) => (
          <button
            key={agent.role}
            type="button"
            onClick={() =>
              onPick(
                agent.handle?.startsWith('@')
                  ? agent.handle
                  : `@${(agent.proper_name || agent.name || agent.role)
                      .toLowerCase()
                      .replace(/\s+/g, '_')}`
              )
            }
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F5F0] flex items-center justify-between gap-2 cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[#1E1D1B] truncate">
                {agent.proper_name || agent.name || agent.role}
              </div>
              <div className="text-[11px] text-[#7A756C] truncate">
                {agent.mission || agent.category || 'Especialista'}
              </div>
            </div>
            <span className="text-[10.5px] text-[#8C877E] shrink-0">
              {agent.handle || agent.role}
            </span>
          </button>
        ))
      )}
    </div>
  );
}

/** Popover de atalhos de prompt (/) e playbooks do Maestro. */
function CommandsPopover({
  onPick,
  playbooks,
}: {
  onPick: (command: string) => void;
  playbooks: AgentPlaybookSpec[];
}) {
  return (
    <div className="absolute left-24 bottom-full mb-2 max-h-80 w-64 overflow-y-auto thin-scroll rounded-xl bg-white border border-[#E5E0D6] shadow-lg p-1.5 z-30">
      <div className="px-2.5 py-1 text-[11px] font-medium text-[#8C877E]">Comandos rápidos</div>
      {QUICK_COMMANDS.map((item) => (
        <button
          key={item.cmd}
          type="button"
          onClick={() => onPick(item.cmd)}
          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F5F0] cursor-pointer"
        >
          <div className="text-[12px] font-semibold text-[#1E1D1B]">{item.cmd}</div>
          <div className="text-[11px] text-[#7A756C]">{item.desc}</div>
        </button>
      ))}
      {playbooks.length > 0 && (
        <>
          <div className="mt-1 border-t border-[#EAE6DF] px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-[#8C877E]">
            Playbooks
          </div>
          {playbooks.map((playbook) => (
            <button
              key={playbook.id}
              type="button"
              onClick={() => onPick(`Use o playbook "${playbook.namePt}": `)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F5F0] cursor-pointer"
            >
              <div className="text-[12px] font-semibold text-[#1E1D1B]">{playbook.namePt}</div>
              <div className="truncate text-[11px] text-[#7A756C]">{playbook.methodologyPt}</div>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

export function ChatWorkspace({
  drawerVisible,
  onToggleDrawer,
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onSendMessage,
  streamingTabIds,
  onStopStreaming,
  onRegenerate,
  selectedAgentPrompt,
  onClearSelectedAgentPrompt,
  onNavigate,
}: ChatWorkspaceProps) {
  const [input, setInput] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showMentions, setShowMentions] = useState(false);
  const [showCommands, setShowCommands] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentInput[]>([]);
  const [backendAgents, setBackendAgents] = useState<AgentSummary[]>([]);
  const [playbooks, setPlaybooks] = useState<AgentPlaybookSpec[]>([]);
  const [projects, setProjects] = useState<WorkspaceProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [enableWebSearch, setEnableWebSearch] = useState(false);
  const [enableTools, setEnableTools] = useState(true);
  const [thinkingLevel, setThinkingLevel] = useState('AUTO');
  const [systemPromptOverride, setSystemPromptOverride] = useState('');
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Especialistas e playbooks reais do backend (mesma fonte do drawer).
  useEffect(() => {
    let cancelled = false;
    fetchAgents()
      .then((agents) => {
        if (!cancelled) setBackendAgents(agents);
      })
      .catch(() => undefined);
    fetchAgentPlaybooks()
      .then((items) => {
        if (!cancelled) setPlaybooks(items);
      })
      .catch(() => undefined);
    fetchWorkspaceProjects()
      .then((items) => {
        if (!cancelled) setProjects(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Modelos reais do backend para o seletor (local + nuvem, sem duplicatas).
  useEffect(() => {
    let cancelled = false;
    fetchModelsInventory()
      .then((inventory) => {
        if (cancelled) return;
        const names = [
          ...(inventory.local_models ?? []).map((model) => model.name),
          ...(inventory.online_models ?? []).map((model) => model.name),
        ].filter(Boolean);
        setAvailableModels(Array.from(new Set(names)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const isStreaming = activeTab ? streamingTabIds.includes(activeTab.id) : false;
  const lastAssistantId = activeTab
    ? [...activeTab.messages].reverse().find((message) => message.role === 'assistant')?.id
    : undefined;
  const effectiveInput =
    selectedAgentPrompt && !input ? selectedAgentPrompt : input;

  const handleInputChange = (val: string) => {
    if (selectedAgentPrompt && onClearSelectedAgentPrompt) {
      onClearSelectedAgentPrompt();
    }
    setInput(val);
  };

  /** Abre @ e / ao digitar (os botões só existem na tela inicial). */
  const handleComposerChange = (value: string) => {
    handleInputChange(value);
    if (/(^|\s)@([^\s@]*)$/.test(value)) {
      setShowMentions(true);
      setShowCommands(false);
    } else if (/(^|\s)\/([^\s/]*)$/.test(value)) {
      setShowCommands(true);
      setShowMentions(false);
    } else if (showMentions || showCommands) {
      setShowMentions(false);
      setShowCommands(false);
    }
  };

  // Popovers fecham ao clicar fora da própria raiz ou com Esc.
  useEffect(() => {
    if (!showMentions && !showCommands && !showModelMenu && !showSettingsMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const root = target?.closest('[data-popover-root]')?.getAttribute('data-popover-root') ?? null;
      if (root !== 'composer') {
        setShowMentions(false);
        setShowCommands(false);
      }
      if (root !== 'model') setShowModelMenu(false);
      if (root !== 'settings') setShowSettingsMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setShowMentions(false);
      setShowCommands(false);
      setShowModelMenu(false);
      setShowSettingsMenu(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showMentions, showCommands, showModelMenu, showSettingsMenu]);

  const canSend = Boolean(effectiveInput.trim() || pendingAttachments.length > 0);

  /** Lê até 6 arquivos no formato do backend (imagens/PDF em base64, texto direto). */
  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const room = Math.max(0, 6 - pendingAttachments.length);
    const next: ChatAttachmentInput[] = [];
    for (const file of Array.from(files).slice(0, room)) {
      try {
        next.push(await readFileAsAttachment(file));
      } catch {
        // arquivo ilegível: ignora em vez de quebrar o composer
      }
    }
    setPendingAttachments((prev) => [...prev, ...next].slice(0, 6));
  };

  const renderAttachmentChips = () =>
    pendingAttachments.length > 0 ? (
      <div className="flex flex-wrap gap-1.5 pb-2">
        {pendingAttachments.map((attachment, index) => {
          const isImage =
            Boolean(attachment.dataBase64) &&
            String(attachment.mimeType || '').startsWith('image/');
          return (
            <span
              key={`${attachment.name}-${index}`}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#E5E0D6] bg-[#F7F5F0] px-2 py-0.5 text-[10.5px] text-[#4A4640]"
            >
              {isImage ? (
                <img
                  src={`data:${attachment.mimeType};base64,${attachment.dataBase64}`}
                  alt={attachment.name}
                  className="h-5 w-5 rounded-full border border-[#E5E0D6] object-cover"
                />
              ) : null}
              <span className="truncate">{attachment.name}</span>
              <button
                type="button"
                onClick={() => setPendingAttachments((prev) => prev.filter((_, i) => i !== index))}
                aria-label={`Remover ${attachment.name}`}
                className="text-[#8C877E] hover:text-[#1E1D1B] cursor-pointer"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          );
        })}
      </div>
    ) : null;

  const handleSend = () => {
    const trimmed =
      effectiveInput.trim() ||
      (pendingAttachments.length > 0 ? 'Analise o(s) anexo(s) enviado(s).' : '');
    if (!trimmed || !activeTab) return;
    onSendMessage(activeTab.id, trimmed, {
      attachments: pendingAttachments,
      model: selectedModel || undefined,
      enableWebSearch,
      enableTools,
      projectId: selectedProjectId || undefined,
      sessionSettings: {
        thinking_level: thinkingLevel,
        ...(systemPromptOverride.trim()
          ? { system_prompt_override: systemPromptOverride.trim() }
          : {}),
      },
    });
    setPendingAttachments([]);
    setInput('');
    if (onClearSelectedAgentPrompt) onClearSelectedAgentPrompt();
    setShowMentions(false);
    setShowCommands(false);
    setShowModelMenu(false);
    setShowSettingsMenu(false);
  };

  const insertToken = (token: string) => {
    const base = effectiveInput;
    const next = base ? `${base.trimEnd()} ${token} ` : `${token} `;
    handleInputChange(next);
    setShowMentions(false);
    setShowCommands(false);
    textareaRef.current?.focus();
  };

  const renderCardIcon = (icon: (typeof SUGGESTION_CARDS)[number]['icon']) => {
    const cls = 'w-4 h-4 text-[#4A4640] stroke-[1.65] shrink-0';
    switch (icon) {
      case 'compass':
        return <Compass className={cls} />;
      case 'shield':
        return <ShieldCheck className={cls} />;
      case 'code':
        return <Code2 className={cls} />;
      case 'users':
        return <Users className={cls} />;
    }
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,.txt,.md,.csv,.json,.xml,.html,.css,.js,.ts"
        className="hidden"
        onChange={(event) => {
          void handleFiles(event.target.files);
          event.target.value = '';
        }}
      />
      {/* Top Header */}
      <header className="px-5 pt-3 pb-2.5 flex flex-col gap-2.5 shrink-0">
        {/* Title Row */}
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
              <h1 className="text-[14px] font-semibold text-[#1E1D1B] leading-tight">
                {activeTab?.title || 'Novo Chat'}
              </h1>
            </div>
            <div className="text-[11.5px] text-[#7A756C] mt-0.5 pl-3.5">
              {selectedModel || 'Automático'} (Agente)
            </div>
          </div>
        </div>

        {/* Toolbar Row */}
        <div className="flex items-center flex-wrap gap-1.5 text-[12px] text-[#4A4640]">
          <button
            type="button"
            onClick={() => onNavigate?.('modo-comparar')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <Columns2 className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
            <span>Comparar</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('biblioteca-prompts')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
            <span>Prompts</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('workspace-artefatos')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
            <span>Artefatos</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('workspace-artefatos')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <LayoutPanelLeft className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
            <span>Workspace</span>
          </button>
          <AssistantTimersPanel />

          <div className="relative" data-popover-root="settings">
            <button
              type="button"
              title="Configurações do modelo"
              onClick={() => setShowSettingsMenu((value) => !value)}
              aria-expanded={showSettingsMenu}
              className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[#EFECE5] text-[#6E6A63] transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 stroke-[1.7]" />
            </button>
            {showSettingsMenu && (
              <div className="absolute left-0 mt-1.5 w-56 rounded-xl bg-white border border-[#E5E0D6] shadow-lg p-1.5 z-30">
                <div className="px-2 py-1 text-[11px] font-medium text-[#8C877E]">
                  Opções do modelo
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enableWebSearch}
                  onClick={() => setEnableWebSearch((value) => !value)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[#1E1D1B] hover:bg-[#F7F5F0] cursor-pointer"
                >
                  <span>Busca na web</span>
                  <span className={`text-[10.5px] ${enableWebSearch ? 'text-[#3A7D52]' : 'text-[#8C877E]'}`}>
                    {enableWebSearch ? 'ligada' : 'desligada'}
                  </span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enableTools}
                  onClick={() => setEnableTools((value) => !value)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[#1E1D1B] hover:bg-[#F7F5F0] cursor-pointer"
                >
                  <span>Ferramentas nativas</span>
                  <span className={`text-[10.5px] ${enableTools ? 'text-[#3A7D52]' : 'text-[#8C877E]'}`}>
                    {enableTools ? 'ligadas' : 'desligadas'}
                  </span>
                </button>
                <label className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[#1E1D1B] hover:bg-[#F7F5F0]">
                  <span>Projeto</span>
                  <select
                    aria-label="Projeto da conversa"
                    value={selectedProjectId}
                    onChange={(event) => setSelectedProjectId(event.target.value)}
                    className="h-6 max-w-[110px] rounded-md border border-[#E5E0D6] bg-white px-1 text-[10.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  >
                    <option value="">Nenhum</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name || project.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[#1E1D1B] hover:bg-[#F7F5F0]">
                  <span>Raciocínio</span>
                  <select
                    aria-label="Nível de raciocínio"
                    value={thinkingLevel}
                    onChange={(event) => setThinkingLevel(event.target.value)}
                    className="h-6 rounded-md border border-[#E5E0D6] bg-white px-1 text-[10.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  >
                    <option value="AUTO">Automático</option>
                    <option value="LOW">Baixo</option>
                    <option value="MEDIUM">Médio</option>
                    <option value="HIGH">Alto</option>
                  </select>
                </label>
                <input
                  value={systemPromptOverride}
                  onChange={(event) => setSystemPromptOverride(event.target.value)}
                  aria-label="Instruções do sistema"
                  placeholder="Instruções do sistema (opcional)"
                  className="mt-1 h-7 w-full rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11px] text-[#1E1D1B] placeholder:text-[#B8B2A6] focus:border-[#C9C2B6] focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="relative" data-popover-root="model">
            <button
              type="button"
              onClick={() => setShowModelMenu((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Sparkles className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
              <span>{selectedModel || 'Automático'}</span>
              <ChevronDown className="w-3 h-3 text-[#7A756C]" />
            </button>
            {showModelMenu && (
              <div className="absolute left-0 mt-1.5 max-h-72 w-56 overflow-y-auto thin-scroll rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-30">
                {[{ value: '', label: 'Automático (roteamento do backend)' }, ...availableModels.map((model) => ({ value: model, label: model }))].slice(0, MODEL_MENU_LIMIT + 1).map((option) => (
                  <button
                    key={option.value || 'auto'}
                    type="button"
                    onClick={() => {
                      setSelectedModel(option.value);
                      setShowModelMenu(false);
                    }}
                    className={`w-full truncate text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                      selectedModel === option.value ? 'font-semibold text-[#1E1D1B]' : 'text-[#57534E]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Tab Strip */}
      <div className="border-y border-[#EAE6DF] px-3 py-1.5 flex items-center justify-between bg-[#F7F5F0] shrink-0">
        <div className="flex items-center gap-2 overflow-x-auto thin-scroll">
          <button
            type="button"
            onClick={onToggleDrawer}
            title={drawerVisible ? 'Ocultar painel de conversas' : 'Mostrar painel de conversas'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#6E6A63] hover:text-[#1E1D1B] hover:bg-[#EFECE5] transition-colors cursor-pointer shrink-0"
          >
            <PanelLeft className="w-4 h-4 stroke-[1.7]" />
          </button>

          <div className="flex items-center gap-1.5">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  onClick={() => onSelectTab(tab.id)}
                  className={`group flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] transition-all cursor-pointer select-none ${
                    isActive
                      ? 'bg-white border border-[#E5E0D6] text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                      : 'text-[#6E6A63] hover:bg-[#EFECE5]/70'
                  }`}
                >
                  <span className="truncate max-w-[140px]">{tab.title}</span>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tab.id);
                      }}
                      aria-label={`Fechar aba ${tab.title}`}
                      title={`Fechar aba ${tab.title}`}
                      className="opacity-0 group-hover:opacity-100 text-[#8C877E] hover:text-[#1E1D1B] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={onNewTab}
          title="Nova aba"
          className="w-7 h-7 rounded-lg flex items-center justify-center text-[#6E6A63] hover:text-[#1E1D1B] hover:bg-[#EFECE5] transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4 stroke-[1.7]" />
        </button>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto thin-scroll px-6 py-8 flex flex-col items-center">
        {activeTab && activeTab.messages.length > 0 ? (
          <div className="w-full max-w-[680px] flex-1 flex flex-col gap-4 pb-2">
            {activeTab.messages.map((msg) => (
              <div key={msg.id} className="group flex flex-col">
                <div className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed ${
                      msg.role === 'user'
                        ? 'whitespace-pre-wrap bg-[#EFECE5] text-[#1E1D1B]'
                        : 'bg-white border border-[#E5E0D6] text-[#1E1D1B] shadow-[0_1px_4px_rgba(0,0,0,0.03)]'
                    }`}
                  >
                    {msg.role === 'assistant' ? (
                      <>
                        {msg.agent && (
                          <p className="m-0 mb-1 text-[10px] uppercase tracking-[0.06em] text-[#8C877E]">
                            por {msg.agent}
                          </p>
                        )}
                        <MarkdownMessage content={msg.content} />
                        {msg.artifactPayload ? (
                          <ArtifactPreview payload={msg.artifactPayload} />
                        ) : null}
                        {msg.citations && msg.citations.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#EAE6DF] pt-2">
                            {msg.citations.map((citation) => (
                              <span
                                key={`${citation.index}-${citation.title}`}
                                title={citation.excerpt}
                                className="inline-flex items-center gap-1 rounded-full border border-[#E5E0D6] bg-[#FDFBF7] px-2 py-0.5 text-[10.5px] text-[#6E6A63]"
                              >
                                <span className="font-semibold text-[#B4765A]">
                                  [{citation.index}]
                                </span>
                                <span className="max-w-[140px] truncate">{citation.title}</span>
                              </span>
                            ))}
                          </div>
                        )}
                        {msg.artifacts && msg.artifacts.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#EAE6DF] pt-2">
                            {msg.artifacts.map((artifact) => (
                              <a
                                key={artifact.id}
                                href={artifactDownloadUrl(artifact.runId, artifact.id)}
                                download
                                className="inline-flex items-center gap-1 rounded-full border border-[#E5E0D6] bg-[#FDFBF7] px-2 py-0.5 text-[10.5px] text-[#4A4640] transition-colors hover:border-[#CFC9BD] hover:text-[#1E1D1B]"
                              >
                                <FileText className="h-2.5 w-2.5" /> {artifact.title}
                              </a>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {msg.attachmentPreviews && msg.attachmentPreviews.length > 0 && (
                          <div className="mb-1.5 flex flex-wrap gap-1.5">
                            {msg.attachmentPreviews.map((preview) => (
                              <img
                                key={preview.name}
                                src={preview.dataUrl}
                                alt={preview.name}
                                className="max-h-[160px] rounded-lg border border-[#E5E0D6] bg-white object-contain"
                              />
                            ))}
                          </div>
                        )}
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mb-1.5 flex flex-wrap gap-1">
                            {msg.attachments.map((name) => (
                              <span
                                key={name}
                                className="inline-flex items-center gap-1 rounded-full border border-[#E5E0D6] bg-white/70 px-1.5 py-0.5 text-[10px] text-[#6E6A63]"
                              >
                                <FileText className="h-2.5 w-2.5" /> {name}
                              </span>
                            ))}
                          </div>
                        )}
                        {msg.content}
                      </>
                    )}
                  </div>
                </div>
                {msg.role === 'assistant' && msg.id === lastAssistantId && !isStreaming && (
                  <button
                    type="button"
                    onClick={() => onRegenerate(activeTab.id)}
                    className="mt-1 self-start rounded-md px-1.5 py-0.5 text-[11px] text-[#8C877E] opacity-0 transition-opacity hover:bg-[#EFECE5] hover:text-[#1E1D1B] group-hover:opacity-100 cursor-pointer"
                  >
                    Tentar de novo
                  </button>
                )}
              </div>
            ))}

            {/* Composer da conversa: continua o chat sem precisar de nova aba */}
            <div className="sticky bottom-0 mt-1 w-full bg-[#F7F5F0] pt-2 relative" data-popover-root="composer">
              <div className="flex w-full flex-col rounded-2xl border border-[#E5E0D6] bg-white px-3.5 py-2.5 shadow-[0_2px_14px_rgba(30,29,27,0.04)] transition-colors focus-within:border-[#CEC7B8]">
                {renderAttachmentChips()}
                <div className="flex w-full items-end gap-2">
                  <button
                    type="button"
                    title="Anexar arquivo"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#E5E0D6] text-[#57534E] transition-colors hover:bg-[#F7F5F0] hover:text-[#1E1D1B] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 stroke-[1.75]" />
                  </button>
                  <textarea
                    rows={1}
                    value={input}
                    onChange={(e) => handleComposerChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder="Continue a conversa…"
                    aria-label="Continuar a conversa"
                    className="max-h-32 flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none"
                  />
                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={() => onStopStreaming(activeTab.id)}
                      title="Parar geração"
                      aria-label="Parar geração"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1E1D1B] text-white transition-colors hover:bg-[#33312D] cursor-pointer"
                    >
                      <Square className="h-3 w-3 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSend}
                      title="Enviar"
                      disabled={!canSend}
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${
                        canSend
                          ? 'bg-[#1E1D1B] text-white hover:bg-[#33312D] cursor-pointer'
                          : 'bg-[#ECE9E2] text-[#8C877E] cursor-default'
                      }`}
                    >
                      <ArrowUp className="w-3.5 h-3.5 stroke-[2]" />
                    </button>
                  )}
                </div>
              </div>
              {showMentions && <SpecialistsPopover agents={backendAgents} onPick={insertToken} />}
              {showCommands && <CommandsPopover onPick={insertToken} playbooks={playbooks} />}
            </div>
          </div>
        ) : (
          <div className="w-full max-w-[660px] my-auto flex flex-col items-center">
            {/* Hero Orb */}
            <OrbAvatar size="lg" className="mb-5" />

            {/* Greeting */}
            <h2 className="text-[29px] sm:text-[32px] font-medium tracking-[-0.02em] text-[#1E1D1B] text-center leading-tight">
              Como posso ajudar hoje?
            </h2>
            <p className="mt-2.5 text-[13.5px] text-[#6E6A63] text-center max-w-[560px]">
              Converse naturalmente, digite @ para chamar um especialista ou / para comandos rápidos.
            </p>

            {/* Chat Composer */}
            <div className="w-full mt-7 relative" data-popover-root="composer">
              <div className="w-full rounded-2xl bg-white border border-[#E5E0D6] shadow-[0_2px_14px_rgba(30,29,27,0.04)] px-4 pt-3.5 pb-3 focus-within:border-[#CEC7B8] transition-colors">
                {renderAttachmentChips()}
                <textarea
                  ref={textareaRef}
                  rows={3}
                  value={effectiveInput}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder="Pergunte ao Calmon IA, digite @ para chamar um especialista..."
                  className="w-full resize-none bg-transparent text-[13.5px] text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none leading-relaxed"
                />

                <div className="mt-2 pt-1 flex items-center justify-between gap-2">
                  {/* Left Composer Controls */}
                  <div className="flex items-center flex-wrap gap-1.5">
                    <button
                      type="button"
                      title="Anexar arquivo"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-7 h-7 rounded-full border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 stroke-[1.75]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setShowMentions((v) => !v);
                        setShowCommands(false);
                      }}
                      className="px-2 py-1 rounded-lg text-[12px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                    >
                      @ Especialista
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setShowCommands((v) => !v);
                        setShowMentions(false);
                      }}
                      className="px-2 py-1 rounded-lg text-[12px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                    >
                      / Comandos
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowModelMenu((v) => !v)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F7F5F0] border border-[#EAE6DF] text-[11.5px] text-[#4A4640] hover:border-[#D6D0C4] transition-colors cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3 text-[#6E6A63]" />
                      <span className="font-medium text-[#1E1D1B]">{selectedModel || 'Automático'}</span>
                      <span className="text-[#8C877E]">· Do agente</span>
                      <ChevronDown className="w-3 h-3 text-[#7A756C]" />
                    </button>
                  </div>

                  {/* Right Composer Controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title="Entrada de voz (abre o Modo Live)"
                      onClick={() => onNavigate?.('modo-live')}
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[#6E6A63] hover:text-[#1E1D1B] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                    >
                      <Mic className="w-4 h-4 stroke-[1.7]" />
                    </button>
                    <button
                      type="button"
                      onClick={handleSend}
                      title="Enviar"
                      disabled={!canSend}
                      className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                        canSend
                          ? 'bg-[#1E1D1B] text-white hover:bg-[#33312D]'
                          : 'bg-[#ECE9E2] text-[#8C877E] cursor-default'
                      }`}
                    >
                      <ArrowUp className="w-3.5 h-3.5 stroke-[2]" />
                    </button>
                  </div>
                </div>
              </div>

              {/* @ Specialist Popover */}
              {showMentions && <SpecialistsPopover agents={backendAgents} onPick={insertToken} />}

              {/* / Commands Popover */}
              {showCommands && <CommandsPopover onPick={insertToken} playbooks={playbooks} />}
            </div>

            {/* 2x2 Suggestion Cards */}
            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
              {SUGGESTION_CARDS.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => handleInputChange(card.prompt)}
                  className="group rounded-2xl bg-white/85 hover:bg-white border border-[#EAE6DF] hover:border-[#D6CFC3] p-4 text-left transition-all cursor-pointer shadow-[0_1px_3px_rgba(30,29,27,0.02)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {renderCardIcon(card.icon)}
                      <span className="text-[13px] font-semibold text-[#1E1D1B] truncate">
                        {card.title}
                      </span>
                    </div>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[#8C877E] group-hover:text-[#1E1D1B] shrink-0 transition-colors" />
                  </div>
                  <p className="mt-2 text-[11.5px] leading-[1.45] text-[#7A756C]">
                    {card.description}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
