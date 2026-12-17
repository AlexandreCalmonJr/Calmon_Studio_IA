import { useState } from 'react';
import {
  BarChart2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Filter,
  Folder,
  LayoutGrid,
  List,
  Plus,
  Search,
  Users,
  Zap,
} from 'lucide-react';

type DrawerTab = 'Todos' | 'Ativos' | 'Arquivados';
type ViewMode = 'list' | 'grid';

interface FolderItem {
  id: string;
  name: string;
  meta?: string;
  icon: 'folder' | 'doc' | 'sheet' | 'chart';
}

interface ProjectCardItem {
  id: string;
  title: string;
  category: 'Marketing' | 'Produto' | 'Pesquisa' | 'Engenharia' | 'Segurança';
  status: 'Ativo' | 'Em revisão' | 'Planejado' | 'Concluído';
  subtitle: string;
  progress?: number;
  progressLabel?: string;
  avatars: { label: string; bg: string; text: string }[];
}

const DRAWER_FOLDERS: FolderItem[] = [
  { id: 'f1', name: 'Campanha Q1 2027', meta: '6 itens • Atualizado hoje', icon: 'folder' },
  { id: 'f2', name: 'Design System v2', meta: '12 itens • Atualizado há 2 dias', icon: 'folder' },
  { id: 'f3', name: 'Pesquisa de Mercado', meta: '4 itens', icon: 'folder' },
  { id: 'f4', name: 'Relatório Anual', meta: '8 itens', icon: 'doc' },
  { id: 'f5', name: 'Automação de Conteúdo', icon: 'sheet' },
  { id: 'f6', name: 'Análise de Dados', icon: 'chart' },
];

const PROJECTS_DATA: ProjectCardItem[] = [
  {
    id: 'p1',
    title: 'Campanha de Lançamento Q1',
    category: 'Marketing',
    status: 'Ativo',
    subtitle: 'Última edição: Há 1 hora por Maya',
    progress: 72,
    progressLabel: '72% concluído',
    avatars: [
      { label: 'M', bg: '#EFECE5', text: '#57534E' },
      { label: 'RE', bg: '#F3ECE4', text: '#6E5A4F' },
      { label: 'MA', bg: '#E8ECEF', text: '#4A5560' },
    ],
  },
  {
    id: 'p2',
    title: 'Design System 2027',
    category: 'Produto',
    status: 'Ativo',
    subtitle: 'Última edição: Ontem por Clara',
    progress: 45,
    progressLabel: '45%',
    avatars: [
      { label: 'CL', bg: '#EFE3DC', text: '#7A4E3A' },
      { label: 'C', bg: '#EAE6DF', text: '#57534E' },
      { label: 'VE', bg: '#E6EBF0', text: '#3F5568' },
    ],
  },
  {
    id: 'p3',
    title: 'Pesquisa de Usuário & Insights',
    category: 'Pesquisa',
    status: 'Em revisão',
    subtitle: 'Última edição: Há 3 dias por Atlas',
    progress: 92,
    progressLabel: '92% concluído',
    avatars: [
      { label: 'PA', bg: '#F2EBE5', text: '#6B584C' },
      { label: 'RS', bg: '#EAE6DF', text: '#57534E' },
      { label: 'AA', bg: '#E7ECE8', text: '#445C4B' },
    ],
  },
  {
    id: 'p4',
    title: 'Automação de Relatórios',
    category: 'Engenharia',
    status: 'Ativo',
    subtitle: 'Última edição: Há 4 dias por Dante',
    progress: 30,
    progressLabel: '30% concluído',
    avatars: [
      { label: 'DA', bg: '#E5EBF1', text: '#3D5368' },
      { label: 'OR', bg: '#EFECE5', text: '#57534E' },
      { label: 'VE', bg: '#EDE7E1', text: '#6A5344' },
    ],
  },
  {
    id: 'p5',
    title: 'Estratégia de Conteúdo',
    category: 'Marketing',
    status: 'Planejado',
    subtitle: 'Sem início',
    avatars: [],
  },
  {
    id: 'p6',
    title: 'Auditoria de Segurança',
    category: 'Segurança',
    status: 'Concluído',
    subtitle: '100% concluído',
    progress: 100,
    avatars: [{ label: 'SE', bg: '#EAE6DF', text: '#4A4640' }],
  },
];

