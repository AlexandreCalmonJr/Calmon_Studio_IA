import {
  Activity,
  AppWindow,
  BarChart3,
  Bell,
  Blocks,
  BookMarked,
  BookOpen,
  Bot,
  Building2,
  CalendarClock,
  Columns2,
  Database,
  Folder,
  FolderOpen,
  GitBranch,
  GitFork,
  HelpCircle,
  History,
  Image as ImageIcon,
  Keyboard,
  LayoutGrid,
  ListChecks,
  Mic,
  Package,
  PanelLeft,
  Plug,
  Presentation,
  Puzzle,
  Radio,
  Settings,
  ShieldCheck,
  Sparkles,
  Video,
  Wrench,
} from 'lucide-react';
import { OrbAvatar } from './OrbAvatar';

export type NavSectionId =
  | 'modo-live'
  | 'ai-studio'
  | 'visao-geral'
  | 'projetos'
  | 'estudio-video'
  | 'estudio-apresentacoes'
  | 'integracoes-mcp'
  | 'files'
  | 'estudio-midias'
  | 'estudio-pacotes'
  | 'loja-unificada'
  | 'biblioteca-prompts'
  | 'modo-comparar'
  | 'workspace-artefatos'
  | 'tarefas'
  | 'executions'
  | 'fluxos'
  | 'relatorios-metricas'
  | 'agentes'
  | 'skills'
  | 'office'
  | 'conhecimento'
  | 'notificacoes-alertas'
  | 'gestor-ficheiros'
  | 'atalhos-comandos'
  | 'memoria-rag'
  | 'agendador-automacoes'
  | 'permissoes-privacidade'
  | 'editar-agente'
  | 'estudio-voz-audio'
  | 'git-repositorios'
  | 'backend-studio'
  | 'app-builder'
  | 'monitoramento'
  | 'approvals'
  | 'configuracoes'
  | 'ajuda-guias';

interface SidebarNavProps {
  activeNav: NavSectionId;
  onSelectNav: (id: NavSectionId) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

const WORK_ITEMS: { id: NavSectionId; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'visao-geral', label: 'Visão Geral', icon: LayoutGrid },
  { id: 'projetos', label: 'Projetos', icon: Folder },
  { id: 'files', label: 'Arquivos', icon: FolderOpen },
  { id: 'tarefas', label: 'Tarefas', icon: ListChecks },
  { id: 'executions', label: 'Execuções', icon: History },
  { id: 'fluxos', label: 'Fluxos', icon: GitFork },
  { id: 'relatorios-metricas', label: 'Relatórios & Métricas', icon: BarChart3 },
  { id: 'agendador-automacoes', label: 'Agendador & Automações', icon: CalendarClock },
];

const INTEL_ITEMS: { id: NavSectionId; label: string; icon: typeof Bot }[] = [
  { id: 'agentes', label: 'Agentes', icon: Bot },
  { id: 'skills', label: 'Skills', icon: Blocks },
  { id: 'office', label: 'Escritório', icon: Building2 },
  { id: 'conhecimento', label: 'Conhecimento', icon: BookOpen },
  { id: 'notificacoes-alertas', label: 'Notificações & Alertas', icon: Bell },
  { id: 'gestor-ficheiros', label: 'Gestor de Ficheiros', icon: FolderOpen },
  { id: 'memoria-rag', label: 'Memória & RAG', icon: Database },
  { id: 'monitoramento', label: 'Monitoramento', icon: Activity },
  { id: 'biblioteca-prompts', label: 'Biblioteca de Prompts', icon: BookMarked },
  { id: 'modo-comparar', label: 'Modo Comparar', icon: Columns2 },
];

const GOVERNANCE_ITEMS: { id: NavSectionId; label: string; icon: typeof Bot }[] = [
  { id: 'approvals', label: 'Aprovações', icon: ShieldCheck },
];

const STUDIO_ITEMS: { id: NavSectionId; label: string; icon: typeof ImageIcon }[] = [
  { id: 'estudio-midias', label: 'Estúdio de Mídias', icon: ImageIcon },
  { id: 'estudio-video', label: 'Estúdio de Vídeo', icon: Video },
  { id: 'estudio-apresentacoes', label: 'Estúdio de Apresentações', icon: Presentation },
  { id: 'integracoes-mcp', label: 'Integrações & MCP', icon: Plug },
  { id: 'atalhos-comandos', label: 'Atalhos & Comandos', icon: Keyboard },
  { id: 'permissoes-privacidade', label: 'Permissões & Privacidade', icon: ShieldCheck },
  { id: 'editar-agente', label: 'Editar Agente', icon: Bot },
  { id: 'estudio-voz-audio', label: 'Estúdio de Voz e Áudio', icon: Mic },
  { id: 'git-repositorios', label: 'Git & Repositórios', icon: GitBranch },
  { id: 'backend-studio', label: 'Backend Studio', icon: Wrench },
  { id: 'app-builder', label: 'Construtor de Apps', icon: AppWindow },
  { id: 'estudio-pacotes', label: 'Estúdio de Pacotes', icon: Package },
  { id: 'loja-unificada', label: 'Loja Unificada', icon: Puzzle },
];

