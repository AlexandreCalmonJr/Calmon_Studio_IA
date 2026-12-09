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
import { Button } from '../../components/ui';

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
      icon={<Sparkles size={20} color="var(--accent-color)" />}
      maxWidth="lg"
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', width: '100%' }}>
          <Button type="button" onClick={onClose}
            variant="secondary">
            Fechar
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {/* Banner do Projeto */}
        <div
          style={{
            padding: '12px 16px',
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: '10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div>
            <div style={{ fontSize: '0.92rem', fontWeight: 600, color: 'var(--text-primary)' }}>
              {project.name || humanizeLabel(project.id)}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px', wordBreak: 'break-all' }}>
              <code>{fullPath}</code>
            </div>
          </div>
          <Button
            type="button"
            onClick={onCopyPath}
            variant={copiedPath ? 'success' : 'ghost'}
            size="xs"
          >
            {copiedPath ? <Check size={13} /> : <Copy size={13} />}
            <span>{copiedPath ? 'Copiado!' : 'Copiar Caminho'}</span>
          </Button>
        </div>

        {/* Grupo 1: Ambiente de Trabalho & IDE */}
        <div>
          <div style={{ fontSize: '0.80rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>
            Ambiente Local & IDE
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
            <button
              type="button"
              onClick={onOpenCode}
              disabled={openingCode}
              className="calmon-choice-card"
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(168, 85, 247, 0.15)', color: '#c084fc', flexShrink: 0 }}>
                  <Code2 size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {openingCode ? 'Iniciando VS Code...' : 'Visual Studio Code'}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Abre o workspace configurado diretamente no VS Code
                  </div>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenFolder}
              disabled={openingFolder}
              className="calmon-choice-card"
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', flexShrink: 0 }}>
                  <FolderOpen size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {openingFolder ? 'Abrindo...' : folderOpened ? 'Pasta Aberta ✓' : 'Windows Explorer'}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Acessa a pasta física dos arquivos no sistema operacional
                  </div>
                </div>
              </div>
            </button>
          </div>
        </div>

        {/* Grupo 2: DevOps, Web & Exportação */}
        <div>
          <div style={{ fontSize: '0.80rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>
            DevOps, Web & Exportação
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
            {project.has_web_preview && (
              <a
                href={getProjectPreviewUrl(project.id)}
                target="_blank"
                rel="noreferrer"
                className="calmon-choice-card"
                style={{ textDecoration: 'none' }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                  <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', flexShrink: 0 }}>
                    <ExternalLink size={18} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#38bdf8' }}>
                      Ver ao Vivo (Preview)
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      Abre a pré-visualização web interativa no navegador
                    </div>
                  </div>
                </div>
              </a>
            )}

            <button
              type="button"
              onClick={onDockerize}
              disabled={dockerizing}
              className="calmon-choice-card"
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(6, 182, 212, 0.15)', color: '#06b6d4', flexShrink: 0 }}>
                  <Boxes size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {dockerizing ? 'Dockerizando...' : 'Dockerizar Projeto'}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Gera Dockerfile multi-stage e compose com 1 clique
                  </div>
                </div>
              </div>
            </button>

            <a
              href={getProjectExportZipUrl(project.id)}
              download
              className="calmon-choice-card"
              style={{ textDecoration: 'none' }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(52, 211, 153, 0.15)', color: '#34d399', flexShrink: 0 }}>
                  <Archive size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#34d399' }}>
                    Baixar Pacote ZIP
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Exporta pacote limpo (sem node_modules, .venv, .git)
                  </div>
                </div>
              </div>
            </a>
          </div>
        </div>

        {/* Grupo 3: Governança, IA & Versionamento */}
        <div>
          <div style={{ fontSize: '0.80rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>
            Governança, Memória & IA
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
            {onSelectForChat && (
              <button
                type="button"
                onClick={() => {
                  onSelectForChat(project.id);
                  onClose();
                }}
                className="calmon-choice-card is-active"
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                  <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'var(--accent-soft-hover)', color: 'var(--accent-color)', flexShrink: 0 }}>
                    <MessageSquare size={18} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--accent-light)' }}>
                      Discutir no Chat
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      Vincula o projeto ao Chat com os 26 agentes da Calmon IA
                    </div>
                  </div>
                </div>
              </button>
            )}

            <button
              type="button"
              onClick={onRollback}
              disabled={rollingBack}
              className="calmon-choice-card"
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', flexShrink: 0 }}>
                  <RotateCcw size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {rollingBack ? 'Revertendo...' : 'Desfazer Alteração (Git)'}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Restaura o commit anterior no repositório Git local
                  </div>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => void toggleGitHistory()}
              disabled={gitLoading}
              className={`calmon-choice-card${gitHistory ? ' is-active' : ''}`}
              aria-expanded={Boolean(gitHistory)}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
                <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(148, 163, 184, 0.15)', color: '#cbd5e1', flexShrink: 0 }}>
                  <GitBranch size={18} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {gitLoading ? 'Carregando histórico...' : 'Histórico Git'}
                    {gitHistory ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Checkpoints e commits recentes deste projeto
                  </div>
                </div>
              </div>
            </button>
          </div>

          {gitError && (
            <div className="calmon-inline-alert is-error" role="alert" style={{ marginTop: '10px' }}>
              <span>{gitError}</span>
            </div>
          )}

          {gitHistory && (
            <div
              style={{
                marginTop: '10px',
                border: '1px solid var(--border-color)',
                borderRadius: '10px',
                padding: '10px 12px',
                backgroundColor: 'var(--bg-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              {gitHistory.length === 0 ? (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Nenhum commit ou checkpoint registrado.
                </div>
              ) : (
                gitHistory.map((entry, index) => (
                  <div
                    key={`${entry.hash || 'commit'}-${index}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      borderTop: index === 0 ? 'none' : '1px solid var(--border-subtle)',
                      paddingTop: index === 0 ? 0 : '8px',
                    }}
                  >
                    <code
                      style={{
                        fontSize: '0.72rem',
                        padding: '2px 6px',
                        borderRadius: '5px',
                        backgroundColor: 'var(--surface-code, rgba(0,0,0,0.22))',
                        flexShrink: 0,
                      }}
                    >
                      {entry.hash || '—'}
                    </code>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                        {entry.message || 'Sem mensagem'}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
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
        <div>
          <div style={{ fontSize: '0.80rem', fontWeight: 700, color: '#f87171', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>
            Zona Crítica
          </div>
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', whiteSpace: 'normal' }}>
              <div style={{ padding: '8px', borderRadius: '8px', backgroundColor: 'rgba(248, 113, 113, 0.15)', flexShrink: 0 }}>
                <Trash2 size={18} color="#f87171" />
              </div>
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#fca5a5' }}>
                  Excluir Workspace
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Remove permanentemente a pasta local e todos os arquivos deste projeto
                </div>
              </div>
            </div>
          </Button>
        </div>
      </div>
    </Modal>
  );
};