const CATEGORY_STYLES: Record<ProjectCardItem['category'], string> = {
  Marketing: 'bg-[#EFE8F6] text-[#6B4E8E]',
  Produto: 'bg-[#E6EFF8] text-[#3B6998]',
  Pesquisa: 'bg-[#F9E8EA] text-[#9A4B56]',
  Engenharia: 'bg-[#E6EFF8] text-[#3B6998]',
  Segurança: 'bg-[#FBECE3] text-[#9E5A38]',
};

const STATUS_STYLES: Record<ProjectCardItem['status'], string> = {
  Ativo: 'bg-[#E7F4EC] text-[#2F7A4D]',
  'Em revisão': 'bg-[#FBF1DF] text-[#966824]',
  Planejado: 'bg-[#EFECE5] text-[#6E6A63]',
  Concluído: 'bg-[#E7F4EC] text-[#2F7A4D]',
};

export function ProjectsPage() {
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('Todos');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [statusFilter, setStatusFilter] = useState<string>('Todos');
  const [showFilterMenu, setShowFilterMenu] = useState(false);

  const filteredProjects = PROJECTS_DATA.filter((p) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      p.title.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.subtitle.toLowerCase().includes(q);

    const matchesDrawer =
      drawerTab === 'Todos'
        ? true
        : drawerTab === 'Ativos'
          ? p.status === 'Ativo' || p.status === 'Em revisão'
          : p.status === 'Concluído';

    const matchesDropdown =
      statusFilter === 'Todos' ? true : p.status === statusFilter;

    return matchesSearch && matchesDrawer && matchesDropdown;
  });

  const renderFolderIcon = (icon: FolderItem['icon']) => {
    const cls = 'w-4 h-4 text-[#6E6A63] stroke-[1.65] shrink-0 mt-0.5';
    switch (icon) {
      case 'folder':
        return <Folder className={cls} />;
      case 'doc':
        return <FileText className={cls} />;
      case 'sheet':
        return <FileSpreadsheet className={cls} />;
      case 'chart':
        return <BarChart2 className={cls} />;
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Projects Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
        {/* Search + Plus */}
        <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar projetos..."
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo projeto"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[1.75]" />
          </button>
        </div>

        <div className="px-3 pt-1 pb-2 flex items-center justify-between">
          <span className="text-[13.5px] font-semibold text-[#1E1D1B]">Projetos</span>
          <button
            type="button"
            className="text-[11.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] flex items-center gap-0.5 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Novo</span>
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-3 pb-3">
          <div className="grid grid-cols-3 bg-[#EFECE5]/80 p-0.5 rounded-xl border border-[#EAE6DF]">
            {(['Todos', 'Ativos', 'Arquivados'] as DrawerTab[]).map((tab) => {
              const active = drawerTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setDrawerTab(tab)}
                  className={`py-1 rounded-lg text-[11.5px] transition-all cursor-pointer ${
                    active
                      ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>

        {/* Pastas List */}
        <div className="flex-1 overflow-y-auto thin-scroll px-3 pb-4 border-t border-[#EAE6DF] pt-3">
          <div className="text-[11px] font-medium text-[#8C877E] mb-2">Pastas</div>
          <div className="flex flex-col gap-1">
            {DRAWER_FOLDERS.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className="w-full text-left px-2 py-2 -mx-1 rounded-xl hover:bg-[#EFECE5]/75 transition-colors flex items-start gap-2.5 cursor-pointer"
              >
                {renderFolderIcon(folder.icon)}
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                    {folder.name}
                  </div>
                  {folder.meta && (
                    <div className="text-[11px] text-[#8C877E] leading-snug mt-0.5 truncate">
                      {folder.meta}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
        <div className="px-7 py-5 max-w-[1220px] mx-auto flex flex-col gap-4">
          {/* Header */}
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Projetos
            </h1>
            <div className="text-[12px] text-[#8C877E] mt-0.5">
              Estúdio <span className="mx-1">/</span> Projetos
            </div>
          </div>

          {/* Action Bar */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <button
              type="button"
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Novo Projeto</span>
            </button>

            <div className="flex items-center gap-2">
              <div className="flex items-center bg-[#EFECE5]/75 border border-[#E5E0D6] rounded-xl p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title="Visualização em lista"
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-white text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  title="Visualização em grade"
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                    viewMode === 'grid'
                      ? 'bg-white text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowFilterMenu((v) => !v)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
                >
                  <Filter className="w-3.5 h-3.5 text-[#6E6A63]" />
                  <span>{statusFilter === 'Todos' ? 'Filtrar por' : statusFilter}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
                </button>
                {showFilterMenu && (
                  <div className="absolute right-0 mt-1.5 w-40 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-20">
                    {['Todos', 'Ativo', 'Em revisão', 'Planejado', 'Concluído'].map(
                      (st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            setStatusFilter(st);
                            setShowFilterMenu(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                            statusFilter === st
                              ? 'font-semibold text-[#1E1D1B]'
                              : 'text-[#57534E]'
                          }`}
                        >
                          {st}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 4 Summary Pills */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-2.5 flex items-center gap-2.5 text-[12.5px]">
              <Calendar className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />
              <span className="text-[#6E6A63]">
                Total: <strong className="font-semibold text-[#1E1D1B]">18 projetos</strong>
              </span>
            </div>
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-2.5 flex items-center gap-2.5 text-[12.5px]">
              <Zap className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />
              <span className="text-[#6E6A63]">
                Ativos: <strong className="font-semibold text-[#1E1D1B]">12</strong>
              </span>
            </div>
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-2.5 flex items-center gap-2.5 text-[12.5px]">
              <CheckCircle2 className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />
              <span className="text-[#6E6A63]">
                Concluídos: <strong className="font-semibold text-[#1E1D1B]">6</strong>
              </span>
            </div>
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-2.5 flex items-center gap-2.5 text-[12.5px]">
              <Users className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />
              <span className="text-[#6E6A63]">
                Membros: <strong className="font-semibold text-[#1E1D1B]">8</strong>
              </span>
            </div>
          </div>

          {/* Projects List / Grid */}
          <div
            className={
              viewMode === 'list'
                ? 'flex flex-col gap-3 pb-6'
                : 'grid grid-cols-1 md:grid-cols-2 gap-3 pb-6'
            }
          >
            {filteredProjects.map((project) => (
              <div
                key={project.id}
                className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] px-5 py-4 flex items-center justify-between gap-4 transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
              >
                <div className="min-w-0">
                  <h2 className="text-[14.5px] font-semibold text-[#1E1D1B] leading-snug truncate">
                    {project.title}
                  </h2>
                  <div className="mt-2 flex items-center flex-wrap gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${CATEGORY_STYLES[project.category]}`}
                    >
                      {project.category}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${STATUS_STYLES[project.status]}`}
                    >
                      {project.status}
                    </span>
                    <span className="text-[12px] text-[#7A756C]">
                      • {project.subtitle}
                    </span>
                  </div>
                </div>

                {/* Right Avatars + Progress */}
                <div className="flex flex-col items-end gap-2.5 shrink-0">
                  {project.avatars.length > 0 && (
                    <div className="flex items-center -space-x-1.5">
                      {project.avatars.map((av, idx) => (
                        <div
                          key={idx}
                          className="w-6 h-6 rounded-full border-2 border-[#FDFBF7] flex items-center justify-center text-[9.5px] font-semibold"
                          style={{ backgroundColor: av.bg, color: av.text }}
                        >
                          {av.label}
                        </div>
                      ))}
                    </div>
                  )}

                  {typeof project.progress === 'number' && (
                    <div className="flex items-center gap-2.5">
                      <div className="w-24 sm:w-28 h-1.5 rounded-full bg-[#EAE6DF] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#C4BEB2]"
                          style={{ width: `${project.progress}%` }}
                        />
                      </div>
                      {project.progressLabel && (
                        <span className="text-[11.5px] text-[#6E6A63] tabular-nums whitespace-nowrap">
                          {project.progressLabel}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
