import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  FileCode2,
  FileText,
  FolderOpen,
  GitCompare,
  History,
  Lock,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import {
  IdeCheckpointRecord,
  IdeProposalResponse,
  IdeWorkspaceFile,
  applyIdeEdit,
  fetchIdeWorkspace,
  proposeIdeEdit,
  restoreIdeCheckpoint,
} from '../../services/api';
import { notify } from '../../shared/common/Toast';
import { Button, IconButton } from '../../components/ui';
import styles from './IdeWorkspacePanel.module.css';

interface SplitDiffRow {
  lineNumber: number;
  before: string | null;
  after: string | null;
  kind: 'unchanged' | 'changed' | 'added' | 'removed';
}

function computeSideBySideRows(original: string, proposed: string): SplitDiffRow[] {
  const beforeLines = (original || '').split('\n');
  const afterLines = (proposed || '').split('\n');
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  const rows: SplitDiffRow[] = [];

  for (let i = 0; i < maxLen; i += 1) {
    const b = i < beforeLines.length ? beforeLines[i] : null;
    const a = i < afterLines.length ? afterLines[i] : null;
    let kind: SplitDiffRow['kind'] = 'unchanged';
    if (b === null && a !== null) kind = 'added';
    else if (b !== null && a === null) kind = 'removed';
    else if (b !== a) kind = 'changed';
    rows.push({ lineNumber: i + 1, before: b, after: a, kind });
  }
  return rows;
}

const QUICK_IDE_PROMPTS = [
  'Adicionar guarda assertValidSession com erro claro',
  'Adicionar limpeza automática de buckets expirados',
  'Adicionar regra de auditoria e retenção de checkpoints',
];

