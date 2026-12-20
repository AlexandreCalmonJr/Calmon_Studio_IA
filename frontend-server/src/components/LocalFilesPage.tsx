import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode,
  FileImage,
  FileQuestion,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderOpen,
  HardDrive,
  Music,
  RefreshCw,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Alert, EmptyState, Spinner } from './ui';
import { formatBytes } from '../lib/storage';
import {
  MAX_PREVIEW_CHARS,
  buildFolderTree,
  countLines,
  countProjectFiles,
  fetchKnowledgeDocumentList,
  fetchProjectFileContent,
  fetchWorkspaceProjectList,
  fileExtension,
  fileKind,
  fileName,
  filterProjectFiles,
  formatDateTime,
  indexedFileNames,
  isBinaryPath,
  looksBinaryContent,
  previewExcerpt,
  projectZipUrl,
  ragStatusFor,
  requestOpenProjectFolder,
  sourceLabel,
  utf8Size,
  type FileFilterId,
  type FileKind,
  type FolderNode,
  type KnowledgeDocumentSummary,
  type RagStatus,
  type WorkspaceFileContent,
  type WorkspaceProject,
} from '../lib/localFiles';

const FILTERS: ReadonlyArray<{ id: FileFilterId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'documentos', label: 'Documentos' },
  { id: 'imagens', label: 'Imagens' },
  { id: 'codigo', label: 'Código' },
  { id: 'audio-video', label: 'Áudio & Vídeo' },
];

const KIND_ICON: Record<FileKind, LucideIcon> = {
  pdf: FileText,
  md: FileText,
  doc: FileText,
  csv: FileSpreadsheet,
  image: FileImage,
  video: Film,
  audio: Music,
  code: FileCode,
  other: FileQuestion,
};

const KIND_LABEL: Record<FileKind, string> = {
  pdf: 'PDF',
  md: 'Markdown',
  doc: 'Documento',
  csv: 'Planilha',
  image: 'Imagem',
  video: 'Vídeo',
  audio: 'Áudio',
  code: 'Código',
  other: 'Arquivo',
};

const compactButton =
  'flex h-7 items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50';

const iconButton =
  'flex h-5 w-5 items-center justify-center rounded-md text-[#8C877E] hover:bg-[#EFECE5] hover:text-[#1E1D1B]';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function RagBadge({ status }: { status: RagStatus }) {
  const tone =
    status === 'Indexado'
      ? 'bg-[#EAF3EC] text-[#3A7D52]'
      : status === 'Não indexado'
        ? 'bg-[#EFECE5] text-[#6E6A63]'
        : 'bg-[#FBF1DF] text-[#8A6A24]';
  return <span className={`rounded-full px-1.5 py-0.5 text-[9.5px] whitespace-nowrap ${tone}`}>{status}</span>;
}

interface FolderTreeItemProps {
  node: FolderNode;
  selectedFolder: string | null;
  expanded: Record<string, boolean>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}

