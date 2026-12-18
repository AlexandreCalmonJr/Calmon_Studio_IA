import { useCallback, useEffect, useState } from 'react';
import { Download, Monitor, Play, Share2, Terminal } from 'lucide-react';
import { fetchSystemHealth } from '../lib/system';
import {
  fetchProjectFile,
  fetchWorkspaceProjects,
  openProjectFolder,
  projectZipUrl,
  type WorkspaceProjectSummary,
} from '../lib/files';
import { FileEditor, languageFromPath, type OpenFile } from './FileEditor';
import { FileExplorer } from './FileExplorer';
import { IdeTabs } from './IdeTabs';
import { PreviewPanel, type RightTab } from './PreviewPanel';
import { Alert, Badge, Button, SelectInput } from './ui';

/**
 * Estúdio de Código: superfície única com explorador, abas, editor com gutter e
 * painel de Visualização/Console + terminal do sandbox, sobre dados reais.
 */
export function FilesPage() {
  const [projects, setProjects] = useState<WorkspaceProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>('preview');
  const [terminalFocus, setTerminalFocus] = useState(0);
  const [caret, setCaret] = useState({ line: 1, column: 1 });
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    setError(null);
    try {
      const list = await fetchWorkspaceProjects();
      setProjects(list);
      setProjectId((current) => current || list[0]?.id || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar os projetos.');
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    fetchSystemHealth()
      .then(() => setBackendOnline(true))
      .catch(() => setBackendOnline(false));
  }, []);

  const project = projects.find((item) => item.id === projectId);

  useEffect(() => {
    setOpenFiles([]);
    setActivePath(null);
  }, [projectId]);

  const patchFile = (path: string, patch: Partial<OpenFile>) => {
    setOpenFiles((prev) =>
      prev.map((file) => (file.path === path ? { ...file, ...patch } : file))
    );
  };

  const openFile = async (filePath: string) => {
    setActivePath(filePath);
    if (openFiles.some((file) => file.path === filePath)) return;
    setOpenFiles((prev) => [
      ...prev,
      { path: filePath, content: '', savedContent: '', loading: true },
    ]);
    try {
      const file = await fetchProjectFile(projectId, filePath);
      patchFile(filePath, {
        content: file.content,
        savedContent: file.content,
        loading: false,
        error: null,
      });
    } catch (err) {
      patchFile(filePath, {
        loading: false,
        error: err instanceof Error ? err.message : 'Falha ao ler o arquivo.',
      });
    }
  };

  const openNewFile = (filePath: string) => {
    setActivePath(filePath);
    if (openFiles.some((file) => file.path === filePath)) return;
    setOpenFiles((prev) => [
      ...prev,
      { path: filePath, content: '', savedContent: '', loading: false },
    ]);
  };

  const closeFile = (path: string) => {
    const next = openFiles.filter((file) => file.path !== path);
    setOpenFiles(next);
    if (activePath === path) setActivePath(next[next.length - 1]?.path ?? null);
  };

  const openFolder = async () => {
    if (!projectId) return;
    setError(null);
    setNotice(null);
    try {
      const result = await openProjectFolder(projectId);
      setNotice(result.message || result.path || 'Ação concluída pelo servidor.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao abrir a pasta.');
    }
  };

  const share = () => {
    if (!projectId) return;
    const absolute = new URL(projectZipUrl(projectId), window.location.origin).toString();
    navigator.clipboard?.writeText(absolute).catch(() => {});
    setNotice('URL do .zip do projeto copiada para a área de transferência.');
  };

  const activeFile = openFiles.find((file) => file.path === activePath) ?? null;
  const language = activeFile ? languageFromPath(activeFile.path) : 'Texto';
  const segments = activePath ? activePath.split('/') : [];

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-hidden flex flex-col">
      {/* Breadcrumb */}
      <div className="flex shrink-0 min-w-0 items-center gap-1.5 overflow-x-auto thin-scroll border-b border-[#EAE6DF] bg-[#F8F6F1] px-3 py-1.5 text-[12px] text-[#7A756C]">
        <div className="w-[180px] shrink-0">
          <SelectInput
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            disabled={loadingProjects || projects.length === 0}
            aria-label="Projeto"
            className="h-7 py-0 text-[11.5px]"
          >
            {projects.length === 0 ? <option value="">Nenhum projeto</option> : null}
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name || item.id}
              </option>
            ))}
          </SelectInput>
        </div>
        <span className="shrink-0 text-[#B8B2A6]">/</span>
        <span className="shrink-0 font-medium text-[#1E1D1B]">
          {project?.name || projectId || 'Sem projeto'}
        </span>
        {segments.map((segment, index) => (
          <span key={`${segment}-${index}`} className="flex shrink-0 items-center gap-1.5">
            <span className="text-[#B8B2A6]">/</span>
            <span className={index === segments.length - 1 ? 'font-medium text-[#1E1D1B]' : undefined}>
              {segment}
            </span>
          </span>
        ))}
      </div>

      {/* Tabs + ações */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#EAE6DF] bg-[#FAF8F4] px-2 py-1.5">
        <IdeTabs
          files={openFiles}
          activePath={activePath}
          onActivate={setActivePath}
          onClose={closeFile}
          onNewFile={openNewFile}
        />

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={backendOnline === null ? 'neutral' : backendOnline ? 'success' : 'danger'}>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                backendOnline ? 'bg-[#3A9B5C]' : 'bg-[#B4473A]'
              }`}
              aria-hidden="true"
            />
            Sandbox:{' '}
            {backendOnline === null
              ? 'verificando'
              : backendOnline
                ? `Rodando (${window.location.host})`
                : 'Offline'}
          </Badge>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setTerminalFocus((value) => value + 1)}
            icon={<Play size={12} aria-hidden="true" />}
          >
            Executar
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setTerminalFocus((value) => value + 1)}
            icon={<Terminal size={12} aria-hidden="true" />}
          >
            Terminal
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRightTab('console')}
            icon={<Monitor size={12} aria-hidden="true" />}
          >
            Console
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!projectId}
            onClick={share}
            icon={<Share2 size={12} aria-hidden="true" />}
          >
            Compartilhar
          </Button>
          {projectId ? (
            <a
              href={projectZipUrl(projectId)}
              download
              aria-label="Baixar o projeto em .zip"
              className="inline-flex h-8 items-center gap-1 rounded-xl px-2 text-[12px] text-[#4A4640] transition-colors hover:bg-[#EFECE5]/60"
            >
              <Download size={13} aria-hidden="true" />
              .zip
            </a>
          ) : null}
        </div>
      </div>

      {/* Avisos */}
      {error || notice ? (
        <div className="flex shrink-0 flex-col gap-2 px-3 pt-2">
          {error ? (
            <Alert tone="danger" title="Falha no Estúdio de Código">
              {error}
            </Alert>
          ) : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
        </div>
      ) : null}

      {/* Workspace contínuo */}
      <div className="min-h-0 flex-1 overflow-y-auto thin-scroll xl:overflow-hidden">
        <div className="grid min-h-full grid-cols-1 xl:h-full xl:grid-cols-[230px_minmax(0,1fr)_420px]">
          <div className="min-h-0 border-b border-[#EAE6DF] bg-white p-2 xl:overflow-y-auto xl:border-b-0 xl:border-r">
            <FileExplorer
              paths={project?.files ?? []}
              selectedPath={activePath ?? ''}
              openPaths={openFiles.map((file) => file.path)}
              onSelect={(path) => void openFile(path)}
              onNewFile={openNewFile}
              onOpenFolder={() => void openFolder()}
            />
          </div>

          <div className="flex min-h-0 min-w-0 border-b border-[#EAE6DF] xl:overflow-y-auto xl:border-b-0 xl:border-r">
            <FileEditor
              projectId={projectId}
              file={activeFile}
              onChange={(path, content) => patchFile(path, { content })}
              onSaved={(path, content) => {
                patchFile(path, { savedContent: content });
                void loadProjects();
              }}
              onCaretChange={setCaret}
            />
          </div>

          <div className="min-h-0 xl:overflow-y-auto">
            {projectId ? (
              <PreviewPanel
                projectId={projectId}
                tab={rightTab}
                onTabChange={setRightTab}
                terminalFocusSignal={terminalFocus}
              />
            ) : null}
          </div>
        </div>
      </div>

      {/* Barra de status global */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#EAE6DF] bg-[#F8F6F1] px-3 py-1 text-[10.5px] text-[#8C877E]">
        <span>UTF-8 · {language} · Espaços: 2</span>
        <span>
          Linha {caret.line}, Col {caret.column}
        </span>
      </div>
    </main>
  );
}
