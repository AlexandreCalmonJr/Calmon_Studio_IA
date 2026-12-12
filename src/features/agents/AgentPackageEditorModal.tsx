import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Plus,
  Save,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import {
  AgentPackageConflictError,
  deleteAgentReference,
  exportAgentPackage,
  fetchAgentPackage,
  fetchAgentReference,
  importAgentPackage,
  restoreAgentPackage,
  saveAgentPackage,
  saveAgentReference,
  type AgentPackage,
  type AgentPackageSection,
  type AgentReferenceContent,
} from '../../services/api/agents';
import { Button } from '../../components/ui';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';

interface AgentPackageEditorModalProps {
  isOpen: boolean;
  agentRole: string;
  agentName: string;
  onClose: () => void;
  onSaved?: (pkg: AgentPackage) => void;
}

type PackageTabId = 'soul' | 'memory' | 'skill' | 'references';

const SOUL_LIMIT = 24_000;
const MEMORY_LIMIT = 24_000;
const SKILL_LIMIT = 32_000;
const SKILL_LINE_LIMIT = 250;
const REFERENCE_BYTE_LIMIT = 256 * 1024;
const REFERENCE_COUNT_LIMIT = 20;
const REFERENCE_PATH_HINT = 'references/minha-referencia.md';

const TAB_LABELS: Record<PackageTabId, string> = {
  soul: 'Identidade (SOUL)',
  memory: 'Memória (MEMORY)',
  skill: 'Skill (SKILL.md)',
  references: 'Referências',
};

const formatBytes = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

const countLines = (text: string) => text.split('\n').length;

/** Assinatura do pacote para saber se uma restauração mudou algo de fato. */
const packageSignature = (pkg: AgentPackage): string =>
  JSON.stringify({
    soul: pkg.soul_markdown,
    memory: pkg.memory_markdown,
    skill: pkg.skill_markdown,
    references: pkg.references.map((reference) => `${reference.path}:${reference.content_hash}`),
  });

/** Avisos que o editor mostra antes de salvar (o servidor valida de novo). */
function inspectSkill(skill: string): string[] {
  const warnings: string[] = [];
  if (!skill.startsWith('---')) warnings.push('O arquivo deve começar com o bloco de frontmatter ---.');
  if (!/^name:\s*\S+/m.test(skill)) warnings.push('Falta o campo name no frontmatter.');
  if (!/^description:\s*\S+/m.test(skill)) warnings.push('Falta o campo description no frontmatter.');
  if (countLines(skill) > SKILL_LINE_LIMIT) {
    warnings.push(`O corpo passou de ${SKILL_LINE_LIMIT} linhas.`);
  }
  return warnings;
}

