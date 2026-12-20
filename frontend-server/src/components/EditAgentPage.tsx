import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, FileText, Folder, Plus, Trash2, X } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Modal,
  SelectInput,
  Spinner,
  Switch,
  TextInput,
  Textarea,
} from './ui';
import { AgentPackagePanel, AgentSkillsPanel } from './AgentPackagePanel';
import {
  AgentMemoriesPanel,
  AgentModelRoutePanel,
  AgentPlaygroundPanel,
  AgentVersionsPanel,
} from './AgentRuntimePanels';
import { CreateAgentModal } from './CreateAgentModal';
import {
  TOOL_HINTS,
  addToolRow,
  agentDisplayName,
  agentInitials,
  applyToolToggle,
  buildConfigPatch,
  buildModelOptions,
  deleteAgent,
  draftFromAgent,
  fetchAgent,
  fetchAgentCatalog,
  fetchAgentReference,
  fetchAgentReferences,
  fetchModelsInventory,
  normalizeReferencePathInput,
  pickDefaultAgentRole,
  referenceMeta,
  removeAgentReference,
  saveAgentConfig,
  saveAgentReference,
  toolLabel,
  toolRowsFromAgent,
  validateReferencePath,
  type AgentDraft,
  type AgentRecord,
  type AgentReference,
  type ModelsInventoryLite,
  type ToolRow,
} from '../lib/agentEditor';

const MAX_PROMPT = 24000;

type Notice = { tone: 'success' | 'danger'; message: string } | null;

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/**
 * Página de edição de um agente (Informações, Prompt, Bases e Capabilities),
 * ligada ao backend real. O agente editado é escolhido no seletor do header,
 * com `calmon_master` como padrão quando existe.
 */
