import { useState } from 'react';
import { ChevronDown, FolderPlus, PanelRightClose, Plus, Search } from 'lucide-react';
import { AgentItem, MY_AGENTS } from '../data/agents';

interface StudioDrawerProps {
  visible: boolean;
  onNewChat: () => void;
  onSelectAgent: (agent: AgentItem) => void;
  /** Recolhe a coluna de contexto (estado vive no App). */
  onCollapse?: () => void;
}

export function StudioDrawer({ visible, onNewChat, onSelectAgent, onCollapse }: StudioDrawerProps) {
  const [search, setSearch] = useState('');
  const [recentMode, setRecentMode] = useState<'Auto' | 'Recentes' | 'Fixados'>('Auto');

  if (!visible) return null;

  const filteredAgents = MY_AGENTS.filter((agent) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      agent.name.toLowerCase().includes(q) ||
      agent.role.toLowerCase().includes(q) ||
      agent.badge.toLowerCase().includes(q)
    );
  });

  return (
    <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-l border-[#EAE6DF] flex flex-col select-none">
      {/* Top Search & New Chat */}
      <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar conversas"
            className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>
        <button
          type="button"
          onClick={onNewChat}
          title="Novo Chat"
          className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4 stroke-[1.75]" />
        </button>
        {onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            title="Recolher coluna de contexto"
            aria-label="Recolher coluna de contexto"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4 stroke-[1.75]" />
          </button>
        ) : null}
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 overflow-y-auto thin-scroll px-3 pb-3">
        {/* Projetos do Estúdio */}
        <div className="pt-2 pb-3 border-b border-[#EAE6DF]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#1E1D1B]">
              Projetos do Estúdio
            </span>
            <button
              type="button"
              className="text-[11.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Novo</span>
            </button>
          </div>
          <p className="mt-1.5 text-[11.5px] leading-[1.4] text-[#8C877E]">
            Agrupe chats com instruções e documentos fixos.
          </p>
        </div>

        {/* Pastas */}
        <div className="py-3 border-b border-[#EAE6DF]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#1E1D1B]">Pastas</span>
            <button
              type="button"
              className="text-[11.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] flex items-center gap-1 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 stroke-[1.65]" />
              <span>Nova</span>
            </button>
          </div>
        </div>

        {/* Recentes */}
        <div className="pt-3 pb-1.5 flex items-center justify-between">
          <span className="text-[12px] font-semibold text-[#1E1D1B]">Recentes</span>
          <button
            type="button"
            onClick={() =>
              setRecentMode((prev) =>
                prev === 'Auto' ? 'Recentes' : prev === 'Recentes' ? 'Fixados' : 'Auto'
              )
            }
            className="text-[11.5px] text-[#6E6A63] hover:text-[#1E1D1B] flex items-center gap-1 cursor-pointer"
          >
            <span>{recentMode}</span>
            <ChevronDown className="w-3 h-3" />
          </button>
        </div>

        {/* Meus Agentes (21) */}
        <div className="mt-1.5">
          <div className="text-[11px] font-medium text-[#8C877E] mb-1.5">
            Meus Agentes ({MY_AGENTS.length})
          </div>
          <div className="flex flex-col">
            {filteredAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => onSelectAgent(agent)}
                className="w-full text-left py-2 px-1.5 -mx-1.5 rounded-xl hover:bg-[#EFECE5]/75 transition-colors flex items-start justify-between gap-2 group cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#1E1D1B] leading-snug truncate">
                    {agent.name}
                  </div>
                  <div className="text-[11px] text-[#7A756C] leading-snug truncate">
                    {agent.role}
                  </div>
                </div>
                <span className="text-[10.5px] text-[#8C877E] shrink-0 pt-0.5 font-normal">
                  {agent.badge}
                </span>
              </button>
            ))}
            {filteredAgents.length === 0 && (
              <div className="py-4 text-[11.5px] text-[#8C877E] text-center">
                Nenhum agente encontrado.
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
