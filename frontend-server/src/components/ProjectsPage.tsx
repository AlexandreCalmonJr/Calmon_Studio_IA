import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Archive,
  ChevronDown,
  Download,
  Eye,
  FileText,
  Filter,
  Folder,
  FolderOpen,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { Alert, Badge, Button, EmptyState, Field, Modal, Spinner, TextInput } from './ui';
import {
  PROJECT_TABS,
  PROJECT_TAB_EMPTY,
  deleteProject,
  fetchProjects,
  filterProjects,
  formatProjectDate,
  importProject,
  openProjectFolder,
  projectDateLabel,
  projectExportZipUrl,
  projectFileCount,
  projectHasFiles,
  projectMeta,
  projectPreviewUrl,
  projectTypes,
  type ProjectTab,
  type WorkspaceProject,
} from '../lib/projects';

type ViewMode = 'list' | 'grid';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const actionButton =
  'w-7 h-7 rounded-lg flex items-center justify-center text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#1E1D1B] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * Projetos reais do workspace (`/workspace/projects`): lista lateral, cards com
 * busca/filtros, importação de pasta, exclusão, abertura de pasta, preview e ZIP.
 */
export function ProjectsPage({
  autoCreateOpen = false,
  onAutoCreateConsumed,
}: {
  autoCreateOpen?: boolean;
  onAutoCreateConsumed?: () => void;
} = {}) {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<ProjectTab>('all');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceProject | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Vindo da Visão Geral ("Novo projeto"): abre o diálogo de importação uma vez.
  useEffect(() => {
    if (!autoCreateOpen) return;
    setCreateOpen(true);
    onAutoCreateConsumed?.();
  }, [autoCreateOpen, onAutoCreateConsumed]);

  const load = useCallback(async (selectId?: string) => {
    setLoading(true);
    try {
      const list = await fetchProjects();
      const safeList = Array.isArray(list) ? list : [];
      setProjects(safeList);
      setError(null);
      setSelectedId((prev) => {
        const wanted = selectId ?? prev;
        return wanted && safeList.some((project) => project.id === wanted) ? wanted : null;
      });
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar os projetos do workspace.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(
    () => filterProjects(projects, { search, tab, type: typeFilter }),
    [projects, search, tab, typeFilter]
  );
  const types = useMemo(() => projectTypes(projects), [projects]);

  // Um tipo filtrado pode deixar de existir após exclusões: volta para "todos".
  useEffect(() => {
    if (typeFilter !== 'ALL' && !types.includes(typeFilter)) setTypeFilter('ALL');
  }, [types, typeFilter]);
  const selected = projects.find((project) => project.id === selectedId) ?? null;
  const empty = PROJECT_TAB_EMPTY[tab];

  const handleImported = (created: WorkspaceProject) => {
    setCreateOpen(false);
    setNotice(`Projeto "${created.name}" importado.`);
    void load(created.id);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await deleteProject(deleteTarget.id);
      if (!result.deleted) throw new Error('O servidor não confirmou a exclusão do projeto.');
      setProjects((prev) => prev.filter((project) => project.id !== deleteTarget.id));
      setSelectedId((prev) => (prev === deleteTarget.id ? null : prev));
      setNotice(`Projeto "${deleteTarget.name}" removido do workspace.`);
      setDeleteTarget(null);
      setError(null);
    } catch (reason) {
      setDeleteTarget(null);
      setError(errorMessage(reason, 'Falha ao excluir o projeto.'));
    } finally {
      setDeleting(false);
    }
  };

  const handleOpenFolder = async (project: WorkspaceProject) => {
    setBusyId(project.id);
    try {
      const result = await openProjectFolder(project.id);
      const parts = [result.message, result.path ? `Caminho: ${result.path}` : ''].filter(Boolean);
      setNotice(parts.join(' ') || 'Solicitação enviada ao servidor.');
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, `Falha ao abrir a pasta de "${project.name}".`));
    } finally {
      setBusyId(null);
    }
  };

  const emptyTitle = error
    ? 'Não foi possível carregar os projetos'
    : projects.length === 0
      ? empty.title
      : 'Nenhum projeto encontrado';
  const emptyDescription = error
    ? 'Verifique a conexão com o backend e tente novamente.'
    : projects.length === 0
      ? empty.description
      : `Nenhum projeto corresponde à busca ou aos filtros atuais. ${empty.description}`;

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      <ProjectsDrawer
        projects={projects}
        visible={filtered}
        loading={loading}
        search={search}
        onSearch={setSearch}
        tab={tab}
        onTab={setTab}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onCreate={() => setCreateOpen(true)}
      />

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
              {selected ? (
                <>
                  <span className="mx-1">/</span>
                  <span className="text-[#57534E]">{selected.name}</span>
                </>
              ) : null}
            </div>
          </div>

          <ProjectsToolbar
            viewMode={viewMode}
            onViewMode={setViewMode}
            types={types}
            typeFilter={typeFilter}
            onTypeFilter={setTypeFilter}
            onCreate={() => setCreateOpen(true)}
          />

          {error ? (
            <Alert tone="danger" title="Não foi possível concluir a operação">
              {error}
            </Alert>
          ) : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}

          <ProjectSummaryPills projects={projects} />

          {/* Projects List / Grid */}
          {loading ? (
            <div
              role="status"
              className="px-5 py-10 flex items-center justify-center gap-2 text-[12px] text-[#7A756C]"
            >
              <Spinner label="Carregando projetos" />
              Carregando projetos…
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Folder size={26} aria-hidden="true" />}
              title={emptyTitle}
              description={emptyDescription}
              action={
                error ? (
                  <Button size="sm" onClick={() => void load()}>
                    Tentar novamente
                  </Button>
                ) : projects.length === 0 ? (
                  <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                    Novo projeto
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div
                className={
                  viewMode === 'list'
                    ? 'flex flex-col gap-3'
                    : 'grid grid-cols-1 md:grid-cols-2 gap-3'
                }
              >
                {filtered.map((project) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    selected={project.id === selectedId}
                    busy={busyId === project.id}
                    onSelect={() => setSelectedId(project.id)}
                    onOpenFolder={() => void handleOpenFolder(project)}
                    onDelete={() => setDeleteTarget(project)}
                  />
                ))}
              </div>
              <div className="text-[11.5px] text-[#8C877E] pb-4">
                Exibindo {filtered.length} de {projects.length} projetos
              </div>
            </>
          )}
        </div>
      </main>

      {createOpen ? (
        <ImportProjectDialog onClose={() => setCreateOpen(false)} onImported={handleImported} />
      ) : null}

      {deleteTarget ? (
        <DeleteProjectDialog
          project={deleteTarget}
          deleting={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDelete()}
        />
      ) : null}
    </div>
  );
}

