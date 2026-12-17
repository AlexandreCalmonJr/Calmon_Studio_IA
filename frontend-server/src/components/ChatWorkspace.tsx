import { useRef, useState } from 'react';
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
  Users,
  X,
} from 'lucide-react';
import { AgentItem, MY_AGENTS, QUICK_COMMANDS, SUGGESTION_CARDS } from '../data/agents';
import { NavSectionId } from './SidebarNav';
import { OrbAvatar } from './OrbAvatar';

export interface ChatTab {
  id: string;
  title: string;
  messages: { id: string; role: 'user' | 'assistant'; content: string }[];
}

interface ChatWorkspaceProps {
  drawerVisible: boolean;
  onToggleDrawer: () => void;
  tabs: ChatTab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onCloseTab: (id: string) => void;
  onSendMessage: (tabId: string, content: string) => void;
  selectedAgentPrompt?: string | null;
  onClearSelectedAgentPrompt?: () => void;
  onNavigate?: (id: NavSectionId) => void;
}

const MODEL_MODES = ['Automático', 'Rápido', 'Raciocínio', 'Multi-agente'] as const;

export function ChatWorkspace({
  drawerVisible,
  onToggleDrawer,
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onSendMessage,
  selectedAgentPrompt,
  onClearSelectedAgentPrompt,
  onNavigate,
}: ChatWorkspaceProps) {
  const [input, setInput] = useState('');
  const [modelMode, setModelMode] = useState<(typeof MODEL_MODES)[number]>('Automático');
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showMentions, setShowMentions] = useState(false);
  const [showCommands, setShowCommands] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const effectiveInput =
    selectedAgentPrompt && !input ? selectedAgentPrompt : input;

  const handleInputChange = (val: string) => {
    if (selectedAgentPrompt && onClearSelectedAgentPrompt) {
      onClearSelectedAgentPrompt();
    }
    setInput(val);
  };

  const handleSend = () => {
    const trimmed = effectiveInput.trim();
    if (!trimmed || !activeTab) return;
    onSendMessage(activeTab.id, trimmed);
    setInput('');
    if (onClearSelectedAgentPrompt) onClearSelectedAgentPrompt();
    setShowMentions(false);
    setShowCommands(false);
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
              {modelMode} (Agente)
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

          <button
            type="button"
            title="Configurações do modelo"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[#EFECE5] text-[#6E6A63] transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 stroke-[1.7]" />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowModelMenu((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Sparkles className="w-3.5 h-3.5 stroke-[1.7] text-[#6E6A63]" />
              <span>{modelMode}</span>
              <ChevronDown className="w-3 h-3 text-[#7A756C]" />
            </button>
            {showModelMenu && (
              <div className="absolute left-0 mt-1.5 w-44 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-30">
                {MODEL_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setModelMode(mode);
                      setShowModelMenu(false);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                      modelMode === mode ? 'font-semibold text-[#1E1D1B]' : 'text-[#57534E]'
                    }`}
                  >
                    {mode}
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
          <div className="w-full max-w-[680px] flex-1 flex flex-col gap-4 pb-6">
            {activeTab.messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[#EFECE5] text-[#1E1D1B]'
                      : 'bg-white border border-[#E5E0D6] text-[#1E1D1B] shadow-[0_1px_4px_rgba(0,0,0,0.03)]'
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}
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
            <div className="w-full mt-7 relative">
              <div className="w-full rounded-2xl bg-white border border-[#E5E0D6] shadow-[0_2px_14px_rgba(30,29,27,0.04)] px-4 pt-3.5 pb-3 focus-within:border-[#CEC7B8] transition-colors">
                <textarea
                  ref={textareaRef}
                  rows={3}
                  value={effectiveInput}
                  onChange={(e) => handleInputChange(e.target.value)}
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
                      <span className="font-medium text-[#1E1D1B]">{modelMode}</span>
                      <span className="text-[#8C877E]">· Do agente</span>
                      <ChevronDown className="w-3 h-3 text-[#7A756C]" />
                    </button>
                  </div>

                  {/* Right Composer Controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title="Entrada de voz"
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[#6E6A63] hover:text-[#1E1D1B] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                    >
                      <Mic className="w-4 h-4 stroke-[1.7]" />
                    </button>
                    <button
                      type="button"
                      onClick={handleSend}
                      title="Enviar"
                      disabled={!effectiveInput.trim()}
                      className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                        effectiveInput.trim()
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
              {showMentions && (
                <div className="absolute left-0 bottom-full mb-2 w-72 max-h-60 overflow-y-auto thin-scroll rounded-xl bg-white border border-[#E5E0D6] shadow-lg p-1.5 z-30">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-[#8C877E]">
                    Chamar especialista
                  </div>
                  {MY_AGENTS.map((ag: AgentItem) => (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() =>
                        insertToken(
                          ag.badge.startsWith('@')
                            ? ag.badge
                            : `@${ag.name.toLowerCase()}`
                        )
                      }
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F5F0] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium text-[#1E1D1B] truncate">
                          {ag.name}
                        </div>
                        <div className="text-[11px] text-[#7A756C] truncate">
                          {ag.role}
                        </div>
                      </div>
                      <span className="text-[10.5px] text-[#8C877E] shrink-0">
                        {ag.badge}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* / Commands Popover */}
              {showCommands && (
                <div className="absolute left-24 bottom-full mb-2 w-64 rounded-xl bg-white border border-[#E5E0D6] shadow-lg p-1.5 z-30">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-[#8C877E]">
                    Comandos rápidos
                  </div>
                  {QUICK_COMMANDS.map((item) => (
                    <button
                      key={item.cmd}
                      type="button"
                      onClick={() => insertToken(item.cmd)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F5F0] cursor-pointer"
                    >
                      <div className="text-[12px] font-semibold text-[#1E1D1B]">
                        {item.cmd}
                      </div>
                      <div className="text-[11px] text-[#7A756C]">{item.desc}</div>
                    </button>
                  ))}
                </div>
              )}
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