export const AgentPackageEditorModal: React.FC<AgentPackageEditorModalProps> = ({
  isOpen,
  agentRole,
  agentName,
  onClose,
  onSaved,
}) => {
  const [pkg, setPkg] = useState<AgentPackage | null>(null);
  const [tab, setTab] = useState<PackageTabId>('soul');
  const [soul, setSoul] = useState('');
  const [memory, setMemory] = useState('');
  const [skill, setSkill] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<AgentPackageSection[] | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const [reference, setReference] = useState<AgentReferenceContent | null>(null);
  const [referenceDraft, setReferenceDraft] = useState('');
  const [referenceLoading, setReferenceLoading] = useState(false);
  const [newReferencePath, setNewReferencePath] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyPackage = (next: AgentPackage) => {
    setPkg(next);
    setSoul(next.soul_markdown);
    setMemory(next.memory_markdown);
    setSkill(next.skill_markdown);
  };

  useEffect(() => {
    if (!isOpen || !agentRole) return;
    let active = true;
    setLoading(true);
    setError(null);
    setNotice(null);
    setPendingRestore(null);
    setPreviewOpen(false);
    setReference(null);
    setReferenceDraft('');

    fetchAgentPackage(agentRole)
      .then((next) => {
        if (active) applyPackage(next);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Não foi possível carregar o pacote.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, agentRole]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const dirty = useMemo(() => {
    if (!pkg) return false;
    return soul !== pkg.soul_markdown || memory !== pkg.memory_markdown || skill !== pkg.skill_markdown;
  }, [pkg, soul, memory, skill]);

  const skillWarnings = useMemo(() => inspectSkill(skill), [skill]);

  if (!isOpen) return null;

  const handleSave = async () => {
    if (!pkg) return;
    const patch: Record<string, string> = {};
    if (soul !== pkg.soul_markdown) patch.soul_markdown = soul;
    if (memory !== pkg.memory_markdown) patch.memory_markdown = memory;
    if (skill !== pkg.skill_markdown) patch.skill_markdown = skill;
    if (Object.keys(patch).length === 0) {
      setNotice('Nada para salvar: o pacote está igual ao que está gravado.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveAgentPackage(agentRole, patch);
      applyPackage(next);
      setNotice('Pacote salvo no SQLite e espelhado no workspace do agente.');
      onSaved?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar o pacote.');
    } finally {
      setSaving(false);
    }
  };

  const runRestore = async (force: boolean) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    const before = pkg ? packageSignature(pkg) : '';
    try {
      const next = await restoreAgentPackage(agentRole, { force });
      applyPackage(next);
      setPendingRestore(null);
      setNotice(
        packageSignature(next) === before
          ? 'O pacote já estava igual ao blueprint. Nada foi alterado.'
          : 'Blueprint restaurado. As edições locais foram substituídas.'
      );
      onSaved?.(next);
    } catch (err) {
      if (err instanceof AgentPackageConflictError) {
        setPendingRestore(err.customizedSections.length > 0 ? err.customizedSections : ['soul']);
        return;
      }
      setError(err instanceof Error ? err.message : 'Erro ao restaurar o blueprint.');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setError(null);
    try {
      const blob = await exportAgentPackage(agentRole);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${agentRole}-package.zip`;
      link.click();
      URL.revokeObjectURL(url);
      setNotice('Pacote exportado em .zip com manifesto e hashes.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao exportar o pacote.');
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await importAgentPackage(agentRole, file);
      applyPackage(next);
      setNotice(`Pacote importado: ${next.references.length} referência(s) e SKILL.md aplicados.`);
      onSaved?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao importar o pacote.');
    } finally {
      setSaving(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const openReference = async (path: string) => {
    setReferenceLoading(true);
    setError(null);
    try {
      const loaded = await fetchAgentReference(agentRole, path);
      setReference(loaded);
      setReferenceDraft(loaded.content_markdown);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar a referência.');
    } finally {
      setReferenceLoading(false);
    }
  };

  const handleCreateReference = async () => {
    const path = newReferencePath.trim().toLowerCase();
    if (!path) return;
    setSaving(true);
    setError(null);
    try {
      const created = await saveAgentReference(agentRole, path, {
        content_markdown: `# ${path.replace(/^references\//, '').replace(/\.md$/, '')}\n\n> **Quando carregar:** quando o assunto aparecer.\n\n## Passos\n1. \n`,
        create_only: true,
      });
      setNewReferencePath('');
      const next = await fetchAgentPackage(agentRole);
      applyPackage(next);
      setTab('references');
      await openReference(created.path);
      setNotice('Referência criada. Edite o conteúdo e salve.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar a referência.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveReference = async () => {
    if (!reference) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await saveAgentReference(agentRole, reference.path, {
        content_markdown: referenceDraft,
        title: reference.title,
        when_to_load: reference.when_to_load,
      });
      setReference({ ...reference, ...saved, content_markdown: referenceDraft });
      const next = await fetchAgentPackage(agentRole);
      applyPackage(next);
      setNotice('Referência salva.');
      onSaved?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar a referência.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteReference = async () => {
    if (!reference) return;
    setSaving(true);
    setError(null);
    setPendingDelete(false);
    try {
      await deleteAgentReference(agentRole, reference.path);
      setReference(null);
      setReferenceDraft('');
      const next = await fetchAgentPackage(agentRole);
      applyPackage(next);
      setNotice('Referência removida.');
      onSaved?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao remover a referência.');
    } finally {
      setSaving(false);
    }
  };

  const counterText = (() => {
    if (tab === 'soul') return `${soul.length} / ${SOUL_LIMIT} caracteres injetados`;
    if (tab === 'memory') return `${memory.length} / ${MEMORY_LIMIT} caracteres injetados`;
    if (tab === 'skill') return `${countLines(skill)} / ${SKILL_LINE_LIMIT} linhas · ${skill.length} / ${SKILL_LIMIT} caracteres`;
    return `${pkg?.references.length ?? 0} / ${REFERENCE_COUNT_LIMIT} referências`;
  })();

  const previewTotals = useMemo(() => {
    const soulChars = Math.min(soul.length, 1_800);
    const memoryChars = Math.min(memory.length, 1_200);
    const skillChars = Math.min(skill.length, 4_000);
    const totalChars = soulChars + memoryChars + skillChars;
    return { soulChars, memoryChars, skillChars, totalChars, tokens: Math.ceil(totalChars / 4) };
  }, [soul, memory, skill]);

  const modalNode = (
    <div
      className="calmon-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="calmon-modal-sheet calmon-core-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-package-modal-title"
      >
        <header className="calmon-core-modal-header">
          <div>
            <p className="calmon-kicker-text">
              <span>Pacote do Especialista</span>
              <span aria-hidden="true"> · </span>
              <span className="mono">{agentRole}</span>
              {pkg?.blueprint && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="tabular-nums">blueprint v{pkg.blueprint.appliedVersion}</span>
                </>
              )}
              {pkg?.readiness.customized && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>editado por você</span>
                </>
              )}
              {pkg?.readiness.outdated && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>blueprint mais novo disponível</span>
                </>
              )}
            </p>
            <h2 id="agent-package-modal-title" className="calmon-core-modal-title">
              {agentName}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ds-btn--icon"
            onClick={onClose}
            aria-label="Fechar editor de pacote"
          >
            <X size={16} />
          </Button>
        </header>

        <div className="calmon-core-tabs" role="tablist" aria-label="Arquivos do pacote">
          {(Object.keys(TAB_LABELS) as PackageTabId[]).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`package-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`package-panel-${id}`}
              className={`calmon-core-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => {
                setTab(id);
                setNotice(null);
              }}
            >
              <FileText size={14} />
              <span>{TAB_LABELS[id]}</span>
            </button>
          ))}
        </div>

        <div className="calmon-core-modal-body">
          {loading ? (
            <div className="calmon-core-loading">
              <Loader2 size={18} className="spin" />
              <span>Carregando o pacote do agente...</span>
            </div>
          ) : error && !pkg ? (
            <div className="calmon-inline-alert is-error" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          ) : pkg ? (
            <>
              <div aria-live="polite">
                {error && (
                  <div className="calmon-inline-alert is-error" role="alert">
                    <AlertCircle size={15} />
                    <span>{error}</span>
                  </div>
                )}
                {notice && (
                  <div className="calmon-inline-alert is-success" role="status">
                    <CheckCircle2 size={15} />
                    <span>{notice}</span>
                  </div>
                )}
              </div>

              <p className="calmon-field-hint" aria-live="polite">
                {counterText}
              </p>

              <div
                id={`package-panel-${tab}`}
                role="tabpanel"
                aria-labelledby={`package-tab-${tab}`}
                className="calmon-core-section"
              >
                {tab === 'soul' && (
                  <label className="calmon-field">
                    <span className="calmon-field-label">SOUL.md — quem o agente é</span>
                    <textarea
                      className="calmon-textarea mono"
                      rows={14}
                      value={soul}
                      onChange={(event) => {
                        setSoul(event.target.value);
                        setNotice(null);
                      }}
                    />
                  </label>
                )}

                {tab === 'memory' && (
                  <label className="calmon-field">
                    <span className="calmon-field-label">MEMORY.md — fatos duráveis e decisões</span>
                    <textarea
                      className="calmon-textarea mono"
                      rows={14}
                      value={memory}
                      onChange={(event) => {
                        setMemory(event.target.value);
                        setNotice(null);
                      }}
                    />
                  </label>
                )}

                {tab === 'skill' && (
                  <>
                    <label className="calmon-field">
                      <span className="calmon-field-label">SKILL.md — procedimento central</span>
                      <textarea
                        className="calmon-textarea mono"
                        rows={16}
                        value={skill}
                        onChange={(event) => {
                          setSkill(event.target.value);
                          setNotice(null);
                        }}
                      />
                    </label>
                    {skillWarnings.length > 0 && (
                      <div className="calmon-inline-alert is-error" role="status">
                        <AlertCircle size={15} />
                        <span>{skillWarnings.join(' ')}</span>
                      </div>
                    )}
                  </>
                )}

                {tab === 'references' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 260px) 1fr', gap: '14px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <input
                          type="text"
                          className="calmon-input mono"
                          placeholder={REFERENCE_PATH_HINT}
                          aria-label="Novo caminho de referência"
                          value={newReferencePath}
                          onChange={(event) => setNewReferencePath(event.target.value)}
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          onClick={handleCreateReference}
                          disabled={saving || !newReferencePath.trim()}
                          aria-label="Criar referência"
                        >
                          <Plus size={13} />
                        </Button>
                      </div>
                      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {pkg.references.map((item) => (
                          <li key={item.path}>
                            <button
                              type="button"
                              className={`calmon-core-tab ${reference?.path === item.path ? 'is-active' : ''}`}
                              style={{ width: '100%', justifyContent: 'flex-start' }}
                              onClick={() => openReference(item.path)}
                            >
                              <span className="mono" style={{ fontSize: '0.75rem' }}>
                                {item.path.replace(/^references\//, '')}
                              </span>
                            </button>
                          </li>
                        ))}
                        {pkg.references.length === 0 && (
                          <li className="calmon-field-hint">Nenhuma referência ainda.</li>
                        )}
                      </ul>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {referenceLoading ? (
                        <div className="calmon-core-loading">
                          <Loader2 size={16} className="spin" />
                          <span>Carregando referência...</span>
                        </div>
                      ) : reference ? (
                        <>
                          <p className="calmon-field-hint mono">
                            {reference.path} · {formatBytes(reference.size_bytes)}
                            {referenceDraft.length > REFERENCE_BYTE_LIMIT ? ' · acima de 256 KB' : ''}
                          </p>
                          <label className="calmon-field">
                            <span className="calmon-field-label">Conteúdo da referência</span>
                            <textarea
                              className="calmon-textarea mono"
                              rows={14}
                              value={referenceDraft}
                              onChange={(event) => setReferenceDraft(event.target.value)}
                            />
                          </label>
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={handleSaveReference}
                              disabled={saving}
                            >
                              <Save size={13} />
                              <span>Salvar referência</span>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setPendingDelete(true)}
                              disabled={saving}
                            >
                              <Trash2 size={13} />
                              <span>Remover</span>
                            </Button>
                          </div>
                        </>
                      ) : (
                        <p className="calmon-field-hint">
                          Escolha uma referência à esquerda ou crie uma nova. Cada arquivo é carregado sob demanda
                          pelo agente.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {previewOpen && (
                <div className="calmon-core-section" aria-live="polite">
                  <p className="calmon-field-label">Pré-visualização do prompt</p>
                  <ul className="calmon-field-hint" style={{ margin: 0, paddingLeft: '18px' }}>
                    <li>SOUL.md sempre carregado: {previewTotals.soulChars} de {soul.length} caracteres.</li>
                    <li>MEMORY.md priorizada: {previewTotals.memoryChars} de {memory.length} caracteres.</li>
                    <li>
                      Corpo do SKILL.md quando ativado: {previewTotals.skillChars} de {skill.length} caracteres.
                    </li>
                    <li>
                      Total estimado: {previewTotals.totalChars} caracteres, cerca de {previewTotals.tokens} tokens.
                    </li>
                    <li>Referências: só entram quando o agente chama a ferramenta read_agent_reference.</li>
                  </ul>
                </div>
              )}

              {pendingRestore && (
                <div className="calmon-inline-alert is-error" role="alert">
                  <AlertCircle size={15} />
                  <span>
                    Edições locais em {pendingRestore.join(', ')}. Restaurar substitui esses arquivos pelo
                    blueprint.
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => runRestore(true)}
                    disabled={saving}
                  >
                    Restaurar mesmo assim
                  </Button>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setPendingRestore(null)}>
                    Cancelar
                  </Button>
                </div>
              )}

              <footer className="calmon-core-modal-footer">
                <span className="calmon-footer-meta">
                  {dirty ? 'Alterações não salvas' : 'Pacote em dia'}
                  {pkg.blueprint ? ` · blueprint v${pkg.blueprint.version}` : ''}
                </span>
                <div className="calmon-core-footer-actions">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={saving}
                  >
                    <Upload size={13} />
                    <span>Importar .zip</span>
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={handleExport} disabled={saving}>
                    <Download size={13} />
                    <span>Exportar .zip</span>
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setPreviewOpen((v) => !v)}>
                    <span>Pré-visualizar prompt</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => runRestore(false)} disabled={saving}>
                    <Undo2 size={13} />
                    <span>Restaurar blueprint</span>
                  </Button>
                  <Button type="button" variant="primary" size="sm" onClick={handleSave} disabled={saving}>
                    {saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                    <span>{saving ? 'Salvando...' : 'Salvar'}</span>
                  </Button>
                </div>
              </footer>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/zip,.zip"
                aria-label="Importar pacote .zip"
                style={{ display: 'none' }}
                onChange={(event) => void handleImportFile(event.target.files?.[0] || null)}
              />
              <ConfirmDialog
                isOpen={pendingDelete && Boolean(reference)}
                title="Remover referência?"
                description={
                  <>
                    O arquivo <strong className="mono">{reference?.path}</strong> será removido deste agente.
                    O agente perde esse conhecimento e ele não volta com “Restaurar blueprint” se o
                    arquivo não existir no blueprint.
                  </>
                }
                confirmLabel="Remover referência"
                isLoading={saving}
                onConfirm={handleDeleteReference}
                onCancel={() => setPendingDelete(false)}
              />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
