import React, { useState } from 'react';
import { Modal } from '../../shared/common/Modal';
import {
  FolderOpen,
  Code2,
  RotateCcw,
  Archive,
  Boxes,
  ExternalLink,
  MessageSquare,
  Trash2,
  Copy,
  Sparkles,
  Check,
  GitBranch,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { humanizeLabel } from '../../types';
import { fetchGitHistory } from '../../services/api/workspace';
import { Alert, Button } from '../../components/ui';
import styles from './ProjectActionsModal.module.css';

interface GitHistoryEntry {
  hash?: string;
  message?: string;
  author?: string;
  date?: string;
}

function formatCommitDate(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR');
}

interface ProjectActionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: {
    id: string;
    name?: string;
    description?: string;
    project_type?: string;
    has_web_preview?: boolean;
    has_memory?: boolean;
  };
  fullPath: string;
  openingFolder: boolean;
  openingCode: boolean;
  rollingBack: boolean;
  dockerizing: boolean;
  folderOpened: boolean;
  copiedPath: boolean;
  onOpenFolder: () => void;
  onOpenCode: () => void;
  onRollback: () => void;
  onDockerize: () => void;
  onCopyPath: () => void;
  onConfirmDelete: () => void;
  onSelectForChat?: (projectId: string) => void;
  getProjectExportZipUrl: (projectId: string) => string;
  getProjectPreviewUrl: (projectId: string) => string;
}

