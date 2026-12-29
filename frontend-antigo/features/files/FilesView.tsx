import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { Alert, Button, SearchField, Select } from '../../components/ui';
import { EmptyState, Grid, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import { CodeViewer } from '../../shared/common/CodeViewer';
import { fetchProjectFile, fetchWorkspaceProjects, openWorkspaceRoot } from '../../api';
import styles from './FilesView.module.css';

export interface FilesViewProps {
  onNavigate?: (tab: string) => void;
}

interface WorkspaceProjectSummary {
  id: string;
  name?: string;
  files?: string[];
}

function languageFromPath(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    css: 'css',
    html: 'html',
    md: 'markdown',
    py: 'python',
    rs: 'rust',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    sh: 'bash',
  };
  return map[extension] ?? 'plaintext';
}

/**
 * Agregador de Files: navega os arquivos dos projetos do Workspace, filtra,
 * pré-visualiza o conteúdo real e abre a pasta raiz. A leitura é a mesma
 * rota do ProjectWorkspaceView (`/workspace/projects/:id/file`).
 */
export const FilesView: React.FC<FilesViewProps> = ({ onNavigate }) => {
  const [projects, setProjects] = useState<WorkspaceProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [query, setQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState('');
  const [content, setContent] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    setError(null);
    try {
      const list = (await fetchWorkspaceProjects()) as WorkspaceProjectSummary[];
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

  const project = projects.find((item) => item.id === projectId);
  const files = useMemo(() => {
    const all = project?.files ?? [];
    const term = query.trim().toLowerCase();
    return term ? all.filter((path) => path.toLowerCase().includes(term)) : all;
  }, [project, query]);

  useEffect(() => {
    setSelectedPath('');
    setContent('');
  }, [projectId]);

  const openFile = useCallback(
    async (path: string) => {
      if (!projectId) return;
      setSelectedPath(path);
      setLoadingFile(true);
      setError(null);
      try {
        setContent(await fetchProjectFile(projectId, path));
      } catch (err) {
        setContent('');
        setError(err instanceof Error ? err.message : 'Falha ao ler o arquivo.');
      } finally {
        setLoadingFile(false);
      }
    },
    [projectId]
  );

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        icon={<FolderOpen size={18} aria-hidden />}
        title="Arquivos"
        subtitle="Arquivos reais dos projetos do Workspace: filtre, leia e abra a pasta raiz."
        actions={
          <>
            <Button type="button" variant="secondary" size="sm" onClick={() => void loadProjects()}>
              <RefreshCw size={14} aria-hidden /> Atualizar
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => void openWorkspaceRoot()}>
              Abrir pasta
            </Button>
            {onNavigate ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate('workspace')}>
                Projetos
              </Button>
            ) : null}
          </>
        }
      />

      {error ? (
        <Alert tone="danger" title="Falha ao carregar arquivos">
          {error}
        </Alert>
      ) : null}

      <Section panel title="Arquivos do projeto" subtitle="Fonte: projetos do Workspace e seus anexos.">
        <Toolbar label="Filtro de arquivos">
          <Select
            label="Projeto"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            disabled={loadingProjects || projects.length === 0}
            options={projects.map((item) => ({ value: item.id, label: item.name || item.id }))}
          />
          <SearchField
            aria-label="Filtrar arquivos"
            placeholder="Filtrar por caminho…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery('')}
          />
        </Toolbar>

        <Grid minItemWidth="panel" gap="lg" className={styles.split}>
          <div className={styles.fileList} role="listbox" aria-label="Arquivos do projeto">
            {files.length === 0 ? (
              <EmptyState
                compact
                title="Nenhum arquivo"
                description={
                  project
                    ? 'Este projeto não tem arquivos indexados ou o filtro não casou.'
                    : 'Selecione um projeto com arquivos.'
                }
              />
            ) : (
              files.map((path) => (
                <button
                  key={path}
                  type="button"
                  role="option"
                  aria-selected={path === selectedPath}
                  className={styles.fileItem}
                  onClick={() => void openFile(path)}
                >
                  {path}
                </button>
              ))
            )}
          </div>

          <div className={styles.preview} aria-live="polite">
            {loadingFile ? <p role="status">Carregando arquivo…</p> : null}
            {!loadingFile && selectedPath ? (
              <CodeViewer
                code={content}
                language={languageFromPath(selectedPath)}
                filename={selectedPath}
                maxHeight="520px"
              />
            ) : null}
            {!loadingFile && !selectedPath ? (
              <EmptyState
                compact
                title="Selecione um arquivo"
                description="A prévia mostra o conteúdo real lido do backend."
              />
            ) : null}
          </div>
        </Grid>
      </Section>
    </Page>
  );
};