export function EditAgentPage({ initialRole }: { initialRole?: string | null }) {
  const [catalog, setCatalog] = useState<AgentRecord[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [role, setRole] = useState('');

  const [agent, setAgent] = useState<AgentRecord | null>(null);
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [toolRows, setToolRows] = useState<ToolRow[]>([]);
  const [newTool, setNewTool] = useState('');
  const [references, setReferences] = useState<AgentReference[]>([]);
  const [referencesError, setReferencesError] = useState('');
  const [models, setModels] = useState<ModelsInventoryLite | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const [refModalOpen, setRefModalOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletingAgent, setDeletingAgent] = useState(false);
  const [refPath, setRefPath] = useState('');
  const [refContent, setRefContent] = useState('');
  const [refSaving, setRefSaving] = useState(false);
  const [refError, setRefError] = useState('');
  const [viewReference, setViewReference] = useState<AgentReference | null>(null);
  const [referenceContent, setReferenceContent] = useState('');
  const [referenceViewLoading, setReferenceViewLoading] = useState(false);
  const [referenceViewError, setReferenceViewError] = useState('');

  const requestSeq = useRef(0);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError('');
    try {
      const list = await fetchAgentCatalog();
      setCatalog(list);
      setRole((prev) => (prev && list.some((item) => item.role === prev) ? prev : pickDefaultAgentRole(list)));
    } catch (error) {
      setCatalogError(errorMessage(error, 'Falha ao carregar o catálogo de agentes.'));
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  const loadAgent = useCallback(async (targetRole: string) => {
    if (!targetRole) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError('');
    setReferencesError('');
    setNotice(null);
    const [agentRes, refsRes] = await Promise.allSettled([
      fetchAgent(targetRole),
      fetchAgentReferences(targetRole),
    ]);
    if (seq !== requestSeq.current) return;
    if (agentRes.status === 'fulfilled') {
      setAgent(agentRes.value);
      setDraft(draftFromAgent(agentRes.value));
      setToolRows(toolRowsFromAgent(agentRes.value));
    } else {
      setAgent(null);
      setDraft(null);
      setToolRows([]);
      setLoadError(errorMessage(agentRes.reason, 'Falha ao carregar o especialista.'));
    }
    if (refsRes.status === 'fulfilled') {
      setReferences(refsRes.value.references ?? []);
    } else {
      setReferences([]);
      setReferencesError(errorMessage(refsRes.reason, 'Falha ao carregar as bases vinculadas.'));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Entrada pelo card de um agente: abre o editor já nele.
  useEffect(() => {
    if (initialRole && catalog.some((item) => item.role === initialRole)) {
      setRole(initialRole);
    }
  }, [initialRole, catalog]);

  useEffect(() => {
    void loadAgent(role);
  }, [role, loadAgent]);

  useEffect(() => {
    fetchModelsInventory()
      .then(setModels)
      .catch(() => setModels(null));
  }, []);

  const modelOptions = useMemo(
    () => buildModelOptions(models, agent?.preferred_model),
    [models, agent?.preferred_model]
  );
  const headerName = draft?.name.trim() || role || 'Especialista';
  const headerMission = draft?.mission.trim() || 'Missão não informada';

  const handleSave = async () => {
    if (!agent || !draft || saving) return;
    if (!draft.name.trim()) {
      setNotice({ tone: 'danger', message: 'Informe o nome do agente antes de salvar.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await saveAgentConfig(agent.role, buildConfigPatch(draft, toolRows));
      setAgent(updated);
      setDraft(draftFromAgent(updated));
      setToolRows(toolRowsFromAgent(updated));
      setCatalog((prev) => prev.map((item) => (item.role === updated.role ? updated : item)));
      setNotice({ tone: 'success', message: `Alterações salvas (versão ${updated.version ?? 1}).` });
    } catch (error) {
      setNotice({ tone: 'danger', message: errorMessage(error, 'Falha ao salvar as alterações.') });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAgent = async () => {
    if (!agent || deletingAgent) return;
    setDeletingAgent(true);
    setNotice(null);
    try {
      await deleteAgent(agent.role);
      setDeleteOpen(false);
      setNotice({
        tone: 'success',
        message: `Especialista "${agent.proper_name || agent.name}" excluído.`,
      });
      await loadCatalog();
    } catch (error) {
      setDeleteOpen(false);
      setNotice({ tone: 'danger', message: errorMessage(error, 'Falha ao excluir o especialista.') });
    } finally {
      setDeletingAgent(false);
    }
  };

  const handleCreateReference = async () => {
    if (!agent || refSaving) return;
    const path = normalizeReferencePathInput(refPath);
    const pathError = validateReferencePath(path);
    if (pathError) {
      setRefError(pathError);
      return;
    }
    if (!refContent.trim()) {
      setRefError('Cole o conteúdo markdown da base de conhecimento.');
      return;
    }
    setRefSaving(true);
    setRefError('');
    try {
      const saved = await saveAgentReference(agent.role, path, { content_markdown: refContent });
      setReferences((prev) =>
        [...prev.filter((item) => item.path !== saved.path), saved].sort((a, b) =>
          a.path.localeCompare(b.path)
        )
      );
      setRefModalOpen(false);
      setNotice({ tone: 'success', message: `Base "${saved.title || saved.path}" vinculada.` });
    } catch (error) {
      setRefError(errorMessage(error, 'Falha ao vincular a base.'));
    } finally {
      setRefSaving(false);
    }
  };

  const handleRemoveReference = async (reference: AgentReference) => {
    if (!agent) return;
    try {
      await removeAgentReference(agent.role, reference.path);
      setReferences((prev) => prev.filter((item) => item.path !== reference.path));
      setNotice({ tone: 'success', message: `Base "${reference.title || reference.path}" removida.` });
    } catch (error) {
      setNotice({ tone: 'danger', message: errorMessage(error, 'Falha ao remover a base.') });
    }
  };

  const openReference = async (reference: AgentReference) => {
    setViewReference(reference);
    setReferenceContent('');
    setReferenceViewError('');
    setReferenceViewLoading(true);
    try {
      const detail = await fetchAgentReference(role, reference.path);
      setReferenceContent(detail.content_markdown ?? '');
    } catch (error) {
      setReferenceViewError(errorMessage(error, 'Falha ao ler a base de conhecimento.'));
    } finally {
      setReferenceViewLoading(false);
    }
  };

  const openReferenceModal = () => {
    setRefPath('');
    setRefContent('');
    setRefError('');
    setRefModalOpen(true);
  };

  const enabledToolCount = toolRows.filter((row) => row.enabled).length;

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Agentes</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="text-[#7A756C]">Diretório</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Editar Agente</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#E5E0D6] bg-[#EFECE5] text-[13px] font-semibold text-[#57534E]"
            >
              {agentInitials(headerName)}
            </span>
            <div className="min-w-0">
              <h1 className="m-0 truncate text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                {headerName}
              </h1>
              <p className="m-0 mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[#7A756C]">
                <span className="max-w-[46ch] truncate">{headerMission}</span>
                {agent ? (
                  <span>
                    • {agent.is_custom ? 'Criado por você' : 'Global'}
                    {agent.version ? ` • v${agent.version}` : ''}
                  </span>
                ) : null}
                <span className="h-1.5 w-1.5 rounded-full bg-[#E5B59E]" aria-hidden="true" />
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[220px] shrink-0">
              <SelectInput
                aria-label="Agente em edição"
                value={role}
                disabled={catalogLoading || catalog.length === 0}
                onChange={(event) => setRole(event.target.value)}
              >
                {catalog.length === 0 ? (
                  <option value="">{catalogLoading ? 'Carregando…' : 'Nenhum agente'}</option>
                ) : null}
                {catalog.map((item) => (
                  <option key={item.role} value={item.role}>
                    {agentDisplayName(item)}
                  </option>
                ))}
              </SelectInput>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="h-3 w-3" />}
              onClick={() => setCreateOpen(true)}
              disabled={catalogLoading}
            >
              Novo
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadAgent(role)}
              disabled={!agent || loading || saving}
            >
              Descartar
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleSave()}
              disabled={!agent || loading || saving}
            >
              {saving ? 'Salvando…' : 'Salvar Alterações'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDeleteOpen(true)}
              disabled={!agent || loading || deletingAgent || role === 'calmon_master'}
              aria-label="Excluir agente"
              title={
                role === 'calmon_master'
                  ? 'O Maestro Orquestrador não pode ser excluído'
                  : 'Excluir agente'
              }
              icon={<Trash2 className="h-3 w-3" />}
            />
          </div>
        </div>

        {catalogError ? (
          <Alert tone="danger" title="Falha ao carregar o catálogo de agentes">
            {catalogError}
          </Alert>
        ) : null}
        {notice ? <Alert tone={notice.tone}>{notice.message}</Alert> : null}

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner label="Carregando especialista" />
          </div>
        ) : loadError ? (
          <Alert tone="danger" title="Falha ao carregar o especialista">
            {loadError}
          </Alert>
        ) : !agent || !draft ? (
          <EmptyState
            icon={<FileText className="h-6 w-6" aria-hidden="true" />}
            title="Nenhum agente selecionado"
            description={
              catalogLoading
                ? 'Carregando catálogo de agentes…'
                : 'Escolha um agente no seletor acima para editar.'
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <div className="flex flex-col gap-3">
              <Card title="Informações Básicas">
                <div className="flex flex-col gap-3">
                  <Field label="Nome do Agente" htmlFor="agent-name">
                    <TextInput
                      id="agent-name"
                      value={draft.name}
                      maxLength={80}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </Field>
                  <Field label="Função / Especialidade" htmlFor="agent-specialty">
                    <TextInput
                      id="agent-specialty"
                      value={draft.mission}
                      maxLength={200}
                      onChange={(event) => setDraft({ ...draft, mission: event.target.value })}
                    />
                  </Field>
                  <Field
                    label="Modelo Preferido"
                    htmlFor="agent-model"
                    hint="Lista real do inventário de modelos do backend"
                  >
                    <SelectInput
                      id="agent-model"
                      value={draft.model}
                      onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                    >
                      {modelOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </SelectInput>
                  </Field>
                </div>
              </Card>

              <Card
                title="Instruções do Sistema (Prompt de Sistema)"
                description="Instruções de Comportamento e Diretrizes"
              >
                <Textarea
                  aria-label="Prompt de sistema do agente"
                  rows={10}
                  maxLength={MAX_PROMPT}
                  value={draft.prompt}
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                  className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 font-mono text-[11.5px]"
                />
                <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#8C877E]">
                  <span>
                    {draft.prompt.length} / {MAX_PROMPT} caracteres
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, prompt: agent.system_prompt ?? '' })}
                    className="underline underline-offset-2 hover:text-[#1E1D1B]"
                  >
                    Restaurar carregado
                  </button>
                </div>
              </Card>

              {role ? (
                <>
                  <AgentPlaygroundPanel role={role} />
                  <AgentModelRoutePanel role={role} modelOptions={modelOptions} />
                </>
              ) : null}
            </div>

            <div className="flex flex-col gap-3">
              <Card
                title="Bases de Conhecimento Vinculadas"
                description="Referências do pacote do agente"
                actions={
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-3 w-3" />}
                    onClick={openReferenceModal}
                    disabled={!agent}
                  >
                    Vincular Base
                  </Button>
                }
              >
                {referencesError ? (
                  <Alert tone="danger" className="mb-2">
                    {referencesError}
                  </Alert>
                ) : null}
                {references.length === 0 ? (
                  <EmptyState
                    icon={<Folder className="h-6 w-6" aria-hidden="true" />}
                    title="Nenhuma base vinculada"
                    description="Adicione referências markdown que o agente consulta antes de responder."
                  />
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {references.map((reference) => (
                      <li
                        key={reference.path}
                        className="flex items-start gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
                      >
                        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-[#8C877E]" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">
                            {reference.title || reference.path}
                          </p>
                          <p className="m-0 truncate text-[10px] text-[#8C877E]">
                            {referenceMeta(reference)}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`Ver ${reference.title || reference.path}`}
                          onClick={() => void openReference(reference)}
                          className="rounded-md p-0.5 text-[#8C877E] hover:bg-[#EFECE5] hover:text-[#1E1D1B]"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remover ${reference.title || reference.path}`}
                          onClick={() => void handleRemoveReference(reference)}
                          className="rounded-md p-0.5 text-[#8C877E] hover:bg-[#EFECE5]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="m-0 mt-2 text-[10.5px] text-[#8C877E]">
                  As bases são salvas direto no pacote do agente, sem depender do botão Salvar.
                </p>
              </Card>

              <Card
                title="Permissões de Ferramentas (Capabilities)"
                description={`${enabledToolCount} ferramenta(s) ativa(s) em allowed_tools`}
              >
                {toolRows.length === 0 ? (
                  <p className="m-0 text-[11.5px] text-[#8C877E]">
                    Nenhuma ferramenta declarada para este agente.
                  </p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {toolRows.map((row) => (
                      <div key={row.name} className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p
                            className={`m-0 text-[11.5px] ${row.enabled ? 'text-[#2C2A27]' : 'text-[#8C877E] line-through'}`}
                          >
                            {toolLabel(row.name)}
                          </p>
                          <p className="m-0 mt-0.5 truncate text-[10px] text-[#8C877E]">
                            {TOOL_HINTS[row.name] ?? row.name}
                          </p>
                        </div>
                        <Switch
                          checked={row.enabled}
                          onChange={(next) =>
                            setToolRows((prev) => applyToolToggle(prev, row.name, next))
                          }
                          label={toolLabel(row.name)}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-3 flex items-end gap-2">
                  <Field label="Adicionar ferramenta" htmlFor="agent-new-tool" className="flex-1">
                    <TextInput
                      id="agent-new-tool"
                      value={newTool}
                      placeholder="ex.: search_code"
                      onChange={(event) => setNewTool(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          setToolRows((prev) => addToolRow(prev, newTool));
                          setNewTool('');
                        }
                      }}
                    />
                  </Field>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-3 w-3" />}
                    onClick={() => {
                      setToolRows((prev) => addToolRow(prev, newTool));
                      setNewTool('');
                    }}
                  >
                    Adicionar
                  </Button>
                </div>
                <div className="mt-3 flex items-center gap-1.5">
                  <Badge tone="neutral">Sandbox</Badge>
                  <span className="text-[10px] text-[#8C877E]">
                    Permissões valem só dentro do ambiente isolado do agente.
                  </span>
                </div>
              </Card>

              {role ? (
                <>
                  <AgentPackagePanel role={role} onChanged={() => void loadAgent(role)} />
                  <AgentSkillsPanel role={role} />
                  <AgentVersionsPanel role={role} onRolledBack={() => void loadAgent(role)} />
                  <AgentMemoriesPanel role={role} />
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {viewReference ? (
        <Modal
          title={viewReference.title || viewReference.path}
          description={viewReference.path}
          size="lg"
          onClose={() => setViewReference(null)}
        >
          {referenceViewError ? (
            <Alert tone="danger">{referenceViewError}</Alert>
          ) : referenceViewLoading ? (
            <div role="status" className="flex items-center gap-2 text-[12px] text-[#7A756C]">
              <Spinner label="Carregando base" /> Carregando base…
            </div>
          ) : (
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[#2C2A27]">
              {referenceContent || 'Base vazia.'}
            </pre>
          )}
        </Modal>
      ) : null}

      {refModalOpen ? (
        <Modal
          title="Vincular Base de Conhecimento"
          description="Referência markdown do pacote do agente"
          onClose={() => setRefModalOpen(false)}
          footer={
            <div className="flex items-center justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setRefModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleCreateReference()}
                disabled={refSaving}
              >
                {refSaving ? 'Salvando…' : 'Vincular'}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field
              label="Caminho"
              htmlFor="reference-path"
              hint="Formato references/<slug>.md — minúsculas, sem espaços"
            >
              <TextInput
                id="reference-path"
                value={refPath}
                placeholder="references/minha-base.md"
                onChange={(event) => setRefPath(event.target.value)}
              />
            </Field>
            <Field
              label="Conteúdo markdown"
              htmlFor="reference-content"
              hint="O título e o quando carregar são extraídos do próprio markdown."
            >
              <Textarea
                id="reference-content"
                rows={10}
                value={refContent}
                onChange={(event) => setRefContent(event.target.value)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 font-mono text-[11.5px]"
              />
            </Field>
            {refError ? <Alert tone="danger">{refError}</Alert> : null}
          </div>
        </Modal>
      ) : null}

      {createOpen ? (
        <CreateAgentModal
          modelOptions={buildModelOptions(models, draft?.model)}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            setNotice({
              tone: 'success',
              message: `Especialista "${created.proper_name || created.name}" criado.`,
            });
            void (async () => {
              await loadCatalog();
              setRole(created.role);
            })();
          }}
        />
      ) : null}

      {deleteOpen && agent ? (
        <Modal
          title="Excluir especialista?"
          description={agent.proper_name || agent.name}
          onClose={() => {
            if (!deletingAgent) setDeleteOpen(false);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDeleteOpen(false)} disabled={deletingAgent}>
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDeleteAgent()}
                disabled={deletingAgent}
              >
                {deletingAgent ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            O agente sai do diretório e as skills atribuídas a ele são desvinculadas. Esta ação não
            pode ser desfeita.
          </p>
        </Modal>
      ) : null}
    </main>
  );
}