export const ProjectActionsModal: React.FC<ProjectActionsModalProps> = ({
  isOpen,
  onClose,
  project,
  fullPath,
  openingFolder,
  openingCode,
  rollingBack,
  dockerizing,
  folderOpened,
  copiedPath,
  onOpenFolder,
  onOpenCode,
  onRollback,
  onDockerize,
  onCopyPath,
  onConfirmDelete,
  onSelectForChat,
  getProjectExportZipUrl,
  getProjectPreviewUrl,
}) => {
  const [gitHistory, setGitHistory] = useState<GitHistoryEntry[] | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);

  const toggleGitHistory = async () => {
    if (gitHistory) {
      setGitHistory(null);
      return;
    }
    setGitLoading(true);
    setGitError(null);
    try {
      const rows = await fetchGitHistory(project.id);
      setGitHistory(Array.isArray(rows) ? (rows as GitHistoryEntry[]) : []);
    } catch (err) {
      setGitError(err instanceof Error ? err.message : 'Falha ao carregar histórico Git.');
    } finally {
      setGitLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Central de Ações — ${project.name || humanizeLabel(project.id)}`}
      subtitle={`Gerenciamento integrado do workspace: ${project.name || humanizeLabel(project.id)}`}
      icon={<Sparkles size={20} aria-hidden="true" className={styles.headerIcon} />}
      maxWidth="lg"
      footer={
        <div className={styles.footer}>
          <Button type="button" onClick={onClose} variant="secondary">
            Fechar
          </Button>
        </div>
      }
    >
      <div className={styles.body}>
        {/* Banner do Projeto */}
        <div className={styles.projectBanner}>
          <div>
            <div className={styles.projectName}>{project.name || humanizeLabel(project.id)}</div>
            <div className={styles.projectPath}>
              <code>{fullPath}</code>
            </div>
          </div>
          <Button
            type="button"
            onClick={onCopyPath}
            variant={copiedPath ? 'success' : 'ghost'}
            size="xs"
          >
            {copiedPath ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            <span>{copiedPath ? 'Copiado!' : 'Copiar Caminho'}</span>
          </Button>
        </div>

        {/* Grupo 1: Ambiente de Trabalho & IDE */}
        <div className={styles.group}>
          <h4 className={styles.groupTitle}>Ambiente Local &amp; IDE</h4>
          <div className={styles.choiceGrid}>
            <button
              type="button"
              onClick={onOpenCode}
              disabled={openingCode}
              className={styles.choiceCard}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconPurple}`}>
                <Code2 size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={styles.choiceTitle}>
                  {openingCode ? 'Iniciando VS Code...' : 'Visual Studio Code'}
                </span>
                <span className={styles.choiceDesc}>
                  Abre o workspace configurado diretamente no VS Code
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenFolder}
              disabled={openingFolder}
              className={styles.choiceCard}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconInfo}`}>
                <FolderOpen size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={styles.choiceTitle}>
                  {openingFolder ? 'Abrindo...' : folderOpened ? 'Pasta Aberta ✓' : 'Windows Explorer'}
                </span>
                <span className={styles.choiceDesc}>
                  Acessa a pasta física dos arquivos no sistema operacional
                </span>
              </span>
            </button>
          </div>
        </div>

        {/* Grupo 2: DevOps, Web & Exportação */}
        <div className={styles.group}>
          <h4 className={styles.groupTitle}>DevOps, Web &amp; Exportação</h4>
          <div className={styles.choiceGrid}>
            {project.has_web_preview && (
              <a
                href={getProjectPreviewUrl(project.id)}
                target="_blank"
                rel="noreferrer"
                className={styles.choiceCard}
              >
                <span className={`${styles.choiceIcon} ${styles.choiceIconInfo}`}>
                  <ExternalLink size={18} aria-hidden="true" />
                </span>
                <span className={styles.choiceBody}>
                  <span className={`${styles.choiceTitle} ${styles.choiceTitleInfo}`}>
                    Ver ao Vivo (Preview)
                  </span>
                  <span className={styles.choiceDesc}>
                    Abre a pré-visualização web interativa no navegador
                  </span>
                </span>
              </a>
            )}

            <button
              type="button"
              onClick={onDockerize}
              disabled={dockerizing}
              className={styles.choiceCard}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconCyan}`}>
                <Boxes size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={styles.choiceTitle}>
                  {dockerizing ? 'Dockerizando...' : 'Dockerizar Projeto'}
                </span>
                <span className={styles.choiceDesc}>
                  Gera Dockerfile multi-stage e compose com 1 clique
                </span>
              </span>
            </button>

            <a
              href={getProjectExportZipUrl(project.id)}
              download
              className={styles.choiceCard}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconSuccess}`}>
                <Archive size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={`${styles.choiceTitle} ${styles.choiceTitleSuccess}`}>
                  Baixar Pacote ZIP
                </span>
                <span className={styles.choiceDesc}>
                  Exporta pacote limpo (sem node_modules, .venv, .git)
                </span>
              </span>
            </a>
          </div>
        </div>

        {/* Grupo 3: Governança, IA & Versionamento */}
        <div className={styles.group}>
          <h4 className={styles.groupTitle}>Governança, Memória &amp; IA</h4>
          <div className={styles.choiceGrid}>
            {onSelectForChat && (
              <button
                type="button"
                onClick={() => {
                  onSelectForChat(project.id);
                  onClose();
                }}
                className={`${styles.choiceCard} ${styles.choiceCardActive}`}
              >
                <span className={`${styles.choiceIcon} ${styles.choiceIconAccent}`}>
                  <MessageSquare size={18} aria-hidden="true" />
                </span>
                <span className={styles.choiceBody}>
                  <span className={`${styles.choiceTitle} ${styles.choiceTitleAccent}`}>
                    Discutir no Chat
                  </span>
                  <span className={styles.choiceDesc}>
                    Vincula o projeto ao Chat com os 26 agentes da Calmon IA
                  </span>
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onRollback}
              disabled={rollingBack}
              className={styles.choiceCard}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconWarning}`}>
                <RotateCcw size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={styles.choiceTitle}>
                  {rollingBack ? 'Revertendo...' : 'Desfazer Alteração (Git)'}
                </span>
                <span className={styles.choiceDesc}>
                  Restaura o commit anterior no repositório Git local
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void toggleGitHistory()}
              disabled={gitLoading}
              className={`${styles.choiceCard}${gitHistory ? ` ${styles.choiceCardActive}` : ''}`}
              aria-expanded={Boolean(gitHistory)}
            >
              <span className={`${styles.choiceIcon} ${styles.choiceIconNeutral}`}>
                <GitBranch size={18} aria-hidden="true" />
              </span>
              <span className={styles.choiceBody}>
                <span className={`${styles.choiceTitle} ${styles.toggleTitle}`}>
                  {gitLoading ? 'Carregando histórico...' : 'Histórico Git'}
                  {gitHistory ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                </span>
                <span className={styles.choiceDesc}>
                  Checkpoints e commits recentes deste projeto
                </span>
              </span>
            </button>
          </div>

          {gitError && (
            <Alert tone="danger" className={styles.gitError} title="Histórico Git indisponível">
              {gitError}
            </Alert>
          )}

          {gitHistory && (
            <div className={styles.gitHistory}>
              {gitHistory.length === 0 ? (
                <div className={styles.gitEmpty}>Nenhum commit ou checkpoint registrado.</div>
              ) : (
                gitHistory.map((entry, index) => (
                  <div key={`${entry.hash || 'commit'}-${index}`} className={styles.gitEntry}>
                    <code className={styles.gitHash}>{entry.hash || '—'}</code>
                    <div className={styles.gitEntryBody}>
                      <div className={styles.gitMessage}>{entry.message || 'Sem mensagem'}</div>
                      <div className={styles.gitMeta}>
                        {entry.author || 'autor desconhecido'} · {formatCommitDate(entry.date)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Grupo 4: Zona Crítica */}
        <div className={styles.group}>
          <h4 className={`${styles.groupTitle} ${styles.groupTitleDanger}`}>Zona Crítica</h4>
          <Button
            type="button"
            onClick={() => {
              onConfirmDelete();
              onClose();
            }}
            variant="danger"
            size="lg"
            block
            className="ds-btn--start"
          >
            <span className={styles.dangerCardInner}>
              <span className={styles.dangerIcon}>
                <Trash2 size={18} aria-hidden="true" />
              </span>
              <span>
                <span className={styles.dangerTitle}>Excluir Workspace</span>
                <span className={styles.dangerDesc}>
                  Remove permanentemente a pasta local e todos os arquivos deste projeto
                </span>
              </span>
            </span>
          </Button>
        </div>
      </div>
    </Modal>
  );
};