function FolderTreeItem({ node, selectedFolder, expanded, onToggle, onSelect }: FolderTreeItemProps) {
  const open = expanded[node.path] === true;
  const active = selectedFolder === node.path;
  return (
    <div>
      <div className="flex items-center gap-0.5">
        {node.children.length > 0 ? (
          <button
            type="button"
            aria-label={`${open ? 'Recolher' : 'Expandir'} ${node.name}`}
            aria-expanded={open}
            onClick={() => onToggle(node.path)}
            className={iconButton}
          >
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        ) : (
          <span className="w-5" aria-hidden="true" />
        )}
        <button
          type="button"
          aria-pressed={active}
          onClick={() => onSelect(node.path)}
          className={`flex min-w-0 flex-1 items-center gap-1 rounded-lg py-1 pr-2 text-left text-[11.5px] ${
            active ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]' : 'text-[#4A4640] hover:bg-[#EFECE5]'
          }`}
        >
          <Folder className="h-3.5 w-3.5 shrink-0 text-[#8C877E]" aria-hidden="true" />
          <span className="truncate">{node.name}</span>
          <span className="ml-auto shrink-0 text-[10px] text-[#8C877E]">{node.count}</span>
        </button>
      </div>
      {open && node.children.length > 0 ? (
        <div className="ml-5">
          {node.children.map((child) => (
            <FolderTreeItem
              key={child.path}
              node={child}
              selectedFolder={selectedFolder}
              expanded={expanded}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Explorador de Arquivos real: projetos do workspace como pastas, arquivos do
 * projeto na tabela, filtros por extensão e inspetor com o conteúdo do backend.
 */
export function LocalFilesPage() {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeDocumentSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'success' | 'warning'; text: string } | null>(
    null
  );
  const [projectId, setProjectId] = useState('');
  const [filter, setFilter] = useState<FileFilterId>('todos');
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [content, setContent] = useState<WorkspaceFileContent | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [openingFolder, setOpeningFolder] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [projectsResult, knowledgeResult] = await Promise.allSettled([
      fetchWorkspaceProjectList(),
      fetchKnowledgeDocumentList(),
    ]);
    if (projectsResult.status === 'fulfilled') {
      const list = Array.isArray(projectsResult.value) ? projectsResult.value : [];
      setProjects(list);
      setProjectId((current) =>
        list.some((item) => item.id === current) ? current : list[0]?.id ?? ''
      );
    } else {
      setError(errorMessage(projectsResult.reason, 'Falha ao carregar os projetos do workspace.'));
    }
    setKnowledge(
      knowledgeResult.status === 'fulfilled' && Array.isArray(knowledgeResult.value)
        ? knowledgeResult.value
        : null
    );
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Troca de projeto: limpa pasta, arquivo e leitura pendente.
  useEffect(() => {
    setFolder(null);
    setExpanded({});
    setSelectedPath(null);
    setContent(null);
    setContentError(null);
    setContentLoading(false);
    requestRef.current += 1;
  }, [projectId]);

  const project = useMemo(
    () => projects.find((item) => item.id === projectId) ?? null,
    [projects, projectId]
  );
  const indexedNames = useMemo(
    () => (knowledge ? indexedFileNames(knowledge) : null),
    [knowledge]
  );
  const projectFiles = useMemo(
    () =>
      (Array.isArray(project?.files) ? project.files : []).filter(
        (file): file is string => typeof file === 'string'
      ),
    [project]
  );
  const folders = useMemo(() => buildFolderTree(projectFiles), [projectFiles]);
  const visibleFiles = useMemo(
    () => filterProjectFiles(projectFiles, { query, filter, folder }),
    [projectFiles, query, filter, folder]
  );
  const totalFiles = useMemo(
    () => projects.reduce((sum, item) => sum + countProjectFiles(item), 0),
    [projects]
  );

  const selected = useMemo(() => {
    if (!selectedPath) return null;
    return {
      path: selectedPath,
      name: fileName(selectedPath),
      kind: fileKind(selectedPath),
      rag: ragStatusFor(selectedPath, indexedNames),
    };
  }, [selectedPath, indexedNames]);
  const SelectedIcon = selected ? KIND_ICON[selected.kind] : FileText;

  const preview = useMemo(() => {
    if (!content) return null;
    if (looksBinaryContent(content.content)) {
      return { binary: true as const, text: '', truncated: false, lines: 0 };
    }
    const excerpt = previewExcerpt(content.content);
    return {
      binary: false as const,
      text: excerpt.text,
      truncated: excerpt.truncated,
      lines: countLines(content.content),
    };
  }, [content]);

  const openFile = useCallback(
    async (filePath: string) => {
      setSelectedPath(filePath);
      setInspectorOpen(true);
      setContent(null);
      setContentError(null);
      const seq = requestRef.current + 1;
      requestRef.current = seq;
      if (isBinaryPath(filePath)) {
        setContentLoading(false);
        return;
      }
      setContentLoading(true);
      try {
        const data = await fetchProjectFileContent(projectId, filePath);
        if (requestRef.current === seq) setContent(data);
      } catch (reason) {
        if (requestRef.current === seq) {
          setContentError(errorMessage(reason, 'Falha ao abrir o arquivo.'));
        }
      } finally {
        if (requestRef.current === seq) setContentLoading(false);
      }
    },
    [projectId]
  );

  const openFolderOnSystem = async () => {
    if (!project || openingFolder) return;
    setOpeningFolder(true);
    setError(null);
    setNotice(null);
    try {
      const result = await requestOpenProjectFolder(project.id);
      setNotice({
        tone: result.status === 'web_mode' ? 'info' : 'success',
        text: result.message || result.path || 'Ação concluída pelo servidor.',
      });
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao abrir a pasta no sistema.'));
    } finally {
      setOpeningFolder(false);
    }
  };

  const copyPath = async () => {
    if (!selected) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard indisponível.');
      await navigator.clipboard.writeText(selected.path);
      setNotice({ tone: 'success', text: 'Caminho do arquivo copiado.' });
    } catch {
      setNotice({ tone: 'warning', text: 'Não foi possível copiar o caminho neste navegador.' });
    }
  };

  const toggleFolder = (path: string) =>
    setExpanded((prev) => ({ ...prev, [path]: !prev[path] }));

  const selectProject = (id: string) => {
    if (id === projectId) return;
    setProjectId(id);
    setFolder(null);
    setExpanded({});
    setSelectedPath(null);
    setContent(null);
    setContentError(null);
    setContentLoading(false);
    requestRef.current += 1;
  };

  const selectFolder = (path: string) => {
    setFolder((current) => (current === path ? null : path));
    setExpanded((prev) => ({ ...prev, [path]: true }));
  };

  const clearFilters = () => {
    setQuery('');
    setFilter('todos');
    setFolder(null);
  };

  const metaRows: Array<[string, string]> = [];
  if (selected) {
    metaRows.push(['Projeto', project?.name || project?.id || '—']);
    if (project?.path) metaRows.push(['Pasta do projeto', project.path]);
    metaRows.push(['Caminho', selected.path]);
    metaRows.push([
      'Tipo',
      fileExtension(selected.path) ? `.${fileExtension(selected.path)}` : 'sem extensão',
    ]);
    metaRows.push([
      'Indexação RAG',
      selected.rag === 'Indexado'
        ? 'Indexado no Knowledge'
        : selected.rag === 'Não indexado'
          ? 'Não indexado'
          : 'Índice indisponível',
    ]);
    if (content?.source) metaRows.push(['Origem', sourceLabel(content.source)]);
    if (content) metaRows.push(['Tamanho do conteúdo', formatBytes(utf8Size(content.content))]);
    if (project?.updated_at) metaRows.push(['Projeto atualizado', formatDateTime(project.updated_at)]);
  }

  const declaredFileCount =
    typeof project?.file_count === 'number' && Number.isFinite(project.file_count)
      ? project.file_count
      : 0;

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0]">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-6 pb-2 pt-4">
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
                Navegue, gerencie e organize arquivos locais, documentos e dados indexados no disco.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={compactButton}
                onClick={() => void openFolderOnSystem()}
                disabled={!project || openingFolder}
              >
                {openingFolder ? (
                  <Spinner className="h-3 w-3" label="Abrindo pasta" />
                ) : (
                  <FolderOpen className="h-3 w-3" />
                )}
                Abrir Pasta
              </button>
              {project ? (
                <a className={compactButton} href={projectZipUrl(project.id)} download>
                  <Download className="h-3 w-3" /> Baixar .zip
                </a>
              ) : (
                <button type="button" className={compactButton} disabled>
                  <Download className="h-3 w-3" /> Baixar .zip
                </button>
              )}
              <button type="button" className={compactButton} onClick={() => void load()}>
                <RefreshCw className="h-3 w-3" /> Atualizar
              </button>
            </div>
          </div>

          {error || notice ? (
            <div className="mt-3 flex flex-col gap-2">
              {error ? (
                <Alert tone="danger" title="Falha no Explorador de Arquivos">
                  {error}
                </Alert>
              ) : null}
              {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
            </div>
          ) : null}
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 border-t border-[#EAE6DF] lg:grid-cols-[230px_minmax(0,1fr)_310px]">
          {/* Árvore de pastas = projetos do workspace */}
          <aside className="flex min-h-0 flex-col border-r border-[#EAE6DF] bg-[#FAF8F4]">
            <div className="flex items-center justify-between px-3 pb-1 pt-3 text-[11px] font-medium text-[#6E6A63]">
              LOCAIS &amp; PASTAS
              <button
                type="button"
                aria-label="Recarregar projetos e índice RAG"
                className={iconButton}
                onClick={() => void load()}
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2 thin-scroll">
              {loading ? (
                <p
                  role="status"
                  className="m-0 flex items-center gap-2 px-2 py-2 text-[11px] text-[#8C877E]"
                >
                  <Spinner className="h-3 w-3" label="Carregando projetos" /> Carregando projetos…
                </p>
              ) : projects.length === 0 ? (
                <p className="m-0 px-2 py-2 text-[11px] leading-relaxed text-[#8C877E]">
                  Nenhum projeto no workspace.
                </p>
              ) : (
                projects.map((item) => {
                  const active = item.id === projectId;
                  const count = countProjectFiles(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => selectProject(item.id)}
                      className={`flex items-start gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] ${
                        active
                          ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                          : 'text-[#4A4640] hover:bg-[#EFECE5]'
                      }`}
                    >
                      <Folder
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${active ? 'text-[#B5663F]' : 'text-[#8C877E]'}`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.name || item.id}</span>
                        <span className="block truncate text-[10px] font-normal text-[#8C877E]">
                          {item.path || 'sem caminho'} · {count} {count === 1 ? 'arquivo' : 'arquivos'}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}

              {project && folders.length > 0 ? (
                <>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#EAE6DF] pt-2 text-[11px] font-medium text-[#6E6A63]">
                    <span className="min-w-0 truncate">{project.name || project.id}/</span>
                    {folder ? (
                      <button
                        type="button"
                        aria-label="Limpar filtro de pasta"
                        className={iconButton}
                        onClick={() => setFolder(null)}
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  {folders.map((node) => (
                    <FolderTreeItem
                      key={node.path}
                      node={node}
                      selectedFolder={folder}
                      expanded={expanded}
                      onToggle={toggleFolder}
                      onSelect={selectFolder}
                    />
                  ))}
                </>
              ) : null}
            </div>

            <div className="border-t border-[#EAE6DF] px-3 py-2.5">
              <p className="m-0 flex items-center gap-1.5 text-[11px] font-medium text-[#4A4640]">
                <HardDrive className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                Workspace local
              </p>
              <p className="m-0 mt-1 text-[10.5px] text-[#8C877E]">
                {loading ? 'Carregando…' : `${projects.length} projetos · ${totalFiles} arquivos`}
              </p>
              <p className="m-0 text-[10.5px] text-[#8C877E]">
                {knowledge
                  ? `${knowledge.length} documentos no índice RAG`
                  : 'índice RAG indisponível'}
              </p>
            </div>
          </aside>

          {/* Lista de arquivos do projeto selecionado */}
          <section className="flex min-h-0 min-w-0 flex-col bg-[#FDFBF7]">
            <div className="flex flex-col gap-2 border-b border-[#EAE6DF] px-3 py-2.5">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Buscar arquivos do projeto"
                  placeholder="Buscar arquivos do projeto..."
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-8 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Limpar busca"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#8C877E] hover:bg-[#EFECE5] hover:text-[#1E1D1B]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="flex flex-wrap gap-1"
                  role="group"
                  aria-label="Filtrar arquivos por tipo"
                >
                  {FILTERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={filter === item.id}
                      onClick={() => setFilter(item.id)}
                      className={`rounded-lg px-2 py-0.5 text-[11px] ${
                        filter === item.id
                          ? 'border border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                          : 'border border-transparent text-[#6E6A63] hover:bg-[#EFECE5]/60'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <span className="text-[10.5px] text-[#8C877E]">
                  {project
                    ? `${visibleFiles.length} de ${projectFiles.length} arquivos`
                    : 'Sem projeto selecionado'}
                </span>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto thin-scroll">
              {loading ? (
                <div
                  role="status"
                  className="flex items-center justify-center gap-2 px-5 py-10 text-[12px] text-[#7A756C]"
                >
                  <Spinner label="Carregando workspace" /> Carregando workspace…
                </div>
              ) : !project ? (
                <div className="p-4">
                  <EmptyState
                    icon={<Folder size={26} aria-hidden="true" />}
                    title={
                      error
                        ? 'Não foi possível carregar o workspace'
                        : 'Nenhum projeto no workspace'
                    }
                    description={
                      error ?? 'Crie ou importe um projeto para navegar pelos arquivos locais.'
                    }
                    action={
                      <button type="button" className={compactButton} onClick={() => void load()}>
                        <RefreshCw className="h-3 w-3" /> Tentar novamente
                      </button>
                    }
                  />
                </div>
              ) : visibleFiles.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<FileQuestion size={26} aria-hidden="true" />}
                    title={
                      projectFiles.length === 0
                        ? 'Projeto sem arquivos listados'
                        : 'Nenhum arquivo encontrado'
                    }
                    description={
                      projectFiles.length === 0
                        ? declaredFileCount > 0
                          ? `O projeto declara ${declaredFileCount} arquivos, mas a API não devolveu a lista de caminhos.`
                          : 'Este projeto não tem arquivos listados no workspace.'
                        : 'Ajuste a busca, o tipo ou a pasta selecionada.'
                    }
                    action={
                      projectFiles.length === 0 ? undefined : (
                        <button type="button" className={compactButton} onClick={clearFilters}>
                          Limpar filtros
                        </button>
                      )
                    }
                  />
                </div>
              ) : (
                <table className="w-full min-w-[560px] border-collapse text-left">
                  <thead className="sticky top-0 bg-[#F6F3EC] text-[10.5px] font-medium text-[#6E6A63]">
                    <tr className="border-b border-[#EAE6DF]">
                      <th scope="col" className="px-3 py-2">Nome</th>
                      <th scope="col" className="px-3 py-2">Tamanho</th>
                      <th scope="col" className="px-3 py-2">Modificado</th>
                      <th scope="col" className="px-3 py-2">Status RAG</th>
                    </tr>
                  </thead>
                  <tbody className="text-[11.5px]">
                    {visibleFiles.map((filePath) => {
                      const kind = fileKind(filePath);
                      const Icon = KIND_ICON[kind];
                      const active = filePath === selectedPath;
                      const rag = ragStatusFor(filePath, indexedNames);
                      return (
                        <tr
                          key={filePath}
                          tabIndex={0}
                          aria-current={active ? 'true' : undefined}
                          onClick={() => void openFile(filePath)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              void openFile(filePath);
                            }
                          }}
                          className={`cursor-pointer border-b border-[#F0ECE3] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#B49A86] ${
                            active ? 'bg-[#F3EFE7]' : 'hover:bg-[#FAF8F4]'
                          }`}
                        >
                          <td className="px-3 py-2">
                            <span className="flex min-w-0 items-center gap-2 text-[#1E1D1B]">
                              <Icon
                                className="h-3.5 w-3.5 shrink-0 text-[#8C877E]"
                                aria-hidden="true"
                              />
                              <span className="min-w-0">
                                <span className="block truncate">{fileName(filePath)}</span>
                                <span className="block truncate text-[10px] text-[#9A948A]">
                                  {filePath}
                                </span>
                              </span>
                            </span>
                          </td>
                          <td
                            className="px-3 py-2 tabular-nums text-[#6E6A63]"
                            title="O endpoint do workspace não informa tamanho"
                          >
                            —
                          </td>
                          <td
                            className="px-3 py-2 text-[#6E6A63]"
                            title="O endpoint do workspace não informa data de modificação"
                          >
                            —
                          </td>
                          <td className="px-3 py-2">
                            <RagBadge status={rag} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {/* Inspetor do arquivo */}
          {inspectorOpen ? (
            <aside className="flex min-h-0 flex-col border-l border-[#EAE6DF] bg-white">
              <div className="flex items-center justify-between border-b border-[#EAE6DF] px-3 py-2">
                <span className="text-[10.5px] font-medium tracking-wide text-[#6E6A63]">
                  INSPETOR DE ARQUIVO
                </span>
                <button
                  type="button"
                  aria-label="Fechar inspetor"
                  onClick={() => setInspectorOpen(false)}
                  className="rounded-md p-1 text-[#8C877E] hover:bg-[#EFECE5]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {!selected ? (
                <div className="p-3">
                  <EmptyState
                    className="px-4 py-8"
                    icon={<FileText size={22} aria-hidden="true" />}
                    title="Nenhum arquivo selecionado"
                    description="Clique em um arquivo da tabela para ver o conteúdo real aqui."
                  />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 thin-scroll">
                  <div className="flex items-start gap-2">
                    <SelectedIcon
                      className="mt-0.5 h-6 w-6 shrink-0 text-[#8C877E]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p
                        className="m-0 truncate text-[12px] font-semibold text-[#1E1D1B]"
                        title={selected.path}
                      >
                        {selected.name}
                      </p>
                      <p className="m-0 text-[10.5px] text-[#8C877E]">
                        {KIND_LABEL[selected.kind]} • {project?.name || 'Workspace'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={compactButton}
                      onClick={() => void openFile(selected.path)}
                      disabled={contentLoading || isBinaryPath(selected.path)}
                    >
                      <RefreshCw className="h-3 w-3" /> Recarregar
                    </button>
                    <button type="button" className={compactButton} onClick={() => void copyPath()}>
                      <Copy className="h-3 w-3" /> Copiar Caminho
                    </button>
                  </div>

                  <dl className="m-0 flex flex-col gap-2 border-t border-[#EFECE5] pt-2.5 text-[11px]">
                    {metaRows.map(([label, value]) => (
                      <div key={label} className="flex items-start justify-between gap-3">
                        <dt className="shrink-0 text-[#8C877E]">{label}</dt>
                        <dd
                          className="m-0 min-w-0 truncate text-right text-[#4A4640]"
                          title={value}
                        >
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="rounded-xl border border-[#E5E0D6] bg-[#FDFBF7]">
                    <div className="flex items-center justify-between gap-2 border-b border-[#EFECE5] px-2.5 py-1.5">
                      <p className="m-0 text-[10.5px] font-medium text-[#6E6A63]">
                        Pré-visualização do conteúdo
                      </p>
                      {preview && !preview.binary ? (
                        <span className="text-[9.5px] text-[#8C877E]">{preview.lines} linhas</span>
                      ) : null}
                    </div>
                    <div className="max-h-[340px] overflow-auto p-2.5 thin-scroll">
                      {isBinaryPath(selected.path) ? (
                        <p className="m-0 text-[10.5px] leading-relaxed text-[#6E6A63]">
                          Arquivo binário ({fileExtension(selected.path) || 'sem extensão'}): sem
                          pré-visualização de texto. Use “Baixar .zip” para abrir o projeto no
                          sistema.
                        </p>
                      ) : contentLoading ? (
                        <div
                          role="status"
                          className="flex items-center gap-2 text-[10.5px] text-[#7A756C]"
                        >
                          <Spinner label="Carregando conteúdo" /> Carregando conteúdo…
                        </div>
                      ) : contentError ? (
                        <Alert tone="danger" title="Falha ao abrir o arquivo">
                          {contentError}
                          <button
                            type="button"
                            className="mt-1.5 block text-[10.5px] underline"
                            onClick={() => void openFile(selected.path)}
                          >
                            Tentar novamente
                          </button>
                        </Alert>
                      ) : preview?.binary ? (
                        <p className="m-0 text-[10.5px] leading-relaxed text-[#6E6A63]">
                          O conteúdo retornado parece binário e não é seguro exibir como texto.
                        </p>
                      ) : preview ? (
                        preview.text ? (
                          <>
                            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-[#3F3B36]">
                              {preview.text}
                            </pre>
                            {preview.truncated ? (
                              <p className="m-0 mt-2 text-[10px] text-[#8C877E]">
                                Prévia limitada a {MAX_PREVIEW_CHARS.toLocaleString('pt-BR')} de{' '}
                                {content?.content.length.toLocaleString('pt-BR')} caracteres
                                recebidos.
                              </p>
                            ) : null}
                            {content && content.content.length >= 200_000 ? (
                              <p className="m-0 mt-1 text-[10px] text-[#8C877E]">
                                O servidor limita a leitura a 200.000 caracteres por arquivo.
                              </p>
                            ) : null}
                          </>
                        ) : (
                          <p className="m-0 text-[10.5px] text-[#7A756C]">Arquivo vazio.</p>
                        )
                      ) : (
                        <p className="m-0 text-[10.5px] text-[#7A756C]">
                          Conteúdo ainda não carregado.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </aside>
          ) : null}
        </div>
      </div>
    </main>
  );
}