export function SidebarNav({
  activeNav,
  onSelectNav,
  collapsed = false,
  onToggleCollapse,
}: SidebarNavProps) {
  if (collapsed) {
    return (
      <aside className="w-[54px] shrink-0 h-full bg-[#FAF8F4] border-r border-[#EAE6DF] flex flex-col items-center py-3 justify-between select-none">
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Expandir barra lateral"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6E6A63] hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectNav('modo-live')}
            title="Modo Live"
            className="w-9 h-9 rounded-xl flex items-center justify-center text-[#D98A6C] hover:bg-[#EFECE5]/60 transition-colors cursor-pointer"
          >
            <Radio className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectNav('ai-studio')}
            title="AI Studio"
            className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
              activeNav === 'ai-studio'
                ? 'bg-[#EFECE5] text-[#1E1D1B]'
                : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
            }`}
          >
            <Sparkles className="w-4 h-4" />
          </button>
        </div>
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectNav('configuracoes')}
            title="Configurações"
            className="w-9 h-9 rounded-xl flex items-center justify-center text-[#6E6A63] hover:bg-[#EFECE5]/60 transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
          <OrbAvatar size="sm" />
        </div>
      </aside>
    );
  }

  return (
    <aside className="w-[216px] shrink-0 h-full bg-[#FAF8F4] border-r border-[#EAE6DF] flex flex-col justify-between px-3 py-3 select-none">
      <div className="flex flex-col min-h-0 overflow-y-auto thin-scroll">
        {/* Brand Header */}
        <div className="flex items-center justify-between px-1.5 py-1 mb-3">
          <div className="flex items-center gap-2.5">
            <OrbAvatar size="xs" />
            <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#1E1D1B]">
              Calmon Studio
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Recolher barra lateral"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#7A756C] hover:text-[#1E1D1B] hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <PanelLeft className="w-4 h-4 stroke-[1.75]" />
          </button>
        </div>

        {/* Modo Live Shortcut */}
        <button
          type="button"
          onClick={() => onSelectNav('modo-live')}
          className="w-full mb-1.5 flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[12.5px] font-medium text-[#4A4640] hover:bg-[#EFECE5]/75 hover:text-[#1E1D1B] border border-[#EAE6DF] bg-[#FDFBF7] transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Radio className="w-3.5 h-3.5 stroke-[1.85] text-[#D98A6C]" />
            <span>Modo Live</span>
          </span>
          <span className="flex items-center gap-1 text-[10.5px] text-[#3A7D52] font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-[#3A9B5C]" />
            Live
          </span>
        </button>

        {/* AI Studio Primary Button */}
        <button
          type="button"
          onClick={() => onSelectNav('ai-studio')}
          className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
            activeNav === 'ai-studio'
              ? 'bg-[#EFECE5] text-[#1E1D1B]'
              : 'text-[#57534E] hover:bg-[#EFECE5]/60'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 stroke-[1.75] text-[#3B3834]" />
            <span>AI Studio</span>
          </span>
          {activeNav === 'ai-studio' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
          )}
        </button>

        {/* Trabalho */}
        <div className="mt-5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[#8C877E]">
            Trabalho
          </div>
          <nav className="flex flex-col gap-0.5">
            {WORK_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectNav(id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60 font-normal'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
                    <span>{label}</span>
                  </span>
                  {active && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Inteligência */}
        <div className="mt-5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[#8C877E]">
            Inteligência
          </div>
          <nav className="flex flex-col gap-0.5">
            {INTEL_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectNav(id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60 font-normal'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
                    <span>{label}</span>
                  </span>
                  {active && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Governança */}
        <div className="mt-5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[#8C877E]">
            Governança
          </div>
          <nav className="flex flex-col gap-0.5">
            {GOVERNANCE_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectNav(id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60 font-normal'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
                    <span>{label}</span>
                  </span>
                  {active && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Estúdios & Extensões */}
        <div className="mt-5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[#8C877E]">
            Estúdios &amp; Extensões
          </div>
          <nav className="flex flex-col gap-0.5">
            {STUDIO_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectNav(id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60 font-normal'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
                    <span>{label}</span>
                  </span>
                  {active && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      {/* Bottom Footer */}
      <div className="pt-2 flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => onSelectNav('configuracoes')}
          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
            activeNav === 'configuracoes'
              ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
              : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Settings className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
            <span>Configurações</span>
          </span>
          {activeNav === 'configuracoes' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectNav('ajuda-guias')}
          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
            activeNav === 'ajuda-guias'
              ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
              : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <HelpCircle className="w-4 h-4 stroke-[1.65] text-[#6E6A63]" />
            <span>Ajuda &amp; Guias</span>
          </span>
          {activeNav === 'ajuda-guias' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D98A6C]" />
          )}
        </button>

        <div className="rounded-xl border border-[#EAE6DF] bg-[#F5F2EC]/80 px-2.5 py-2 flex items-center gap-2.5">
          <OrbAvatar size="sm" />
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-[#1E1D1B] leading-tight truncate">
              Calmon IA Studio
            </div>
            <div className="text-[10.5px] text-[#8C877E] leading-tight mt-0.5 truncate">
              Sessão autenticada
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
