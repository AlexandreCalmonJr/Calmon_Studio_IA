import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Cpu,
  Edit3,
  Layers,
  Loader2,
  Package,
  Plus,
  Save,
  Server,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  ALL_MODULAR_TABS_CATALOG,
  MODULAR_TAB_LABEL_MAP,
  MODULE_PACK_CATEGORY_LABELS,
  normalizePackSlug,
  type CustomPackDraftInput,
  type ModulePackCategory,
  type ModulePackDefinition,
  type PackBundledAgentSpec,
  type PackStudyTrackSpec,
} from '../../services/store/modulePackEngine';
import { KNOWN_MCP_SERVERS } from '../../services/agents/agentCoreEngine';
import {
  deleteAdminCustomPack,
  fetchAdminCustomPacks,
  saveAdminCustomPack,
} from '../../services/api/packs';
import { PackStudioUpdatesPanel } from './PackStudioUpdatesPanel';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Input,
  Segmented,
  Select,
  Textarea,
} from '../../components/ui';
import { FormField, Page, PageHeader, Section } from '../../components/ui/layout';
import styles from './PackStudioAdminView.module.css';

interface PackStudioAdminViewProps {
  onNavigate: (tab: string) => void;
}

interface AgentDraftRow {
  proper_name: string;
  name: string;
  handle: string;
  role: string;
  mission: string;
  preferred_model: string;
  autonomy_level: PackBundledAgentSpec['autonomy_level'];
  skillsCsv: string;
}

interface StudyTrackDraftRow {
  title: string;
  level: PackStudyTrackSpec['level'];
  summary: string;
  markdown_content: string;
}

const EMPTY_AGENT_ROW: AgentDraftRow = {
  proper_name: '',
  name: '',
  handle: '',
  role: '',
  mission: '',
  preferred_model: 'auto',
  autonomy_level: 'ask_approval',
  skillsCsv: '',
};

const EMPTY_TRACK_ROW: StudyTrackDraftRow = {
  title: '',
  level: 'intermediario',
  summary: '',
  markdown_content: '',
};

type StudioTab = 'identity' | 'modules' | 'agents' | 'skills' | 'updates';

