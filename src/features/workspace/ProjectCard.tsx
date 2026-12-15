import React, { useState } from 'react';
import {
  Smartphone,
  Globe,
  Trash2,
  Terminal,
  Coffee,
  Code2,
  Zap,
  Layers,
  Copy,
  Check,
  MessageSquare,
  FolderOpen,
  Settings,
  BookOpen,
} from 'lucide-react';
import {
  openWorkspaceFolder,
  openProjectInCode,
  getProjectPreviewUrl,
  rollbackWorkspaceProject,
  getProjectExportZipUrl,
  dockerizeWorkspaceProject,
} from '../../api';
import { notify } from '../../shared/common/Toast';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { ProjectActionsModal } from './ProjectActionsModal';
import { humanizeLabel } from '../../types';
import { Button, IconButton } from '../../components/ui';
import styles from './ProjectCard.module.css';

interface ProjectCardProps {
  project: {
    id: string;
    name: string;
    description?: string;
    path?: string;
    root_path?: string;
    files: string[];
    project_type?: string;
    updated_at?: string;
    size_formatted?: string;
    has_web_preview?: boolean;
  };
  onOpenFile?: (projectId: string, filePath: string) => void;
  onDeleteProject?: (projectId: string) => Promise<void> | void;
  onSelectForChat?: (projectId: string) => void;
  onOpenMemory?: (projectId: string) => void;
  layoutMode?: 'row' | 'grid';
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  onOpenFile: _onOpenFile,
  onDeleteProject,
  onSelectForChat,
  onOpenMemory,
  layoutMode = 'row',
}) => {
  const [openingFolder, setOpeningFolder] = useState(false);
  const [openingCode, setOpeningCode] = useState(false);
  const [folderOpened, setFolderOpened] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [dockerizing, setDockerizing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [showActionsModal, setShowActionsModal] = useState(false);

  const fullPath = project.path || project.root_path || `workspace/${project.id}`;
  const pType = (project.project_type || '').toLowerCase();
  const fNames = (project.files || []).map((f) => f.toLowerCase());

  let techLabel = 'Web Application';
  let TechIcon = Globe;

  if (pType === 'python' || fNames.some((f) => f.endsWith('.py') || f.includes('requirements.txt'))) {
    techLabel = 'Python (FastAPI)';
    TechIcon = Terminal;
  } else if (pType === 'java' || fNames.some((f) => f.includes('pom.xml') || f.endsWith('.java'))) {
    techLabel = 'Java (Maven)';
    TechIcon = Coffee;
  } else if (pType === 'csharp' || fNames.some((f) => f.endsWith('.csproj') || f.endsWith('.cs'))) {
    techLabel = '.NET / C#';
    TechIcon = Code2;
  } else if (pType === 'go' || fNames.some((f) => f.includes('go.mod') || f.endsWith('.go'))) {
    techLabel = 'Go';
    TechIcon = Zap;
  } else if (pType === 'kotlin' || fNames.some((f) => f.endsWith('.kt') || f.includes('gradle.kts'))) {
    techLabel = 'Kotlin (Gradle)';
    TechIcon = Layers;
  } else if (pType === 'flutter' || fNames.some((f) => f.includes('main.dart') || f.includes('pubspec.yaml'))) {
    techLabel = 'Flutter Mobile';
    TechIcon = Smartphone;
  }

  const handleOpenFolder = async () => {
    setOpeningFolder(true);
    notify(`Abrindo pasta de '${project.name || project.id}' no Explorer...`, 'info');
    try {
      const res = await openWorkspaceFolder(project.id);
      setFolderOpened(true);
      notify(`Pasta aberta no Explorer: ${res?.path || fullPath}`, 'success');
      setTimeout(() => setFolderOpened(false), 3000);
    } catch (e: any) {
      navigator.clipboard.writeText(fullPath);
      notify(`Não foi possível abrir a pasta no Explorer: ${e.message} (Caminho copiado)`, 'warning');
    } finally {
      setTimeout(() => setOpeningFolder(false), 600);
    }
  };

  const handleOpenCode = async () => {
    setOpeningCode(true);
    notify(`Abrindo projeto '${project.name || project.id}' no Visual Studio Code...`, 'info');
    try {
      await openProjectInCode(project.id);
      notify('Projeto aberto no VS Code.', 'success');
    } catch (e: any) {
      navigator.clipboard.writeText(fullPath);
      notify(`Aviso do VS Code: ${e.message} (Caminho copiado)`, 'warning');
    } finally {
      setTimeout(() => setOpeningCode(false), 800);
    }
  };

  const handleDockerize = async () => {
    setDockerizing(true);
    try {
      const res = await dockerizeWorkspaceProject(project.id);
      notify(res.message || 'Projeto dockerizado com sucesso. Dockerfile criado.', 'success');
    } catch (err: any) {
      notify(`Erro ao dockerizar projeto: ${err.message}`, 'error');
    } finally {
      setDockerizing(false);
    }
  };

  const handleRollback = async () => {
    setRollingBack(true);
    notify(`Desfazendo última alteração em '${project.name || project.id}' via Git...`, 'info');
    try {
      const res = await rollbackWorkspaceProject(project.id);
      if (res.status === 'cannot_rollback') {
        notify(res.message || 'Projeto no commit inicial. Sem alterações anteriores para reverter.', 'info');
      } else {
        notify(res.message || 'Última alteração desfeita no Git.', 'success');
      }
    } catch (e: any) {
      notify(`Erro ao desfazer alteração: ${e.message}`, 'error');
    } finally {
      setTimeout(() => setRollingBack(false), 600);
    }
  };

  const handleCopyPath = () => {
    navigator.clipboard.writeText(fullPath);
    setCopiedPath(true);
    notify(`Caminho local copiado: ${fullPath}`, 'info');
    setTimeout(() => setCopiedPath(false), 2000);
  };

  const confirmDeleteAction = async () => {
    setDeleting(true);
    setShowConfirmDelete(false);
    try {
      await onDeleteProject?.(project.id);
    } catch {
      setDeleting(false);
    }
  };

  const modals = (
    <>
      {showActionsModal && (
        <ProjectActionsModal
          isOpen={showActionsModal}
          onClose={() => setShowActionsModal(false)}
          project={project}
          fullPath={fullPath}
          openingFolder={openingFolder}
          openingCode={openingCode}
          rollingBack={rollingBack}
          dockerizing={dockerizing}
          folderOpened={folderOpened}
          copiedPath={copiedPath}
          onOpenFolder={handleOpenFolder}
          onOpenCode={handleOpenCode}
          onRollback={handleRollback}
          onDockerize={handleDockerize}
          onCopyPath={handleCopyPath}
          onConfirmDelete={() => setShowConfirmDelete(true)}
          onSelectForChat={onSelectForChat}
          getProjectExportZipUrl={getProjectExportZipUrl}
          getProjectPreviewUrl={getProjectPreviewUrl}
        />
      )}

      <ConfirmDialog
        isOpen={showConfirmDelete}
        title="Excluir Workspace Permanentemente?"
        tone="danger"
        confirmLabel="Confirmar Exclusão"
        isLoading={deleting}
        onCancel={() => setShowConfirmDelete(false)}
        onConfirm={confirmDeleteAction}
        description={
          <>
            Você está prestes a excluir todos os arquivos físicos do projeto{' '}
            <strong>{project.name || project.id}</strong> localizados em:
            <code className={styles.confirmPath}>{fullPath}</code>
          </>
        }
      />
    </>
  );

  /* Visualização em Linhas */
  if (layoutMode === 'row') {
    return (
      <>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <div className={styles.iconBox}>
              <TechIcon size={17} aria-hidden="true" />
            </div>

            <div className={styles.rowInfo}>
              <div className={styles.titleLine}>
                <span className={styles.title}>{project.name || humanizeLabel(project.id)}</span>
                <span className={styles.meta}>
                  <span>{techLabel}</span>
                  {project.size_formatted && <span>{project.size_formatted}</span>}
                </span>
              </div>

              <div className={styles.metaLine}>
                <span className={styles.path} title={fullPath}>
                  {fullPath}
                </span>
                <IconButton
                  type="button"
                  onClick={handleCopyPath}
                  variant={copiedPath ? 'success' : 'ghost'}
                  size="xs"
                  title="Copiar caminho da pasta"
                  aria-label="Copiar caminho da pasta"
                  icon={copiedPath ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                />
                {project.description && (
                  <span className={styles.description} title={project.description}>
                    · {project.description}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className={styles.actions}>
            <Button
              type="button"
              onClick={handleOpenFolder}
              variant={folderOpened ? 'success' : 'secondary'}
              size="xs"
              title="Abrir pasta no Explorer"
              disabled={openingFolder}
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>{openingFolder ? 'Abrindo…' : folderOpened ? 'Aberta' : 'Pasta'}</span>
            </Button>

            <Button
              type="button"
              onClick={handleOpenCode}
              variant="ghost"
              size="xs"
              title="Abrir no Visual Studio Code"
              disabled={openingCode}
            >
              <Code2 size={13} aria-hidden="true" />
              <span>VS Code</span>
            </Button>

            {project.has_web_preview && (
              <a
                href={getProjectPreviewUrl(project.id)}
                target="_blank"
                rel="noreferrer"
                className={`ds-btn ds-btn--ghost ds-btn--xs ${styles.previewLink}`}
                title="Visualizar preview web"
              >
                <Globe size={13} aria-hidden="true" />
                <span>Preview</span>
              </a>
            )}

            {onSelectForChat && (
              <Button
                type="button"
                onClick={() => onSelectForChat(project.id)}
                variant="secondary"
                size="xs"
                title="Conversar no Chat com este workspace"
              >
                <MessageSquare size={13} aria-hidden="true" />
                <span>Chat</span>
              </Button>
            )}

            {onOpenMemory && (
              <Button
                type="button"
                onClick={() => onOpenMemory(project.id)}
                variant="ghost"
                size="xs"
                title="Consultar memória e regras do projeto"
              >
                <BookOpen size={13} aria-hidden="true" />
                <span>Memória</span>
              </Button>
            )}

            <Button
              type="button"
              onClick={() => setShowActionsModal(true)}
              variant="ghost"
              size="xs"
              title="Mais opções (Git, Docker, ZIP)"
            >
              <Settings size={13} aria-hidden="true" />
              <span>Opções</span>
            </Button>

            {onDeleteProject && (
              <IconButton
                type="button"
                onClick={() => setShowConfirmDelete(true)}
                variant="danger-ghost"
                size="xs"
                title="Excluir workspace"
                aria-label="Excluir workspace"
                disabled={deleting}
                icon={<Trash2 size={13} aria-hidden="true" />}
              />
            )}
          </div>
        </div>
        {modals}
      </>
    );
  }

  /* Visualização em Grade */
  return (
    <>
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div className={styles.cardIconBox}>
            <TechIcon size={18} aria-hidden="true" />
          </div>

          <div className={styles.cardInfo}>
            <h3 className={styles.cardTitle}>{project.name || humanizeLabel(project.id)}</h3>

            <div className={styles.meta}>
              <span>{techLabel}</span>
              {project.size_formatted && <span>{project.size_formatted}</span>}
            </div>

            <div className={styles.cardPathLine}>
              <span className={styles.cardPath} title={fullPath}>
                {fullPath}
              </span>
              <IconButton
                type="button"
                onClick={handleCopyPath}
                variant={copiedPath ? 'success' : 'ghost'}
                size="xs"
                title="Copiar caminho da pasta"
                aria-label="Copiar caminho da pasta"
                icon={copiedPath ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
              />
            </div>
          </div>
        </div>

        {project.description && <p className={styles.cardDescription}>{project.description}</p>}

        <div className={styles.cardFooter}>
          <div className={styles.cardActions}>
            <Button
              type="button"
              onClick={handleOpenFolder}
              variant={folderOpened ? 'success' : 'secondary'}
              size="xs"
              title="Abrir pasta no Explorer"
              disabled={openingFolder}
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>{openingFolder ? 'Abrindo…' : folderOpened ? 'Aberta' : 'Pasta'}</span>
            </Button>

            <Button
              type="button"
              onClick={handleOpenCode}
              variant="ghost"
              size="xs"
              title="Abrir no Visual Studio Code"
              disabled={openingCode}
            >
              <Code2 size={13} aria-hidden="true" />
              <span>VS Code</span>
            </Button>

            {project.has_web_preview && (
              <a
                href={getProjectPreviewUrl(project.id)}
                target="_blank"
                rel="noreferrer"
                className={`ds-btn ds-btn--ghost ds-btn--xs ${styles.previewLink}`}
                title="Visualizar preview web"
              >
                <Globe size={13} aria-hidden="true" />
                <span>Preview</span>
              </a>
            )}

            {onSelectForChat && (
              <Button
                type="button"
                onClick={() => onSelectForChat(project.id)}
                variant="secondary"
                size="xs"
                title="Conversar no Chat com este workspace"
              >
                <MessageSquare size={13} aria-hidden="true" />
                <span>Chat</span>
              </Button>
            )}

            {onOpenMemory && (
              <Button
                type="button"
                onClick={() => onOpenMemory(project.id)}
                variant="ghost"
                size="xs"
                title="Consultar memória e regras do projeto"
              >
                <BookOpen size={13} aria-hidden="true" />
                <span>Memória</span>
              </Button>
            )}

            <Button
              type="button"
              onClick={() => setShowActionsModal(true)}
              variant="ghost"
              size="xs"
              title="Mais opções (Git, Docker, ZIP)"
            >
              <Settings size={13} aria-hidden="true" />
              <span>Opções</span>
            </Button>
          </div>

          {onDeleteProject && (
            <Button
              type="button"
              onClick={() => setShowConfirmDelete(true)}
              variant="danger-ghost"
              size="xs"
              title="Excluir workspace"
              disabled={deleting}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>{deleting ? '…' : 'Excluir'}</span>
            </Button>
          )}
        </div>
      </div>
      {modals}
    </>
  );
};