export const IdeWorkspacePanel: React.FC = () => {
  const [files, setFiles] = useState<IdeWorkspaceFile[]>([]);
  const [checkpoints, setCheckpoints] = useState<IdeCheckpointRecord[]>([]);
  const [vaultLocked, setVaultLocked] = useState(true);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [draftContent, setDraftContent] = useState<string>('');
  const [instruction, setInstruction] = useState('');
  const [proposing, setProposing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [proposal, setProposal] = useState<IdeProposalResponse | null>(null);

  const loadWorkspace = async (preserveSelected = true) => {
    try {
      const data = await fetchIdeWorkspace();
      setFiles(data.files || []);
      setCheckpoints(data.checkpoints || []);
      setVaultLocked(Boolean(data.vault_locked));
      setSelectedPath((current) => {
        if (preserveSelected && current && data.files.some((f) => f.path === current)) {
          return current;
        }
        return data.files[0]?.path || '';
      });
    } catch (err: any) {
      notify(err?.message || 'Falha ao carregar arquivos da IDE.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWorkspace(false);
  }, []);

  const selectedFile = useMemo(
    () => files.find((f) => f.path === selectedPath) || null,
    [files, selectedPath]
  );

  useEffect(() => {
    if (selectedFile) {
      setDraftContent(selectedFile.content);
      setProposal(null);
    }
  }, [selectedFile?.path, selectedFile?.updated_at]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, searchQuery]);

  const splitRows = useMemo(() => {
    if (!proposal || proposal.blocked_reason) return [];
    return computeSideBySideRows(proposal.original, proposal.proposed);
  }, [proposal]);

  const hasUnsavedManualChanges = Boolean(
    selectedFile && draftContent !== selectedFile.content && !proposal
  );

  const handleProposeDiff = async (customInstruction?: string) => {
    if (!selectedFile) return;
    const text = (customInstruction ?? instruction).trim();
    if (!text) {
      notify('Descreva o que deseja alterar para gerar o Diff visual.', 'warning');
      return;
    }
    setProposing(true);
    try {
      const res = await proposeIdeEdit({
        file_path: selectedFile.path,
        instruction: text,
        current_content: draftContent,
        agent_role: 'coding_agent',
      });
      setProposal(res);
      if (res.blocked_reason) {
        notify(res.blocked_reason, 'warning');
      } else {
        notify('Diff visual gerado! Revise Antes vs. Depois antes de aceitar.', 'success');
      }
    } catch (err: any) {
      notify(err?.message || 'Erro ao propor alteração.', 'error');
    } finally {
      setProposing(false);
    }
  };

  const handleAcceptProposal = async () => {
    if (!proposal || !selectedFile || proposal.blocked_reason) return;
    setApplying(true);
    try {
      const res = await applyIdeEdit({
        file_path: selectedFile.path,
        content: proposal.proposed,
        label: proposal.summary.slice(0, 72) || `Diff aplicado em ${selectedFile.path}`,
        agent_name: 'Dante (IDE · Diff Aprovado)',
      });
      setFiles((prev) => prev.map((f) => (f.path === res.file.path ? res.file : f)));
      setCheckpoints((prev) => [res.checkpoint, ...prev]);
      setDraftContent(res.file.content);
      setProposal(null);
      setInstruction('');
      notify('Alteração aplicada e Checkpoint reversível criado!', 'success');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível aplicar o Diff.', 'error');
    } finally {
      setApplying(false);
    }
  };

  const handleManualSave = async () => {
    if (!selectedFile) return;
    setApplying(true);
    try {
      const res = await applyIdeEdit({
        file_path: selectedFile.path,
        content: draftContent,
        label: `Edição manual em ${selectedFile.path.split('/').pop()}`,
        agent_name: 'Usuário (Editor Manual)',
      });
      setFiles((prev) => prev.map((f) => (f.path === res.file.path ? res.file : f)));
      setCheckpoints((prev) => [res.checkpoint, ...prev]);
      notify('Arquivo salvo com Checkpoint automático.', 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao salvar arquivo.', 'error');
    } finally {
      setApplying(false);
    }
  };

  const handleRestoreCheckpoint = async (checkpointId: string) => {
    setRestoringId(checkpointId);
    try {
      const res = await restoreIdeCheckpoint(checkpointId);
      setFiles((prev) => prev.map((f) => (f.path === res.file.path ? res.file : f)));
      setCheckpoints((prev) => [res.checkpoint, ...prev]);
      if (selectedPath === res.file.path) {
        setDraftContent(res.file.content);
        setProposal(null);
      }
      notify(`Checkpoint revertido com sucesso em ${res.file.path}.`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao reverter checkpoint.', 'error');
    } finally {
      setRestoringId(null);
    }
  };

  if (loading) {
    return (
      <div className={styles.loadingPanel} role="status">
        Carregando árvore de arquivos, editor e checkpoints da IDE…
      </div>
    );
  }

  return (
    <div className={styles.layout}>
      {/* COLUNA 1: EXPLORADOR DE ARQUIVOS */}
      <aside className={styles.panel} aria-label="Explorador de arquivos do workspace">
        <div className={styles.panelHeader}>
          <div className={styles.panelHeaderTitle}>
            <FolderOpen size={14} className={styles.panelHeaderIcon} aria-hidden="true" />
            <span>Workspace</span>
          </div>
          <span
            className={styles.vaultTag}
            data-locked={vaultLocked}
            title="Vault Lock protege arquivos .env e segredos"
          >
            {vaultLocked ? <Lock size={11} aria-hidden="true" /> : <Unlock size={11} aria-hidden="true" />}
            {vaultLocked ? 'Vault' : 'Aberto'}
          </span>
        </div>

        <div className={styles.searchBar}>
          <div className={styles.searchWrap}>
            <Search size={13} className={styles.searchIcon} aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar arquivo..."
              aria-label="Buscar arquivo no workspace"
              className={`${styles.input} ${styles.searchInput}`}
            />
          </div>
        </div>

        <div className={styles.scrollColumn}>
          {filteredFiles.map((file) => {
            const isSelected = file.path === selectedPath;
            const fileName = file.path.split('/').pop() || file.path;
            const dirLabel = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : 'raiz';
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={styles.fileRow}
                data-selected={isSelected}
              >
                {file.protected ? (
                  <Lock size={14} className={styles.fileIconProtected} aria-hidden="true" />
                ) : file.language === 'markdown' ? (
                  <FileText size={14} className={styles.fileIconMarkdown} aria-hidden="true" />
                ) : (
                  <FileCode2 size={14} className={styles.fileIcon} aria-hidden="true" />
                )}
                <div className={styles.fileBody}>
                  <div className={styles.fileNameRow}>
                    <span className={styles.fileName}>{fileName}</span>
                    {file.protected && <span className={styles.vaultBadge}>Cofre</span>}
                  </div>
                  <div className={styles.fileDir}>{dirLabel}</div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* COLUNA 2: EDITOR + BARRA IA + SPLIT-VIEW DIFF */}
      <section className={styles.panel}>
        <div className={styles.editorHeader}>
          <div className={styles.editorHeaderLeft}>
            <Code2 size={15} className={styles.panelHeaderIcon} aria-hidden="true" />
            <code className={styles.editorPath}>
              {selectedFile?.path || 'Nenhum arquivo selecionado'}
            </code>
            {selectedFile?.protected && (
              <span className={styles.protectedBanner}>
                <Lock size={11} aria-hidden="true" /> Protegido pelo Vault Lock
              </span>
            )}
          </div>
          <div className={styles.editorHeaderRight}>
            {hasUnsavedManualChanges && (
              <Button type="button" onClick={handleManualSave} disabled={applying} variant="secondary" size="sm">
                <Save size={13} aria-hidden="true" /> {applying ? 'Salvando...' : 'Salvar Checkpoint'}
              </Button>
            )}
            <span className={styles.lineCount}>{draftContent.split('\n').length} linhas</span>
          </div>
        </div>

        {/* Barra de Proposta IA */}
        <div className={styles.promptBar}>
          <div className={styles.promptRow}>
            <input
              type="text"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleProposeDiff();
                }
              }}
              placeholder="Peça ao Dante para refatorar, corrigir ou documentar este arquivo (gera Diff visual)..."
              aria-label="Instrução para gerar Diff com agente"
              className={`${styles.input} ${styles.promptInput}`}
              disabled={proposing || !selectedFile}
            />
            <Button
              type="button"
              onClick={() => void handleProposeDiff()}
              disabled={proposing || !selectedFile}
              variant="primary"
              size="sm"
              className={styles.promptButton}
            >
              <GitCompare size={14} aria-hidden="true" />
              {proposing ? 'Gerando Diff...' : 'Gerar Diff com Agente'}
            </Button>
          </div>
          <div className={styles.suggestionRow}>
            <span className={styles.suggestionLabel}>Sugestões:</span>
            {QUICK_IDE_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  setInstruction(q);
                  void handleProposeDiff(q);
                }}
                disabled={proposing || !selectedFile}
                className={styles.suggestionBtn}
              >
                {q}
              </button>
            ))}
          </div>
        </div>

        {/* Bloqueio de Governança / Vault Lock */}
        {proposal?.blocked_reason && (
          <div role="alert" className={styles.blockedBanner}>
            <div className={styles.blockedContent}>
              <ShieldAlert size={16} className={styles.blockedIcon} aria-hidden="true" />
              <div>
                <div className={styles.blockedTitle}>Alteração bloqueada pela Governança</div>
                <div className={styles.blockedText}>{proposal.blocked_reason}</div>
              </div>
            </div>
            <IconButton
              type="button"
              onClick={() => setProposal(null)}
              variant="ghost"
              size="xs"
              aria-label="Fechar alerta"
              icon={<X size={14} aria-hidden="true" />}
            />
          </div>
        )}

        {/* Split-View Diff ou Editor */}
        {proposal && !proposal.blocked_reason ? (
          <div className={styles.editorArea}>
            <div className={styles.diffApprovalBar}>
              <div className={styles.diffSummaryGroup}>
                <Sparkles size={14} className={styles.panelHeaderIcon} aria-hidden="true" />
                <span className={styles.diffSummary}>{proposal.summary}</span>
              </div>
              <div className={styles.diffActions}>
                <Button type="button" onClick={() => setProposal(null)} disabled={applying} variant="secondary" size="sm">
                  <X size={14} aria-hidden="true" /> Recusar
                </Button>
                <Button type="button" onClick={handleAcceptProposal} disabled={applying} variant="success" size="sm">
                  <Check size={14} aria-hidden="true" /> {applying ? 'Aplicando...' : 'Aceitar & Criar Checkpoint'}
                </Button>
              </div>
            </div>

            <div className={styles.splitDiffHeader}>
              <div className={`${styles.splitDiffHeadCell} ${styles.splitDiffHeadCellBefore}`}>
                Antes (Original)
              </div>
              <div className={`${styles.splitDiffHeadCell} ${styles.splitDiffHeadCellAfter}`}>
                Depois (Proposta do Agente)
              </div>
            </div>

            <div className={styles.splitDiffBody}>
              {splitRows.map((row) => {
                const leftChange = row.kind === 'removed' || row.kind === 'changed' ? 'danger' : 'none';
                const rightChange = row.kind === 'added' || row.kind === 'changed' ? 'success' : 'none';
                return (
                  <div key={row.lineNumber} className={styles.splitDiffRow}>
                    <div className={styles.splitCell} data-change={leftChange}>
                      <span className={styles.gutterLine}>{row.before !== null ? row.lineNumber : ''}</span>
                      <span className={styles.gutterSign} data-kind="danger">
                        {row.kind === 'removed' || row.kind === 'changed' ? '-' : ' '}
                      </span>
                      <pre className={styles.diffCode}>{row.before ?? ''}</pre>
                    </div>
                    <div className={`${styles.splitCell} ${styles.splitCellRight}`} data-change={rightChange}>
                      <span className={styles.gutterLine}>{row.after !== null ? row.lineNumber : ''}</span>
                      <span className={styles.gutterSign} data-kind="success">
                        {row.kind === 'added' || row.kind === 'changed' ? '+' : ' '}
                      </span>
                      <pre className={styles.diffCode}>{row.after ?? ''}</pre>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className={styles.editorSurface}>
            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              spellCheck={false}
              aria-label="Editor de código do workspace"
              className={styles.codeTextarea}
            />
          </div>
        )}
      </section>

      {/* COLUNA 3: CHECKPOINTS REVERSÍVEIS */}
      <aside className={styles.panel} aria-label="Linha do tempo de checkpoints reversíveis">
        <div className={styles.panelHeader}>
          <div className={styles.panelHeaderTitle}>
            <History size={14} className={styles.panelHeaderIcon} aria-hidden="true" />
            <span>Checkpoints</span>
          </div>
          <span className={styles.checkpointCount}>{checkpoints.length} salvo(s)</span>
        </div>

        <div className={styles.scrollColumn}>
          {checkpoints.length === 0 ? (
            <div className={styles.checkpointEmpty}>
              Nenhum checkpoint ainda. Aceite um Diff para registrar o primeiro ponto de restauração.
            </div>
          ) : (
            checkpoints.map((chk) => {
              const shortTime = new Date(chk.created_at).toLocaleTimeString('pt-BR', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              });
              const isBusy = restoringId === chk.id;
              return (
                <div key={chk.id} className={styles.checkpointCard}>
                  <div className={styles.checkpointTop}>
                    <div className={styles.checkpointLabel}>{chk.label}</div>
                    <span className={styles.checkpointTime}>{shortTime}</span>
                  </div>
                  <div className={styles.checkpointPath}>{chk.file_path}</div>
                  <div className={styles.checkpointMeta}>
                    <span className={styles.checkpointAgent}>{chk.agent_name}</span>
                    <Button
                      type="button"
                      onClick={() => void handleRestoreCheckpoint(chk.id)}
                      disabled={Boolean(restoringId)}
                      variant="secondary"
                      size="xs"
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      {isBusy ? 'Revertendo...' : 'Reverter'}
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