function ProjectsDrawer({
  projects,
  visible,
  loading,
  search,
  onSearch,
  tab,
  onTab,
  selectedId,
  onSelect,
  onCreate,
}: {
  projects: WorkspaceProject[];
  visible: WorkspaceProject[];
  loading: boolean;
  search: string;
  onSearch: (value: string) => void;
  tab: ProjectTab;
  onTab: (tab: ProjectTab) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  return (
    <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
      {/* Search + Plus */}
      <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder="Buscar projetos..."
            aria-label="Buscar projetos"
            className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>
        <button
          type="button"
          title="Novo projeto"
          aria-label="Novo projeto"
          onClick={onCreate}
          className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4 stroke-[1.75]" />
        </button>
      </div>

      <div className="px-3 pt-1 pb-2 flex items-center justify-between">
        <span className="text-[13.5px] font-semibold text-[#1E1D1B]">Projetos</span>
        <button
          type="button"
          onClick={onCreate}
          className="text-[11.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] flex items-center gap-0.5 cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>Novo</span>
        </button>
      </div>

      {/* Segmented Tabs */}
      <div className="px-3 pb-3">
        <div className="grid grid-cols-3 bg-[#EFECE5]/80 p-0.5 rounded-xl border border-[#EAE6DF]">
          {PROJECT_TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => onTab(item.id)}
                className={`py-1 rounded-lg text-[11.5px] transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                    : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Projects List */}
      <div className="flex-1 overflow-y-auto thin-scroll px-3 pb-4 border-t border-[#EAE6DF] pt-3">
        <div className="text-[11px] font-medium text-[#8C877E] mb-2">Pastas</div>
        {loading ? (
          <div className="px-1 py-2 flex items-center gap-1.5 text-[11.5px] text-[#8C877E]">
            <Spinner label="Carregando projetos" />
            Carregando…
          </div>
        ) : visible.length === 0 ? (
          <p className="m-0 px-1 text-[11.5px] leading-relaxed text-[#8C877E]">
            {projects.length === 0 ? 'Nenhum projeto importado ainda.' : PROJECT_TAB_EMPTY[tab].title}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {visible.map((project) => {
              const isSelected = project.id === selectedId;
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => onSelect(project.id)}
                  aria-current={isSelected ? 'true' : undefined}
                  className={`w-full text-left px-2 py-2 -mx-1 rounded-xl transition-colors flex items-start gap-2.5 cursor-pointer ${
                    isSelected ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/75'
                  }`}
                >
                  <Folder
                    className="w-4 h-4 text-[#6E6A63] stroke-[1.65] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                      {project.name}
                    </div>
                    <div className="text-[11px] text-[#8C877E] leading-snug mt-0.5 truncate">
                      {projectMeta(project)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

function ProjectsToolbar({
  viewMode,
  onViewMode,
  types,
  typeFilter,
  onTypeFilter,
  onCreate,
}: {
  viewMode: ViewMode;
  onViewMode: (mode: ViewMode) => void;
  types: string[];
  typeFilter: string;
  onTypeFilter: (type: string) => void;
  onCreate: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const options = [
    { value: 'ALL', label: 'Todos os tipos' },
    ...types.map((type) => ({ value: type, label: type })),
  ];

  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <button
        type="button"
        onClick={onCreate}
        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
      >
        <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
        <span>Novo Projeto</span>
      </button>

      <div className="flex items-center gap-2">
        <div className="flex items-center bg-[#EFECE5]/75 border border-[#E5E0D6] rounded-xl p-0.5">
          {(
            [
              { mode: 'list', icon: List, label: 'Visualização em lista' },
              { mode: 'grid', icon: LayoutGrid, label: 'Visualização em grade' },
            ] as const
          ).map(({ mode, icon: Icon, label }) => (
            <button
              key={mode}
              type="button"
              onClick={() => onViewMode(mode)}
              title={label}
              aria-label={label}
              aria-pressed={viewMode === mode}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === mode
                  ? 'bg-white text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                  : 'text-[#6E6A63] hover:text-[#1E1D1B]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>

        {types.length > 0 ? (
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-expanded={menuOpen}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Filter className="w-3.5 h-3.5 text-[#6E6A63]" />
              <span>{typeFilter === 'ALL' ? 'Filtrar por tipo' : typeFilter}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-44 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-20">
                {options.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => {
                      onTypeFilter(option.value);
                      setMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                      typeFilter === option.value
                        ? 'font-semibold text-[#1E1D1B]'
                        : 'text-[#57534E]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ProjectSummaryPills({ projects }: { projects: WorkspaceProject[] }) {
  const withFiles = projects.filter(projectHasFiles).length;
  const fileTotal = projects.reduce((sum, project) => sum + projectFileCount(project), 0);
  const pills = [
    {
      icon: Folder,
      label: 'Total',
      value: `${projects.length} ${projects.length === 1 ? 'projeto' : 'projetos'}`,
    },
    { icon: FolderOpen, label: 'Com arquivos', value: String(withFiles) },
    { icon: Archive, label: 'Sem arquivos', value: String(projects.length - withFiles) },
    { icon: FileText, label: 'Arquivos', value: String(fileTotal) },
  ];

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {pills.map(({ icon: Icon, label, value }) => (
        <div
          key={label}
          className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-2.5 flex items-center gap-2.5 text-[12.5px]"
        >
          <Icon className="w-4 h-4 text-[#7A756C] stroke-[1.6]" aria-hidden="true" />
          <span className="text-[#6E6A63]">
            {label}: <strong className="font-semibold text-[#1E1D1B]">{value}</strong>
          </span>
        </div>
      ))}
    </div>
  );
}

function ProjectCard({
  project,
  selected,
  busy,
  onSelect,
  onOpenFolder,
  onDelete,
}: {
  project: WorkspaceProject;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
  onOpenFolder: () => void;
  onDelete: () => void;
}) {
  const count = projectFileCount(project);
  const dateLabel = projectDateLabel(project);
  return (
    <article
      className={`rounded-2xl bg-[#FDFBF7] border px-5 py-4 flex items-start justify-between gap-4 transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)] ${
        selected ? 'border-[#C9C2B6]' : 'border-[#EAE6DF] hover:border-[#D6CFC3]'
      }`}
    >
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className="block max-w-full text-left cursor-pointer"
        >
          <span className="block text-[14.5px] font-semibold text-[#1E1D1B] leading-snug truncate">
            {project.name}
          </span>
        </button>
        {project.path ? (
          <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
            <Folder className="w-3 h-3 shrink-0 stroke-[1.7]" aria-hidden="true" />
            <span className="truncate font-mono" title={project.path}>
              {project.path}
            </span>
          </div>
        ) : null}
        {project.description ? (
          <p className="m-0 mt-2 text-[12px] leading-snug text-[#57534E] line-clamp-2">
            {project.description}
          </p>
        ) : null}
        <div className="mt-2 flex items-center flex-wrap gap-2">
          {project.type ? <Badge>{project.type}</Badge> : null}
          {project.mode ? <Badge>{project.mode}</Badge> : null}
          <Badge>
            {count} {count === 1 ? 'arquivo' : 'arquivos'}
          </Badge>
          {dateLabel ? (
            <span
              className="text-[11.5px] text-[#7A756C]"
              title={formatProjectDate(project.updated_at ?? project.created_at)}
            >
              {dateLabel}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onOpenFolder}
          disabled={busy}
          aria-label={`Abrir pasta de ${project.name}`}
          title="Abrir pasta"
          className={actionButton}
        >
          {busy ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
        <a
          href={projectExportZipUrl(project.id)}
          download
          aria-label={`Baixar .zip de ${project.name}`}
          title="Baixar .zip"
          className={actionButton}
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
        </a>
        <button
          type="button"
          onClick={() => window.open(projectPreviewUrl(project.id), '_blank', 'noopener,noreferrer')}
          aria-label={`Pré-visualizar ${project.name}`}
          title="Pré-visualizar"
          className={actionButton}
        >
          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Excluir projeto ${project.name}`}
          title="Excluir projeto"
          className={`${actionButton} hover:text-[#B4473A]`}
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}

function ImportProjectDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (project: WorkspaceProject) => void;
}) {
  const [folderPath, setFolderPath] = useState('');
  const [name, setName] = useState('');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = folderPath.trim();
    if (!trimmed || importing) return;
    setImporting(true);
    setError(null);
    try {
      const created = await importProject(trimmed, name);
      onImported(created);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao importar a pasta.'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      title="Novo projeto"
      description="Importa uma pasta do workspace do backend para a lista de projetos."
      onClose={() => {
        if (!importing) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={importing}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="import-project-form"
            disabled={importing || !folderPath.trim()}
          >
            {importing ? 'Importando…' : 'Importar projeto'}
          </Button>
        </div>
      }
    >
      <form id="import-project-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível importar">
            {error}
          </Alert>
        ) : null}
        <Field
          label="Caminho relativo da pasta"
          htmlFor="project-folder-path"
          hint="Relativo ao diretório de trabalho do servidor (ex.: frontend-server/src)."
        >
          <TextInput
            id="project-folder-path"
            value={folderPath}
            onChange={(event) => setFolderPath(event.target.value)}
            placeholder="ex.: frontend-server/src"
            disabled={importing}
          />
        </Field>
        <Field
          label="Nome (opcional)"
          htmlFor="project-name"
          hint="Sem nome, o servidor usa o nome da pasta."
        >
          <TextInput
            id="project-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Nome exibido no workspace"
            disabled={importing}
          />
        </Field>
      </form>
    </Modal>
  );
}

function DeleteProjectDialog({
  project,
  deleting,
  onCancel,
  onConfirm,
}: {
  project: WorkspaceProject;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      title="Excluir projeto?"
      description={project.name}
      onClose={() => {
        if (!deleting) onCancel();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onCancel} disabled={deleting}>
            Cancelar
          </Button>
          <Button size="sm" variant="primary" onClick={onConfirm} disabled={deleting}>
            {deleting ? 'Excluindo…' : 'Excluir'}
          </Button>
        </div>
      }
    >
      <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
        O projeto sai do workspace do servidor e a memória associada a ele é descartada. Os
        arquivos em disco não são apagados. Esta ação não pode ser desfeita.
      </p>
    </Modal>
  );
}
