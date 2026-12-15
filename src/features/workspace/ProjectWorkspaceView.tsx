import React, { useState, useEffect, useMemo } from 'react';
import {
  FolderGit2,
  RefreshCw,
  Search,
  FolderPlus,
  LayoutGrid,
  List,
  TableProperties,
  Folder,
  FileCode,
  Clock,
  Bot,
  Layers,
  ExternalLink,
  Trash2,
  MessageSquare,
  X,
} from 'lucide-react';
import { WebhooksModal } from './WebhooksModal';
import {
  fetchWorkspaceProjects,
  fetchProjectFile,
  deleteWorkspaceProject,
  openWorkspaceRoot,
} from '../../api';
import { ProjectCard } from './ProjectCard';
import { FileViewerModal } from './FileViewerModal';
import { ProjectMemoryModal } from './ProjectMemoryModal';
import { ImportFolderModal } from './ImportFolderModal';
import { notify } from '../../shared/common/Toast';
import { Alert, Button, IconButton, Segmented } from '../../components/ui';
import { DataTable, EmptyState, Grid, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import styles from './ProjectWorkspaceView.module.css';

interface ProjectWorkspaceViewProps {
  onSelectForChat?: (projectId: string) => void;
}

type ProjectCategory = 'all' | 'recent' | 'unorganized' | 'agents';
type ViewMode = 'rows' | 'grid' | 'table';

export const ProjectWorkspaceView: React.FC<ProjectWorkspaceViewProps> = ({ onSelectForChat }) => {
  const [projects, setProjects] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState('');
  const [activeCategory, setActiveCategory] = useState<ProjectCategory>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('rows');
  const [openingRoot, setOpeningRoot] = useState(false);

  const [fileModal, setFileModal] = useState<{
    projectId: string;
    filePath: string;
    content: string;
  } | null>(null);

  const [memoryProjectId, setMemoryProjectId] = useState<string | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showWebhooksModal, setShowWebhooksModal] = useState(false);

  const handleOpenRootFolder = async () => {
    setOpeningRoot(true);
    notify('Abrindo diretório geral de workspace no Explorer...', 'info');
    try {
      await openWorkspaceRoot();
      notify('Pasta geral do workspace aberta no computador.', 'success');
    } catch (e: any) {
      notify(`Erro ao abrir pasta no Explorer: ${e.message}`, 'error');
    } finally {
      setTimeout(() => setOpeningRoot(false), 800);
    }
  };

  const loadProjects = async () => {
    setLoading(true);
    try {
      const data = await fetchWorkspaceProjects();
      setProjects(data || []);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Falha ao listar projetos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProjects();
  }, []);

  const handleOpenFile = async (projectId: string, filePath: string) => {
    try {
      const content = await fetchProjectFile(projectId, filePath);
      setFileModal({ projectId, filePath, content });
    } catch (e: any) {
      notify(`Erro ao ler arquivo: ${e.message}`, 'error');
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    try {
      await deleteWorkspaceProject(projectId);
      setProjects((current) => current.filter((project) => project.id !== projectId));
      await loadProjects();
    } catch (e: any) {
      notify(`Erro ao excluir workspace: ${e.message}`, 'error');
      throw e;
    }
  };

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const q = searchFilter.toLowerCase();
      const matchesSearch =
        !q ||
        p.id.toLowerCase().includes(q) ||
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.description && p.description.toLowerCase().includes(q)) ||
        (p.project_type && p.project_type.toLowerCase().includes(q));

      if (!matchesSearch) return false;

      if (activeCategory === 'recent') {
        return true;
      }
      if (activeCategory === 'agents') {
        return (
          (p.name && p.name.toLowerCase().includes('agent')) ||
          (p.description && p.description.toLowerCase().includes('agent'))
        );
      }
      return true;
    });
  }, [projects, searchFilter, activeCategory]);

  const pageTitle =
    activeCategory === 'all'
      ? 'Workspace de Projetos'
      : activeCategory === 'recent'
      ? 'Workspaces Recentes'
      : activeCategory === 'unorganized'
      ? 'Arquivos Fora de Pastas'
      : 'Projetos de Agentes';

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        icon={<FolderGit2 size={18} aria-hidden="true" />}
        title={pageTitle}
        subtitle="Gerencie repositórios locais, abra projetos no editor ou vincule diretamente ao chat."
        meta={[
          `${projects.length} workspace(s) físicos`,
          filteredProjects.length !== projects.length
            ? `${filteredProjects.length} exibido(s)`
            : 'Diretório local sincronizado',
        ]}
        actions={
          <Toolbar label="Ações de workspaces" align="end">
            <Button
              type="button"
              onClick={handleOpenRootFolder}
              disabled={openingRoot}
              variant="ghost"
              size="sm"
              title="Abrir pasta geral de workspaces no Explorer"
            >
              <ExternalLink size={14} aria-hidden="true" />
              <span className={styles.actionLabel}>{openingRoot ? 'Abrindo…' : 'Explorer'}</span>
            </Button>

            <Button
              type="button"
              onClick={() => setShowWebhooksModal(true)}
              variant="ghost"
              size="sm"
              title="Webhooks de Notificação"
            >
              <Layers size={14} aria-hidden="true" />
              <span className={styles.actionLabel}>Webhooks</span>
            </Button>

            <Button type="button" onClick={() => setShowImportModal(true)} variant="primary" size="sm">
              <FolderPlus size={14} aria-hidden="true" />
              <span>Anexar Pasta</span>
            </Button>

            <IconButton
              type="button"
              onClick={loadProjects}
              disabled={loading}
              variant="secondary"
              size="xs"
              title="Atualizar workspaces"
              aria-label="Atualizar workspaces"
              icon={<RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />}
            />
          </Toolbar>
        }
      />

      <Toolbar label="Filtros de workspaces" align="between" className={styles.filters}>
        <div className={styles.search}>
          <Search size={14} aria-hidden="true" />
          <input
            type="text"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="Pesquisar workspace, stack ou caminho..."
            aria-label="Pesquisar workspace"
            className={styles.searchInput}
          />
          {searchFilter && (
            <IconButton
              type="button"
              onClick={() => setSearchFilter('')}
              variant="ghost"
              size="xs"
              aria-label="Limpar busca"
              icon={<X size={12} aria-hidden="true" />}
            />
          )}
        </div>

        <div className={styles.filterGroup}>
          <Segmented<ProjectCategory>
            aria-label="Categorias de workspace"
            value={activeCategory}
            onChange={setActiveCategory}
            options={[
              { id: 'all', label: 'Todos', icon: <Folder size={13} aria-hidden="true" /> },
              { id: 'recent', label: 'Recentes', icon: <Clock size={13} aria-hidden="true" /> },
              { id: 'unorganized', label: 'Avulsos', icon: <FileCode size={13} aria-hidden="true" /> },
              { id: 'agents', label: 'Agentes', icon: <Bot size={13} aria-hidden="true" /> },
            ]}
          />

          <div className={styles.tabs} role="group" aria-label="Modo de visualização">
            <button
              type="button"
              onClick={() => setViewMode('rows')}
              className={styles.tab}
              data-active={viewMode === 'rows'}
              title="Visualização em Linhas"
              aria-label="Visualização em Linhas"
              aria-pressed={viewMode === 'rows'}
            >
              <List size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={styles.tab}
              data-active={viewMode === 'grid'}
              title="Visualização em Grade"
              aria-label="Visualização em Grade"
              aria-pressed={viewMode === 'grid'}
            >
              <LayoutGrid size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={styles.tab}
              data-active={viewMode === 'table'}
              title="Visualização em Tabela"
              aria-label="Visualização em Tabela"
              aria-pressed={viewMode === 'table'}
            >
              <TableProperties size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </Toolbar>

      <Section aria-label="Lista de workspaces" aria-busy={loading} className={styles.listSection}>
        {loadError && (
          <Alert
            tone="danger"
            title="Não foi possível carregar os projetos"
            actions={
              <Button type="button" onClick={loadProjects} variant="ghost" size="xs">
                Tentar novamente
              </Button>
            }
          >
            {loadError}
          </Alert>
        )}

        {loading && projects.length === 0 && (
          <div className={styles.loadingRow} role="status">
            <RefreshCw size={14} className="spin" aria-hidden="true" />
            <span>Carregando workspaces…</span>
          </div>
        )}

        {filteredProjects.length === 0 && !loading && !loadError ? (
          <EmptyState
            icon={<FolderGit2 size={22} aria-hidden="true" />}
            title={searchFilter ? 'Nenhum workspace encontrado' : 'Nenhum projeto vinculado ainda'}
            description={
              searchFilter
                ? `Nenhum projeto corresponde à busca "${searchFilter}".`
                : 'Os projetos que você anexa do computador ou que os agentes geram aparecem listados aqui.'
            }
            actions={
              <Button
                type="button"
                onClick={() => (searchFilter ? setSearchFilter('') : setShowImportModal(true))}
                variant="primary"
                size="sm"
              >
                {searchFilter ? 'Limpar filtro' : 'Anexar pasta local'}
              </Button>
            }
          />
        ) : viewMode === 'rows' ? (
          <div className={styles.projectList}>
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                layoutMode="row"
                onOpenFile={handleOpenFile}
                onSelectForChat={onSelectForChat}
                onDeleteProject={handleDeleteProject}
                onOpenMemory={(projId) => setMemoryProjectId(projId)}
              />
            ))}
          </div>
        ) : viewMode === 'grid' ? (
          <Grid minItemWidth="wide" gap="md" className={styles.projectGrid}>
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                layoutMode="grid"
                onOpenFile={handleOpenFile}
                onSelectForChat={onSelectForChat}
                onDeleteProject={handleDeleteProject}
                onOpenMemory={(projId) => setMemoryProjectId(projId)}
              />
            ))}
          </Grid>
        ) : (
          <DataTable
            label="Workspaces vinculados"
            rows={filteredProjects}
            getRowKey={(project) => project.id}
            emptyMessage="Nenhum workspace para exibir."
            columns={[
              {
                key: 'name',
                header: 'Nome',
                render: (project) => (
                  <div className={styles.tableProject}>
                    <Folder size={15} aria-hidden="true" className={styles.tableProjectIcon} />
                    <span>{project.name || project.id}</span>
                  </div>
                ),
              },
              {
                key: 'tech',
                header: 'Tecnologia',
                render: (project) => (
                  <span className={styles.tableTech}>{project.project_type || 'Geral'}</span>
                ),
              },
              {
                key: 'path',
                header: 'Caminho Físico',
                render: (project) => (
                  <span className={styles.tablePath}>{project.path || `workspace/${project.id}`}</span>
                ),
              },
              {
                key: 'actions',
                header: 'Ações',
                align: 'end',
                render: (project) => (
                  <div className={styles.tableActions}>
                    {onSelectForChat && (
                      <IconButton
                        type="button"
                        onClick={() => onSelectForChat(project.id)}
                        variant="ghost"
                        size="xs"
                        title="Conversar com este workspace no chat"
                        aria-label="Conversar com este workspace no chat"
                        icon={<MessageSquare size={13} aria-hidden="true" />}
                      />
                    )}
                    <IconButton
                      type="button"
                      onClick={() => handleDeleteProject(project.id)}
                      variant="danger-ghost"
                      size="xs"
                      title="Remover workspace"
                      aria-label="Remover workspace"
                      icon={<Trash2 size={13} aria-hidden="true" />}
                    />
                  </div>
                ),
              },
            ]}
          />
        )}
      </Section>

      {fileModal && (
        <FileViewerModal
          isOpen={Boolean(fileModal)}
          projectId={fileModal.projectId}
          filePath={fileModal.filePath}
          content={fileModal.content}
          onClose={() => setFileModal(null)}
        />
      )}

      {memoryProjectId && (
        <ProjectMemoryModal
          isOpen={Boolean(memoryProjectId)}
          projectId={memoryProjectId}
          onClose={() => setMemoryProjectId(null)}
        />
      )}

      {showImportModal && (
        <ImportFolderModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onSuccess={loadProjects}
        />
      )}

      {showWebhooksModal && (
        <WebhooksModal isOpen={showWebhooksModal} onClose={() => setShowWebhooksModal(false)} />
      )}
    </Page>
  );
};
