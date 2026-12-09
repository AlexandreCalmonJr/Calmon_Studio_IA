import React, { useEffect, useState } from 'react';
import { X, FolderKanban, Plus, Trash2, FileText, Upload, Check, Loader2 } from 'lucide-react';
import {
  createStudioProject,
  updateStudioProject,
  deleteStudioProject,
  fetchStudioProjectDetail,
  addStudioProjectDocument,
  uploadStudioProjectFile,
  deleteStudioProjectDocument,
} from '../../api';
import { StudioProjectItem, StudioProjectDocumentItem } from '../../types';
import { FormattedChatModel } from '../../services/chat/chatModels';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

interface StudioProjectModalProps {
  isOpen: boolean;
  project: StudioProjectItem | null;
  availableModels?: FormattedChatModel[];
  onClose: () => void;
  onSaved: (project: StudioProjectItem) => void;
  onDeleted?: (projectId: string) => void;
}

const COLOR_SWATCHES = ['#3b82f6', '#6366f1', '#10b981', '#f59e0b', '#ec4899', '#14b8a6'];

export const StudioProjectModal: React.FC<StudioProjectModalProps> = ({
  isOpen,
  project,
  availableModels = [],
  onClose,
  onSaved,
  onDeleted,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemInstructions, setSystemInstructions] = useState('');
  const [defaultModel, setDefaultModel] = useState('auto');
  const [color, setColor] = useState('#3b82f6');
  const [documents, setDocuments] = useState<StudioProjectDocumentItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');
  const [addingDoc, setAddingDoc] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (project) {
      setName(project.name || '');
      setDescription(project.description || '');
      setSystemInstructions(project.system_instructions || '');
      setDefaultModel(project.default_model || 'auto');
      setColor(project.color || '#3b82f6');
      setSavedProjectId(project.id);
      setLoadingDocs(true);
      fetchStudioProjectDetail(project.id)
        .then((detail) => {
          setDocuments(Array.isArray(detail.documents) ? detail.documents : []);
        })
        .catch(() => {
          setDocuments([]);
        })
        .finally(() => setLoadingDocs(false));
    } else {
      setName('');
      setDescription('');
      setSystemInstructions('');
      setDefaultModel('auto');
      setColor('#3b82f6');
      setDocuments([]);
      setSavedProjectId(null);
    }
    setDocTitle('');
    setDocContent('');
  }, [isOpen, project]);

  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const activeId = project?.id || savedProjectId;

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = name.trim();
    if (!cleanedName) {
      notify('Informe um nome para o Projeto do Estúdio.', 'warning');
      return;
    }
    setSaving(true);
    try {
      let result: StudioProjectItem;
      if (activeId) {
        result = await updateStudioProject(activeId, {
          name: cleanedName,
          description: description.trim(),
          system_instructions: systemInstructions.trim(),
          default_model: defaultModel,
          color,
        });
        notify(`Projeto "${result.name}" atualizado.`, 'success');
      } else {
        result = await createStudioProject({
          name: cleanedName,
          description: description.trim(),
          system_instructions: systemInstructions.trim(),
          default_model: defaultModel,
          color,
        });
        setSavedProjectId(result.id);
        notify(`Projeto "${result.name}" criado com sucesso.`, 'success');
      }

      // Se o usuário já preencheu um documento inicial ao criar o projeto, anexa automaticamente
      if (docTitle.trim() && docContent.trim()) {
        const createdDoc = await addStudioProjectDocument(result.id, {
          title: docTitle.trim(),
          content: docContent.trim(),
          source_type: 'note',
        });
        setDocuments((prev) => [createdDoc, ...prev]);
        setDocTitle('');
        setDocContent('');
        result = { ...result, document_count: (result.document_count || 0) + 1 };
      }

      onSaved(result);
      onClose();
    } catch (err: any) {
      notify(err?.message || 'Erro ao salvar Projeto do Estúdio.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddDocument = async () => {
    if (!docTitle.trim() || !docContent.trim()) {
      notify('Informe o título e o conteúdo do documento de contexto.', 'warning');
      return;
    }
    setAddingDoc(true);
    try {
      let targetProjectId = activeId;
      if (!targetProjectId) {
        if (!name.trim()) {
          notify('Informe primeiro o nome do projeto antes de anexar documentos.', 'warning');
          setAddingDoc(false);
          return;
        }
        const created = await createStudioProject({
          name: name.trim(),
          description: description.trim(),
          system_instructions: systemInstructions.trim(),
          default_model: defaultModel,
          color,
        });
        targetProjectId = created.id;
        setSavedProjectId(created.id);
        onSaved(created);
      }

      const added = await addStudioProjectDocument(targetProjectId, {
        title: docTitle.trim(),
        content: docContent.trim(),
        source_type: 'note',
      });
      setDocuments((prev) => [added, ...prev]);
      setDocTitle('');
      setDocContent('');
      notify(`Documento "${added.title}" adicionado à base do projeto.`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao adicionar documento.', 'error');
    } finally {
      setAddingDoc(false);
    }
  };

  const handleUploadProjectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      notify('Limite máximo de 10 MB por arquivo (PDF, DOCX ou texto).', 'warning');
      return;
    }

    setUploadingFile(true);
    try {
      let targetProjectId = activeId;
      if (!targetProjectId) {
        if (!name.trim()) {
          notify('Informe primeiro o nome do projeto antes de enviar PDF/DOCX.', 'warning');
          setUploadingFile(false);
          return;
        }
        const created = await createStudioProject({
          name: name.trim(),
          description: description.trim(),
          system_instructions: systemInstructions.trim(),
          default_model: defaultModel,
          color,
        });
        targetProjectId = created.id;
        setSavedProjectId(created.id);
        onSaved(created);
      }

      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Não foi possível ler o arquivo selecionado.'));
        reader.readAsDataURL(file);
      });

      const uploaded = await uploadStudioProjectFile(targetProjectId, {
        filename: file.name,
        mime_type: file.type || undefined,
        data_base64: dataBase64,
      });

      setDocuments((prev) => [uploaded.document, ...prev]);
      notify(
        `Documento "${uploaded.document.title}" indexado (${uploaded.chunks_indexed} trecho(s) vetoriais).`,
        'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Erro ao processar e indexar o arquivo enviado.', 'error');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleRemoveDocument = async (docId: string) => {
    if (!activeId) return;
    try {
      await deleteStudioProjectDocument(activeId, docId);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      notify('Documento removido do projeto.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao remover documento.', 'error');
    }
  };

  const handleDeleteProject = async () => {
    if (!activeId) return;
    try {
      await deleteStudioProject(activeId);
      notify('Projeto excluído.', 'success');
      onDeleted?.(activeId);
      onClose();
    } catch (err: any) {
      notify(err?.message || 'Erro ao excluir projeto.', 'error');
    }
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
        zIndex: 500,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-project-modal-title"
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '88vh',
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
            <FolderKanban size={18} color={color} />
            <div>
              <h2 id="studio-project-modal-title" style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {activeId ? 'Configurar Projeto do Estúdio' : 'Novo Projeto do Estúdio'}
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                Instruções permanentes, modelo padrão e documentos RAG com citações automáticas
              </p>
            </div>
          </div>
          <Button
            type="button"
            onClick={onClose}
            variant="ghost"
            size="xs"
            className="ds-btn--icon"
            aria-label="Fechar modal de projeto"
          >
            <X size={16} />
          </Button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSaveProject}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '12px', alignItems: 'end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              Nome do projeto
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Arquitetura SaaS Q3"
                className="calmon-input"
                style={{ fontSize: '0.84rem', padding: '8px 10px' }}
              />
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Cor</span>
              <div style={{ display: 'flex', gap: '6px', paddingBottom: '4px' }}>
                {COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={`Cor ${swatch}`}
                    style={{
                      width: '22px',
                      height: '22px',
                      borderRadius: '6px',
                      backgroundColor: swatch,
                      border: color === swatch ? '2px solid var(--text-primary)' : '1px solid transparent',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', gap: '12px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              Descrição curta
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Objetivo ou domínio das conversas"
                className="calmon-input"
                style={{ fontSize: '0.82rem', padding: '8px 10px' }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              Modelo padrão
              <select
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="calmon-input"
                style={{ fontSize: '0.82rem', padding: '8px 10px' }}
              >
                <option value="auto">Automático (Agente)</option>
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
            Instruções permanentes do projeto (System Prompt)
            <textarea
              rows={3}
              value={systemInstructions}
              onChange={(e) => setSystemInstructions(e.target.value)}
              placeholder="Ex.: Responda sempre em português objetivo, priorize padrões OWASP e cite os documentos anexados usando [1], [2]."
              className="calmon-input"
              style={{ fontSize: '0.82rem', padding: '8px 10px', resize: 'vertical', lineHeight: 1.5 }}
            />
          </label>

          {/* Documentos RAG do Projeto */}
          <div
            style={{
              padding: '12px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-color)',
              backgroundColor: 'var(--bg-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                Base vetorial do projeto ({documents.length})
              </span>
              <label
                className="ds-btn ds-btn--secondary ds-btn--xs"
                style={{ cursor: uploadingFile ? 'wait' : 'pointer', opacity: uploadingFile ? 0.7 : 1 }}
              >
                {uploadingFile ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                <span>{uploadingFile ? 'Extraindo e vetorizando…' : 'Carregar PDF / DOCX / TXT'}</span>
                <input
                  type="file"
                  disabled={uploadingFile}
                  accept=".pdf,.docx,.txt,.md,.markdown,.json,.csv,.ts,.tsx,.js,.py,.sql,.yaml,.yml"
                  aria-label="Carregar arquivo PDF, DOCX ou texto para o projeto"
                  style={{ display: 'none' }}
                  onChange={(ev) => void handleUploadProjectFile(ev)}
                />
              </label>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <input
                type="text"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder="Título do documento ou nota de contexto"
                aria-label="Título do documento do projeto"
                className="calmon-input"
                style={{ fontSize: '0.8rem', padding: '7px 9px' }}
              />
              <textarea
                rows={3}
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                placeholder="Cole especificações, requisitos, trechos de código ou políticas que o chat deve citar automaticamente..."
                aria-label="Conteúdo do documento do projeto"
                className="calmon-input"
                style={{ fontSize: '0.78rem', padding: '7px 9px', resize: 'vertical' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button
                  type="button"
                  onClick={handleAddDocument}
                  disabled={addingDoc || !docTitle.trim() || !docContent.trim()}
                  variant="secondary"
                  size="xs"
                >
                  {addingDoc ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                  <span>Anexar documento ao projeto</span>
                </Button>
              </div>
            </div>

            {loadingDocs ? (
              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>Carregando documentos…</div>
            ) : documents.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '160px', overflowY: 'auto' }}>
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      backgroundColor: 'var(--bg-primary)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: '0.76rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flexWrap: 'wrap' }}>
                      <FileText size={13} color="var(--accent-light)" style={{ flexShrink: 0 }} />
                      <span style={{ color: 'var(--text-primary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '240px' }}>
                        {doc.title}
                      </span>
                      <span className="tabular-nums" style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>
                        {String(doc.source_type || 'doc').toUpperCase()} · {(doc.size_bytes / 1024).toFixed(1)} KB
                        {typeof doc.chunk_count === 'number' && doc.chunk_count > 0
                          ? ` · ${doc.chunk_count} ${doc.chunk_count === 1 ? 'trecho' : 'trechos'} · ${
                              doc.embedding_model === 'gemini-embedding-2' ? 'Gemini Vetorial' : 'Vetorizado'
                            }`
                          : ''}
                      </span>
                    </div>
                    <Button
                      type="button"
                      onClick={() => handleRemoveDocument(doc.id)}
                      variant="danger-ghost"
                      size="xs"
                      className="ds-btn--icon"
                      aria-label={`Remover documento ${doc.title}`}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                Nenhum documento anexado ainda. Os trechos relevantes entram automaticamente no contexto das conversas deste projeto.
              </div>
            )}
          </div>

          {/* Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              paddingTop: '8px',
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              {activeId && (
                <Button
                  type="button"
                  onClick={handleDeleteProject}
                  variant="danger-ghost"
                  size="sm"
                >
                  <Trash2 size={14} />
                  <span>Excluir projeto</span>
                </Button>
              )}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <Button type="button" onClick={onClose}
                variant="secondary"
                size="sm">
                Cancelar
              </Button>
              <Button type="submit" disabled={saving}
                variant="primary"
                size="sm">
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                <span>{saving ? 'Salvando…' : 'Salvar projeto'}</span>
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
