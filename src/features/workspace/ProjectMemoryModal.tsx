import React, { useState, useEffect } from 'react';
import { Modal } from '../../shared/common/Modal';
import { BookOpen, Plus, Sparkles, RefreshCw } from 'lucide-react';
import { fetchProjectMemory, saveProjectMemory } from '../../api';
import { notify } from '../../shared/common/Toast';
import { humanizeLabel } from '../../types';
import { Alert, Badge, Button } from '../../components/ui';
import { FormField } from '../../components/ui/layout';
import styles from './ProjectMemoryModal.module.css';

interface ProjectMemoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
}

export const ProjectMemoryModal: React.FC<ProjectMemoryModalProps> = ({
  isOpen,
  onClose,
  projectId,
}) => {
  const [memories, setMemories] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [category, setCategory] = useState('coding_standard');
  const [key, setKey] = useState('');
  const [content, setContent] = useState('');

  const loadMemories = async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const data = await fetchProjectMemory(projectId);
      setMemories(data);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Falha ao carregar memórias do projeto.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && projectId) {
      loadMemories();
    }
  }, [isOpen, projectId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!key.trim() || !content.trim() || saving) return;

    setSaving(true);
    try {
      await saveProjectMemory(projectId, {
        category,
        key: key.trim(),
        content: content.trim(),
      });
      setKey('');
      setContent('');
      await loadMemories();
    } catch (e: any) {
      notify(`Erro ao registrar memória: ${e.message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const getCategoryBadge = (cat: string) => {
    switch (cat) {
      case 'architecture_decision':
        return <Badge tone="accent">Decisão de Arquitetura</Badge>;
      case 'coding_standard':
        return <Badge tone="info">Padrão de Código</Badge>;
      case 'security_policy':
        return <Badge tone="danger">Segurança</Badge>;
      default:
        return <Badge tone="warning">Convenção</Badge>;
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Memória Persistente & Regras do Projeto"
      subtitle={`Regras injetadas ativamente no prompt dos agentes para 'workspace/${projectId}'`}
      icon={<BookOpen size={20} aria-hidden="true" />}
      maxWidth="xl"
    >
      <div className={styles.body}>
        {/* Formulário para Adicionar Nova Memória */}
        <form onSubmit={handleSubmit} className={styles.formCard}>
          <div className={styles.formHeading}>
            <Sparkles size={16} aria-hidden="true" />
            <h4 className={styles.formTitle}>Registrar Nova Regra / Decisão</h4>
          </div>

          <div className={styles.formGrid}>
            <FormField id="project-memory-category" label="Categoria da Regra">
              <select
                id="project-memory-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={styles.control}
              >
                <option value="coding_standard">Padrão de Código (Coding Standard)</option>
                <option value="architecture_decision">Decisão de Arquitetura (ADR)</option>
                <option value="convention">Convenção de Nomes / UI</option>
                <option value="security_policy">Política de Segurança Estrita</option>
              </select>
            </FormField>

            <FormField id="project-memory-key" label="Identificador / Chave (Ex: color_theme)">
              <input
                id="project-memory-key"
                type="text"
                placeholder="Ex: naming_convention ou color_palette"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                className={styles.control}
              />
            </FormField>
          </div>

          <FormField id="project-memory-directive" label="Diretriz / Instrução Detalhada">
            <textarea
              id="project-memory-directive"
              rows={2}
              placeholder="Ex: Use sempre tema dark com verde esmeralda como destaque e validação de formulários."
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className={`${styles.control} ${styles.textarea}`}
            />
          </FormField>

          <div className={styles.formActions}>
            <Button type="submit" disabled={saving || !key.trim() || !content.trim()} variant="primary">
              {saving ? <RefreshCw size={14} className="spin" aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
              Salvar na Memória do Projeto
            </Button>
          </div>
        </form>

        {/* Lista de Memórias Existentes */}
        <div>
          <div className={styles.listHeader}>
            <h4 className={styles.listTitle}>Memórias Ativas ({memories.length})</h4>
            <Button
              type="button"
              onClick={loadMemories}
              variant="ghost"
              size="xs"
              title="Recarregar memórias"
            >
              <RefreshCw size={13} className={loading ? 'spin' : ''} aria-hidden="true" /> Atualizar
            </Button>
          </div>

          {loadError && (
            <Alert tone="danger" className={styles.alertSpacing} title="Não foi possível carregar as memórias">
              {loadError}
            </Alert>
          )}
          {loading ? (
            <div className={styles.loadingBox} role="status">
              <RefreshCw size={20} className="spin" aria-hidden="true" />
              Carregando memórias do projeto...
            </div>
          ) : memories.length === 0 ? (
            <div className={styles.emptyBox}>
              Nenhuma memória ou regra cadastrada para este projeto ainda.
              <span className={styles.emptyHint}>
                Adicione regras de design, arquitetura ou padrões de código acima.
              </span>
            </div>
          ) : (
            <div className={styles.list}>
              {memories.map((m, idx) => (
                <div key={idx} className={styles.memoryCard}>
                  <div className={styles.memoryHead}>
                    <div className={styles.memoryIdentity}>
                      {getCategoryBadge(m.category)}
                      <code className={styles.memoryKey} title={m.key}>
                        {humanizeLabel(m.key)}
                      </code>
                    </div>
                    <span className={styles.memoryDate}>
                      {m.updated_at ? new Date(m.updated_at).toLocaleDateString() : ''}
                    </span>
                  </div>

                  <p className={styles.memoryContent}>{m.content}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};