export const PackStudioAdminView: React.FC<PackStudioAdminViewProps> = ({ onNavigate }) => {
  const [customPacks, setCustomPacks] = useState<ModulePackDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Estado do formulário do pacote
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [packId, setPackId] = useState('');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<ModulePackCategory>('engineering');
  const [version, setVersion] = useState('1.0.0');
  const [selectedTabs, setSelectedTabs] = useState<string[]>(['backend_studio', 'coding']);
  const [selectedMcp, setSelectedMcp] = useState<string[]>(['mcp_local_workspace']);
  const [skillsCsv, setSkillsCsv] = useState('Arquitetura Modular, Automação');
  const [workflowsCsv, setWorkflowsCsv] = useState('Revisão Contínua do Módulo');
  const [agents, setAgents] = useState<AgentDraftRow[]>([
    {
      proper_name: 'Kael',
      name: 'Especialista do Pacote',
      handle: '@kael',
      role: 'custom_specialist',
      mission: 'Executar tarefas técnicas especializadas com núcleo dedicado.',
      preferred_model: 'auto',
      autonomy_level: 'ask_approval',
      skillsCsv: 'Arquitetura Modular',
    },
  ]);
  const [studyTracks, setStudyTracks] = useState<StudyTrackDraftRow[]>([]);
  const [studioTab, setStudioTab] = useState<StudioTab>('identity');

  const loadCustomPacks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminCustomPacks();
      setCustomPacks(data.custom_packs || []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os pacotes personalizados.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCustomPacks();
  }, [loadCustomPacks]);

  const groupedTabs = useMemo(() => {
    const groups = new Map<string, Array<{ id: string; label: string }>>();
    for (const item of ALL_MODULAR_TABS_CATALOG) {
      const list = groups.get(item.group) || [];
      list.push({ id: item.id, label: item.label });
      groups.set(item.group, list);
    }
    return Array.from(groups.entries());
  }, []);

  const derivedSlug = useMemo(() => {
    return normalizePackSlug(packId || name || 'meu_pacote');
  }, [packId, name]);

  const resetForm = () => {
    setEditingPackId(null);
    setName('');
    setPackId('');
    setTagline('');
    setDescription('');
    setCategory('engineering');
    setVersion('1.0.0');
    setSelectedTabs(['backend_studio', 'coding']);
    setSelectedMcp(['mcp_local_workspace']);
    setSkillsCsv('Arquitetura Modular, Automação');
    setWorkflowsCsv('Revisão Contínua do Módulo');
    setAgents([
      {
        proper_name: 'Kael',
        name: 'Especialista do Pacote',
        handle: '@kael',
        role: 'custom_specialist',
        mission: 'Executar tarefas técnicas especializadas com núcleo dedicado.',
        preferred_model: 'auto',
        autonomy_level: 'ask_approval',
        skillsCsv: 'Arquitetura Modular',
      },
    ]);
    setStudyTracks([]);
    setError(null);
  };

  const loadPackIntoForm = (pack: ModulePackDefinition) => {
    setEditingPackId(pack.id);
    setName(pack.name);
    setPackId(pack.id);
    setTagline(pack.tagline);
    setDescription(pack.description);
    setCategory(pack.category);
    setVersion(pack.version);
    setSelectedTabs([...pack.tabs]);
    setSelectedMcp(pack.mcp_presets.length > 0 ? [...pack.mcp_presets] : ['mcp_local_workspace']);
    setSkillsCsv(pack.skills.join(', '));
    setWorkflowsCsv(pack.workflows.join(', '));
    setAgents(
      pack.agents.map((ag) => ({
        proper_name: ag.proper_name,
        name: ag.name,
        handle: ag.handle,
        role: ag.role,
        mission: ag.mission,
        preferred_model: ag.preferred_model,
        autonomy_level: ag.autonomy_level,
        skillsCsv: ag.installed_skills.join(', '),
      }))
    );
    setStudyTracks(
      pack.study_tracks.map((tr) => ({
        title: tr.title,
        level: tr.level,
        summary: tr.summary,
        markdown_content: tr.markdown_content,
      }))
    );
    setFeedback(`Editando pacote "${pack.name}" (${pack.id}).`);
    setError(null);
  };

  const toggleTab = (tabId: string) => {
    setSelectedTabs((prev) =>
      prev.includes(tabId) ? prev.filter((id) => id !== tabId) : [...prev, tabId]
    );
  };

  const toggleMcp = (mcpId: string) => {
    setSelectedMcp((prev) =>
      prev.includes(mcpId) ? prev.filter((id) => id !== mcpId) : [...prev, mcpId]
    );
  };

  const updateAgentRow = (index: number, patch: Partial<AgentDraftRow>) => {
    setAgents((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const updateTrackRow = (index: number, patch: Partial<StudyTrackDraftRow>) => {
    setStudyTracks((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (name.trim().length < 3) {
      setError('Informe um nome de pacote com pelo menos 3 caracteres.');
      return;
    }

    const invalidAgents = agents.filter(
      (ag) => (ag.proper_name.trim() || ag.name.trim()) && !ag.role.trim()
    );
    if (invalidAgents.length > 0) {
      setError('Todo agente do pacote precisa de um papel (role) preenchido.');
      return;
    }

    const payload: CustomPackDraftInput = {
      id: editingPackId || derivedSlug,
      name: name.trim(),
      tagline: tagline.trim(),
      description: description.trim(),
      category,
      version: version.trim() || '1.0.0',
      tabs: selectedTabs,
      mcp_presets: selectedMcp,
      skills: skillsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      workflows: workflowsCsv
        .split(',')
        .map((w) => w.trim())
        .filter(Boolean),
      agents: agents
        .filter((ag) => ag.proper_name.trim() || ag.name.trim())
        .map((ag) => ({
          proper_name: ag.proper_name.trim() || ag.name.trim(),
          name: ag.name.trim() || ag.proper_name.trim(),
          handle: ag.handle.trim(),
          role: ag.role.trim(),
          mission: ag.mission.trim(),
          preferred_model: ag.preferred_model.trim() || 'gemini-2.5-flash',
          autonomy_level: ag.autonomy_level,
          installed_skills: ag.skillsCsv
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        })),
      study_tracks: studyTracks
        .filter((tr) => tr.title.trim().length >= 3)
        .map((tr) => ({
          title: tr.title.trim(),
          level: tr.level,
          summary: tr.summary.trim(),
          markdown_content: tr.markdown_content,
        })),
    };

    setSaving(true);
    try {
      const res = await saveAdminCustomPack(payload, editingPackId);
      setCustomPacks(res.custom_packs || []);
      setFeedback(
        editingPackId
          ? `Pacote "${payload.name}" atualizado e publicado imediatamente na Loja de Pacotes.`
          : `Pacote "${payload.name}" criado e publicado na Loja de Pacotes! Você já pode instalá-lo em 1 clique.`
      );
      if (!editingPackId && res.pack?.id) {
        setEditingPackId(res.pack.id);
        setPackId(res.pack.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar o pacote personalizado.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (idToDelete: string) => {
    setDeletingId(idToDelete);
    setError(null);
    setFeedback(null);
    try {
      const res = await deleteAdminCustomPack(idToDelete);
      setCustomPacks(res.custom_packs || []);
      setConfirmDeleteId(null);
      if (editingPackId === idToDelete) {
        resetForm();
      }
      setFeedback(`Pacote "${idToDelete}" excluído do Estúdio e da Loja.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao excluir pacote personalizado.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Page width="wide" className={styles.view}>
      <PageHeader
        icon={<Package size={18} aria-hidden="true" />}
        title="Estúdio de Pacotes & Módulos"
        subtitle="Monte pacotes completos sob medida combinando telas da navegação lateral, agentes especialistas com núcleo próprio, habilidades, presets MCP e trilhas de estudo. Tudo publicado aqui aparece imediatamente na Loja de Pacotes."
        meta={[
          <span key="published-count" className={styles.metaCount}>
            {customPacks.length} publicado(s)
          </span>,
        ]}
        actions={
          <div className={styles.headerActions}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onNavigate('brain_server')}
            >
              <Server size={14} aria-hidden="true" />
              <span>Cérebros &amp; Servidor</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onNavigate('store')}
            >
              <Package size={14} aria-hidden="true" />
              <span>Ver na Loja de Pacotes</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
              <Plus size={14} aria-hidden="true" />
              <span>Novo Pacote</span>
            </Button>
          </div>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {feedback && <Alert tone="success">{feedback}</Alert>}

      <Segmented
        options={[
          { id: 'identity', label: '1. Identidade' },
          { id: 'modules', label: `2. Módulos (${selectedTabs.length})` },
          { id: 'agents', label: `3. Agentes (${agents.length})` },
          { id: 'skills', label: '4. Skills & Trilhas' },
          { id: 'updates', label: 'Atualizações' },
        ]}
        value={studioTab}
        onChange={(next) => setStudioTab(next as StudioTab)}
        aria-label="Etapas do Estúdio de Pacotes"
        className={styles.studioTabs}
      />

      {studioTab === 'updates' && (
        <PackStudioUpdatesPanel
          onUpdateApplied={(res) => {
            setError(null);
            setFeedback(res.message);
            if (res.custom_packs) {
              setCustomPacks(res.custom_packs);
            }
          }}
          onError={(msg) => setError(msg)}
        />
      )}

      {studioTab !== 'updates' && (
        <div className={styles.studioLayout}>
          {/* Coluna Principal: Formulário Construtor */}
          <form className={styles.studioForm} onSubmit={handleSubmit}>
            {studioTab === 'identity' && (
              <Section
                panel
                headingLevel={2}
                icon={<Wrench size={16} aria-hidden="true" />}
                title="1. Identidade & Metadados do Pacote"
              >
                <div className={styles.formGrid2}>
                  <FormField id="pack-studio-name" label="Nome do Pacote" required>
                    <Input
                      id="pack-studio-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ex.: Pacote Dados & Analytics"
                    />
                  </FormField>

                  <FormField id="pack-studio-id" label="Identificador (Slug)">
                    <Input
                      id="pack-studio-id"
                      type="text"
                      className={styles.monoInput}
                      disabled={Boolean(editingPackId)}
                      value={packId}
                      onChange={(e) => setPackId(e.target.value)}
                      placeholder={derivedSlug || 'dados_analytics'}
                    />
                  </FormField>

                  <FormField id="pack-studio-category" label="Categoria">
                    <Select
                      id="pack-studio-category"
                      value={category}
                      onChange={(e) => setCategory(e.target.value as ModulePackCategory)}
                    >
                      {(Object.keys(MODULE_PACK_CATEGORY_LABELS) as ModulePackCategory[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {MODULE_PACK_CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </Select>
                  </FormField>

                  <FormField id="pack-studio-version" label="Versão">
                    <Input
                      id="pack-studio-version"
                      type="text"
                      className={styles.monoInput}
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      placeholder="1.0.0"
                    />
                  </FormField>
                </div>

                <FormField id="pack-studio-tagline" label="Resumo curto (Tagline)">
                  <Input
                    id="pack-studio-tagline"
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="Ex.: Agentes de SQL, modelagem de dados e relatórios executivos."
                  />
                </FormField>

                <FormField id="pack-studio-desc" label="Descrição completa">
                  <Textarea
                    id="pack-studio-desc"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Descreva o que este pacote desbloqueia, para quem é indicado e quais fluxos automatiza."
                  />
                </FormField>
              </Section>
            )}

            {studioTab === 'modules' && (
              <Section
                panel
                headingLevel={2}
                icon={<Layers size={16} aria-hidden="true" />}
                title={`2. Módulos Desbloqueados na Barra Lateral (${selectedTabs.length})`}
              >
                <div className={styles.tabGroups}>
                  {groupedTabs.map(([groupName, items]) => (
                    <div key={groupName} className={styles.tabGroup}>
                      <span className={styles.specLabel}>{groupName}</span>
                      <div className={styles.checkList}>
                        {items.map((tab) => (
                          <Checkbox
                            key={tab.id}
                            checked={selectedTabs.includes(tab.id)}
                            onChange={() => toggleTab(tab.id)}
                            label={tab.label}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {studioTab === 'agents' && (
              <Section
                panel
                headingLevel={2}
                icon={<Cpu size={16} aria-hidden="true" />}
                title={`3. Agentes Inclusos com Núcleo Próprio (${agents.length})`}
                actions={
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAgents((prev) => [...prev, { ...EMPTY_AGENT_ROW }])}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Adicionar Agente</span>
                  </Button>
                }
              >
                <div className={styles.repeaters}>
                  {agents.map((ag, idx) => (
                    <div key={idx} className={styles.repeaterCard}>
                      <div className={styles.repeaterHead}>
                        <strong>Agente #{idx + 1}</strong>
                        <Badge tone={ag.role.trim() ? 'success' : 'danger'}>
                          {ag.role.trim() ? 'OK' : 'Sem role'}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setAgents((prev) => [...prev, { ...prev[idx] }])}
                        >
                          Duplicar
                        </Button>
                        {agents.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={styles.dangerTextBtn}
                            aria-label={`Remover agente ${idx + 1}`}
                            onClick={() => setAgents((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            <span>Remover</span>
                          </Button>
                        )}
                      </div>

                      <div className={styles.formGrid2}>
                        <FormField id={`studio-ag-proper-${idx}`} label="Nome próprio">
                          <Input
                            id={`studio-ag-proper-${idx}`}
                            type="text"
                            value={ag.proper_name}
                            onChange={(e) => updateAgentRow(idx, { proper_name: e.target.value })}
                            placeholder="Ex.: Lumen"
                          />
                        </FormField>
                        <FormField id={`studio-ag-handle-${idx}`} label="@Handle">
                          <Input
                            id={`studio-ag-handle-${idx}`}
                            type="text"
                            className={styles.monoInput}
                            value={ag.handle}
                            onChange={(e) => updateAgentRow(idx, { handle: e.target.value })}
                            placeholder="@lumen"
                          />
                        </FormField>
                        <FormField id={`studio-ag-title-${idx}`} label="Especialidade / Cargo">
                          <Input
                            id={`studio-ag-title-${idx}`}
                            type="text"
                            value={ag.name}
                            onChange={(e) => updateAgentRow(idx, { name: e.target.value })}
                            placeholder="Ex.: Analista de Dados & SQL"
                          />
                        </FormField>
                        <FormField id={`studio-ag-model-${idx}`} label="Modelo Preferido">
                          <Input
                            id={`studio-ag-model-${idx}`}
                            type="text"
                            className={styles.monoInput}
                            value={ag.preferred_model}
                            onChange={(e) => updateAgentRow(idx, { preferred_model: e.target.value })}
                            placeholder="gemini-2.5-flash"
                          />
                        </FormField>
                      </div>

                      <FormField id={`studio-ag-mission-${idx}`} label="Missão do Agente">
                        <Input
                          id={`studio-ag-mission-${idx}`}
                          type="text"
                          value={ag.mission}
                          onChange={(e) => updateAgentRow(idx, { mission: e.target.value })}
                          placeholder="Descreva o foco e responsabilidade deste especialista."
                        />
                      </FormField>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {studioTab === 'skills' && (
              <Section
                panel
                headingLevel={2}
                icon={<BookOpen size={16} aria-hidden="true" />}
                title="4. Habilidades, MCPs & Trilhas de Estudo"
              >
                <div className={styles.formGrid2}>
                  <FormField id="pack-studio-skills" label="Skills do Pacote (separadas por vírgula)">
                    <Input
                      id="pack-studio-skills"
                      type="text"
                      value={skillsCsv}
                      onChange={(e) => setSkillsCsv(e.target.value)}
                    />
                  </FormField>
                  <FormField
                    id="pack-studio-workflows"
                    label="Fluxos Sugeridos (separados por vírgula)"
                  >
                    <Input
                      id="pack-studio-workflows"
                      type="text"
                      value={workflowsCsv}
                      onChange={(e) => setWorkflowsCsv(e.target.value)}
                    />
                  </FormField>
                </div>

                <div className={styles.mcpBlock}>
                  <span className={styles.specLabel}>Presets MCP habilitados</span>
                  <div className={styles.mcpGrid}>
                    {KNOWN_MCP_SERVERS.map((srv) => (
                      <Checkbox
                        key={srv.id}
                        checked={selectedMcp.includes(srv.id)}
                        onChange={() => toggleMcp(srv.id)}
                        label={srv.label}
                      />
                    ))}
                  </div>
                </div>

                <div className={styles.tracksHead}>
                  <span className={styles.specLabel}>
                    Trilhas de Estudo enviadas para Conhecimento ({studyTracks.length})
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setStudyTracks((prev) => [...prev, { ...EMPTY_TRACK_ROW }])}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Adicionar Trilha</span>
                  </Button>
                </div>

                {studyTracks.length > 0 && (
                  <div className={styles.repeaters}>
                    {studyTracks.map((tr, idx) => (
                      <div key={idx} className={styles.repeaterCard}>
                        <div className={styles.repeaterHead}>
                          <strong>Trilha #{idx + 1}</strong>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={styles.dangerTextBtn}
                            onClick={() => setStudyTracks((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            <span>Remover</span>
                          </Button>
                        </div>
                        <div className={styles.formGrid2}>
                          <FormField id={`studio-tr-title-${idx}`} label="Título da Trilha">
                            <Input
                              id={`studio-tr-title-${idx}`}
                              type="text"
                              value={tr.title}
                              onChange={(e) => updateTrackRow(idx, { title: e.target.value })}
                              placeholder="Ex.: Guia Prático de Modelagem Dimensional"
                            />
                          </FormField>
                          <FormField id={`studio-tr-level-${idx}`} label="Nível">
                            <Select
                              id={`studio-tr-level-${idx}`}
                              value={tr.level}
                              onChange={(e) =>
                                updateTrackRow(idx, {
                                  level: e.target.value as PackStudyTrackSpec['level'],
                                })
                              }
                            >
                              <option value="essencial">Essencial</option>
                              <option value="intermediario">Intermediário</option>
                              <option value="avancado">Avançado</option>
                            </Select>
                          </FormField>
                        </div>
                        <FormField id={`studio-tr-summary-${idx}`} label="Resumo">
                          <Input
                            id={`studio-tr-summary-${idx}`}
                            type="text"
                            value={tr.summary}
                            onChange={(e) => updateTrackRow(idx, { summary: e.target.value })}
                            placeholder="Resumo objetivo do conteúdo desta trilha."
                          />
                        </FormField>
                        <FormField id={`studio-tr-md-${idx}`} label="Conteúdo Markdown">
                          <Textarea
                            id={`studio-tr-md-${idx}`}
                            rows={3}
                            className={styles.monoInput}
                            value={tr.markdown_content}
                            onChange={(e) => updateTrackRow(idx, { markdown_content: e.target.value })}
                            placeholder="# Título&#10;- Ponto 1&#10;- Ponto 2"
                          />
                        </FormField>
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            )}

            <div className={styles.submitBar}>
              <Button type="button" variant="ghost" onClick={resetForm}>
                Limpar rascunho
              </Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? (
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                ) : (
                  <Save size={16} aria-hidden="true" />
                )}
                <span>
                  {saving
                    ? 'Publicando...'
                    : editingPackId
                      ? 'Atualizar Pacote na Loja'
                      : 'Publicar Pacote na Loja'}
                </span>
              </Button>
            </div>
          </form>

          {/* Coluna Direita: Pré-visualização + Lista Publicada */}
          <aside className={styles.sidebar} aria-label="Pré-visualização e pacotes publicados">
            <Section panel headingLevel={2} title="Pré-visualização na Loja">
              <div className={styles.previewCard}>
                <div className={styles.kicker}>
                  <span>{MODULE_PACK_CATEGORY_LABELS[category]}</span>
                  <span aria-hidden="true"> · </span>
                  <span className={styles.mono}>v{version || '1.0.0'}</span>
                  <span aria-hidden="true"> · </span>
                  <span className={styles.accentText}>Personalizado</span>
                </div>
                <h3 className={styles.previewTitle}>{name.trim() || 'Nome do Novo Pacote'}</h3>
                <p className={styles.previewTagline}>
                  {tagline.trim() ||
                    `Pacote sob medida com ${selectedTabs.length} módulo(s) e ${agents.length} agente(s).`}
                </p>
                <div className={styles.previewMeta}>
                  <span>
                    <strong>Módulos:</strong>{' '}
                    {selectedTabs.length > 0
                      ? selectedTabs.map((t) => MODULAR_TAB_LABEL_MAP[t] || t).join(' · ')
                      : 'Nenhum módulo selecionado'}
                  </span>
                  <span>
                    <strong>Agentes:</strong>{' '}
                    {agents
                      .filter((a) => a.proper_name || a.name)
                      .map((a) => `${a.proper_name || a.name} (${a.handle || '@agente'})`)
                      .join(', ') || 'Nenhum agente'}
                  </span>
                </div>
              </div>
            </Section>

            <Section
              panel
              headingLevel={2}
              icon={<Package size={16} aria-hidden="true" />}
              title={`Pacotes Criados (${customPacks.length})`}
            >
              {loading ? (
                <div className={styles.packLoading}>
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                  <span>Carregando pacotes...</span>
                </div>
              ) : customPacks.length === 0 ? (
                <p className={styles.panelSub}>
                  Nenhum pacote personalizado publicado ainda. Preencha o construtor ao lado e
                  clique em <strong>Publicar Pacote na Loja</strong>.
                </p>
              ) : (
                <div className={styles.savedList}>
                  {customPacks.map((pack) => {
                    const isConfirming = confirmDeleteId === pack.id;
                    const isDeleting = deletingId === pack.id;
                    return (
                      <article key={pack.id} className={styles.savedItem}>
                        <div className={styles.kicker}>
                          <span className={styles.mono}>{pack.id}</span>
                          <span aria-hidden="true"> · </span>
                          <span className={styles.mono}>v{pack.version}</span>
                        </div>
                        <h3 className={styles.savedName}>{pack.name}</h3>
                        <p className={styles.savedMeta}>
                          {pack.tabs.length} módulo(s) · {pack.agents.length} agente(s) ·{' '}
                          {pack.study_tracks.length} trilha(s)
                        </p>

                        <div className={styles.savedActions}>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => loadPackIntoForm(pack)}
                          >
                            <Edit3 size={14} aria-hidden="true" />
                            <span>Editar</span>
                          </Button>

                          {isConfirming ? (
                            <>
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={isDeleting}
                                onClick={() => void handleDelete(pack.id)}
                              >
                                {isDeleting ? (
                                  <Loader2 size={14} className="spin" aria-hidden="true" />
                                ) : (
                                  <Trash2 size={14} aria-hidden="true" />
                                )}
                                <span>Confirmar</span>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancelar
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className={styles.dangerTextBtn}
                              aria-label={`Excluir pacote ${pack.name}`}
                              onClick={() => setConfirmDeleteId(pack.id)}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                              <span>Excluir</span>
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </Section>
          </aside>
        </div>
      )}
    </Page>
  );
};
