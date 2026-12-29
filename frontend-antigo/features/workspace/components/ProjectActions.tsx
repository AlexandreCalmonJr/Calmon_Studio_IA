import React from 'react';
import { Globe, Code2, MessageSquare, BookOpen, Settings, FolderOpen } from 'lucide-react';
import { getProjectPreviewUrl } from '../../../api';
import { Button } from '../../../components/ui';
import styles from '../ProjectCard.module.css';

interface ProjectActionsProps {
  projectId: string;
  hasWebPreview?: boolean;
  openingFolder: boolean;
  openingCode: boolean;
  folderOpened: boolean;
  onOpenFolder: () => void;
  onOpenCode: () => void;
  onOpenOptions: () => void;
  onSelectForChat?: (projectId: string) => void;
  onOpenMemory?: (projectId: string) => void;
}

export const ProjectActions: React.FC<ProjectActionsProps> = ({
  projectId,
  hasWebPreview,
  openingFolder,
  openingCode,
  folderOpened,
  onOpenFolder,
  onOpenCode,
  onOpenOptions,
  onSelectForChat,
  onOpenMemory,
}) => (
  <>
    <Button
      type="button"
      onClick={onOpenFolder}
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
      onClick={onOpenCode}
      variant="ghost"
      size="xs"
      title="Abrir no Visual Studio Code"
      disabled={openingCode}
    >
      <Code2 size={13} aria-hidden="true" />
      <span>VS Code</span>
    </Button>

    {hasWebPreview && (
      <a
        href={getProjectPreviewUrl(projectId)}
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
        onClick={() => onSelectForChat(projectId)}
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
        onClick={() => onOpenMemory(projectId)}
        variant="ghost"
        size="xs"
        title="Consultar memória e regras do projeto"
      >
        <BookOpen size={13} aria-hidden="true" />
        <span>Memória</span>
      </Button>
    )}

    <Button type="button" onClick={onOpenOptions} variant="ghost" size="xs" title="Mais opções (Git, Docker, ZIP)">
      <Settings size={13} aria-hidden="true" />
      <span>Opções</span>
    </Button>
  </>
);
