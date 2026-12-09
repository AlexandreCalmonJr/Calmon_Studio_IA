import React, { useEffect, useMemo, useState } from 'react';
import { X, BookMarked, Search, Plus, History, Trash2, Check, ArrowRight, Loader2 } from 'lucide-react';
import {
  fetchPromptTemplates,
  createPromptTemplate,
  updatePromptTemplate,
  deletePromptTemplate,
  fetchPromptVersions,
  markPromptTemplateUsed,
} from '../../api';
import { PromptTemplateItem, PromptVersionItem } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

interface PromptLibraryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertPrompt: (renderedPrompt: string) => void;
}

function extractVariablesLocal(template: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const regex = /\{\{\s*([a-zA-Z0-9_.-]{1,48})\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const name = match[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function renderTemplateLocal(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]{1,48})\s*\}\}/g, (full, key: string) => {
    const val = values[key.trim()];
    return val && val.trim().length > 0 ? val : full;
  });
}

export const PromptLibraryModal: React.FC<PromptLibraryModalProps> = ({
  isOpen,
  onClose,
  onInsertPrompt,
}) => {
  const [prompts, setPrompts] = useState<PromptTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [versions, setVersions] = useState<PromptVersionItem[]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [mode, setMode] = useState<'browse' | 'create' | 'edit'>('browse');

  // Form state for create/edit
  const [formTitle, setFormTitle] = useState('');
  const [formCategory, setFormCategory] = useState('Engenharia');
  const [formDescription, setFormDescription] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formChangeNote, setFormChangeNote] = useState('');
  const [saving, setSaving] = useState(false);

  const loadPrompts = async () => {
    setLoading(true);
    try {
      const list = await fetchPromptTemplates();
      setPrompts(list);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
    } catch (err: any) {
      notify(err?.message || 'Erro ao carregar Biblioteca de Prompts.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setMode('browse');
    setShowVersions(false);
    void loadPrompts();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [isOpen, onClose]);

  const categories = useMemo(() => {
    const set = new Set<string>(['Todas']);
    prompts.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set);
  }, [prompts]);

  const filteredPrompts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prompts.filter((p) => {
      if (selectedCategory !== 'Todas' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [prompts, search, selectedCategory]);

  const activePrompt = useMemo(
    () => prompts.find((p) => p.id === selectedId) || filteredPrompts[0] || null,
    [prompts, selectedId, filteredPrompts]
  );

  useEffect(() => {
    setVariableValues({});
    setShowVersions(false);
    setVersions([]);
  }, [activePrompt?.id]);

  if (!isOpen) return null;

  const activeVars = activePrompt ? extractVariablesLocal(activePrompt.content) : [];
  const renderedPreview = activePrompt ? renderTemplateLocal(activePrompt.content, variableValues) : '';

  const handleLoadVersions = async () => {
    if (!activePrompt) return;
    if (showVersions) {
      setShowVersions(false);
      return;
    }
    try {
      const list = await fetchPromptVersions(activePrompt.id);
      setVersions(list);
      setShowVersions(true);
    } catch (err: any) {
      notify(err?.message || 'Erro ao carregar histórico de versões.', 'error');
    }
  };

  const handleStartCreate = () => {
    setFormTitle('');
    setFormCategory('Engenharia');
    setFormDescription('');
    setFormContent('');
    setFormChangeNote('Versão inicial');
    setMode('create');
  };

  const handleStartEdit = () => {
    if (!activePrompt) return;
    setFormTitle(activePrompt.title);
    setFormCategory(activePrompt.category || 'Geral');
    setFormDescription(activePrompt.description || '');
    setFormContent(activePrompt.content);
    setFormChangeNote('');
    setMode('edit');
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim() || !formContent.trim()) {
      notify('Preencha o título e o conteúdo do prompt.', 'warning');
      return;
    }
    setSaving(true);
    try {
      if (mode === 'create') {
        const created = await createPromptTemplate({
          title: formTitle.trim(),
          category: formCategory.trim() || 'Geral',
          description: formDescription.trim(),
          content: formContent.trim(),
          change_note: formChangeNote.trim() || 'Versão inicial',
        });
        setPrompts((prev) => [created, ...prev]);
        setSelectedId(created.id);
        notify(`Prompt "${created.title}" salvo (v1).`, 'success');
      } else if (mode === 'edit' && activePrompt) {
        const updated = await updatePromptTemplate(activePrompt.id, {
          title: formTitle.trim(),
          category: formCategory.trim() || 'Geral',
          description: formDescription.trim(),
          content: formContent.trim(),
          change_note: formChangeNote.trim() || `Atualização v${activePrompt.version + 1}`,
        });
        setPrompts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        notify(`Prompt atualizado para v${updated.version}.`, 'success');
      }
      setMode('browse');
    } catch (err: any) {
      notify(err?.message || 'Erro ao salvar prompt.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!activePrompt) return;
    try {
      await deletePromptTemplate(activePrompt.id);
      const remaining = prompts.filter((p) => p.id !== activePrompt.id);
      setPrompts(remaining);
      setSelectedId(remaining[0]?.id || null);
      notify('Template excluído.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao excluir prompt.', 'error');
    }
  };

  const handleInsert = () => {
    if (!activePrompt) return;
    void markPromptTemplateUsed(activePrompt.id);
    onInsertPrompt(renderedPreview);
    onClose();
  };

  return (
    <div
      role="presentation"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(6, 8, 13, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
        zIndex: 520,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-library-title"
        style={{
          width: '100%',
          maxWidth: '880px',
          height: '82vh',
          maxHeight: '720px',
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-color)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <BookMarked size={18} color="var(--accent-light)" />
            <div>
              <h2 id="prompt-library-title" style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Biblioteca de Prompts
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                Templates versionados com preenchimento automático de variáveis {'{{variável}}'}
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Button type="button" onClick={handleStartCreate}
              variant="primary"
              size="xs">
              <Plus size={13} />
              <span>Novo prompt</span>
            </Button>
            <Button type="button" onClick={onClose}
              variant="ghost"
              size="xs"
              className="ds-btn--icon" aria-label="Fechar biblioteca de prompts">
              <X size={16} />
            </Button>
          </div>
        </div>

        {/* Body Split */}
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '280px 1fr', minHeight: 0 }}>
          {/* Left List */}
          <div
            style={{
              borderRight: '1px solid var(--border-color)',
              display: 'flex',
              flexDirection: 'column',
              padding: '12px',
              gap: '8px',
              minHeight: 0,
              backgroundColor: 'var(--bg-secondary)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 9px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-input)',
              }}
            >
              <Search size={13} color="var(--text-muted)" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar templates…"
                aria-label="Buscar templates de prompt"
                style={{ background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', fontSize: '0.8rem', width: '100%' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
              {categories.map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  variant={selectedCategory === cat ? 'primary' : 'ghost'}
                  size="xs"
                >
                  {cat}
                </Button>
              ))}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {loading ? (
                <div style={{ padding: '16px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>Carregando templates…</div>
              ) : filteredPrompts.length === 0 ? (
                <div style={{ padding: '16px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>Nenhum prompt encontrado.</div>
              ) : (
                filteredPrompts.map((item) => {
                  const active = activePrompt?.id === item.id && mode === 'browse';
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        setMode('browse');
                      }}
                      variant="ghost"
                      size="sm"
                      block
                      className={`ds-btn--start ${active ? 'is-active' : ''}`}
                      style={{
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: '2px',
                        padding: '8px 10px',
                        height: 'auto',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {item.title}
                      </span>
                      <span className="tabular-nums" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        {item.category} · v{item.version} · {item.variables.length} var
                      </span>
                    </Button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Detail or Editor */}
          <div style={{ padding: '16px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {mode === 'create' || mode === 'edit' ? (
              <form onSubmit={handleSaveTemplate} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <h3 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {mode === 'create' ? 'Criar novo template de prompt' : `Editar template (nova v${(activePrompt?.version || 1) + 1})`}
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: '10px' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                    Título
                    <input
                      type="text"
                      required
                      value={formTitle}
                      onChange={(e) => setFormTitle(e.target.value)}
                      placeholder="Ex.: Revisão de PR com foco em performance"
                      className="calmon-input"
                      style={{ fontSize: '0.82rem', padding: '7px 9px' }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                    Categoria
                    <input
                      type="text"
                      value={formCategory}
                      onChange={(e) => setFormCategory(e.target.value)}
                      placeholder="Engenharia"
                      className="calmon-input"
                      style={{ fontSize: '0.82rem', padding: '7px 9px' }}
                    />
                  </label>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Descrição
                  <input
                    type="text"
                    value={formDescription}
                    onChange={(e) => setFormDescription(e.target.value)}
                    placeholder="Quando usar este template"
                    className="calmon-input"
                    style={{ fontSize: '0.8rem', padding: '7px 9px' }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Conteúdo do prompt (use {'{{nome_variavel}}'} para campos preenchíveis)
                  <textarea
                    rows={7}
                    required
                    value={formContent}
                    onChange={(e) => setFormContent(e.target.value)}
                    placeholder="Analise {{modulo}} considerando {{criterio}} e proponha melhorias práticas."
                    className="calmon-input"
                    style={{ fontSize: '0.82rem', padding: '9px 10px', fontFamily: 'var(--font-mono)', lineHeight: 1.5 }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Nota desta versão
                  <input
                    type="text"
                    value={formChangeNote}
                    onChange={(e) => setFormChangeNote(e.target.value)}
                    placeholder="Ex.: Adicionado critério de segurança"
                    className="calmon-input"
                    style={{ fontSize: '0.8rem', padding: '7px 9px' }}
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                  <Button type="button" onClick={() => setMode('browse')}
                    variant="secondary"
                    size="sm">
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={saving}
                    variant="primary"
                    size="sm">
                    {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                    <span>Salvar versão</span>
                  </Button>
                </div>
              </form>
            ) : activePrompt ? (
              <>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {activePrompt.title}
                    </h3>
                    <div className="tabular-nums" style={{ marginTop: '3px', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                      {activePrompt.category} · v{activePrompt.version} · {activePrompt.usage_count} usos
                    </div>
                    {activePrompt.description && (
                      <p style={{ margin: '6px 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        {activePrompt.description}
                      </p>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <Button type="button" onClick={handleLoadVersions}
                      variant="secondary"
                      size="xs">
                      <History size={12} />
                      <span>Versões</span>
                    </Button>
                    <Button type="button" onClick={handleStartEdit}
                      variant="secondary"
                      size="xs">
                      Editar
                    </Button>
                    <Button type="button" onClick={handleDelete}
                      variant="danger-ghost"
                      size="xs"
                      className="ds-btn--icon" aria-label={`Excluir prompt ${activePrompt.title}`}>
                      <Trash2 size={13} />
                    </Button>
                  </div>
                </div>

                {activeVars.length > 0 && (
                  <div
                    style={{
                      padding: '12px',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: 'var(--bg-secondary)',
                      border: '1px solid var(--border-color)',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                      gap: '10px',
                    }}
                  >
                    {activeVars.map((varName) => (
                      <label
                        key={varName}
                        style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}
                      >
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-light)' }}>{`{{${varName}}}`}</span>
                        <input
                          type="text"
                          value={variableValues[varName] || ''}
                          onChange={(e) => setVariableValues((prev) => ({ ...prev, [varName]: e.target.value }))}
                          placeholder={`Valor para ${varName}`}
                          className="calmon-input"
                          style={{ fontSize: '0.8rem', padding: '6px 9px' }}
                        />
                      </label>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Pré-visualização pronta para envio
                  </span>
                  <div
                    data-testid="prompt-rendered-preview"
                    style={{
                      padding: '12px',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: '0.82rem',
                      lineHeight: 1.55,
                      color: 'var(--text-primary)',
                      whiteSpace: 'pre-wrap',
                      minHeight: '96px',
                    }}
                  >
                    {renderedPreview}
                  </div>
                </div>

                {showVersions && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '6px', borderTop: '1px solid var(--border-subtle)' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Histórico de versões ({versions.length})
                    </span>
                    {versions.map((v) => (
                      <div
                        key={v.id}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '6px',
                          backgroundColor: 'var(--bg-secondary)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: '0.74rem',
                        }}
                      >
                        <div className="tabular-nums" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                          v{v.version_number} · {v.change_note || 'Alteração'}
                        </div>
                        <div style={{ color: 'var(--text-muted)', marginTop: '2px', whiteSpace: 'pre-wrap' }}>
                          {v.content.slice(0, 180)}
                          {v.content.length > 180 ? '…' : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'auto' }}>
                  <Button type="button" onClick={handleInsert}
                    variant="primary"
                    size="sm">
                    <span>Inserir no chat</span>
                    <ArrowRight size={14} />
                  </Button>
                </div>
              </>
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                Selecione um template à esquerda ou crie um novo prompt versionado.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
