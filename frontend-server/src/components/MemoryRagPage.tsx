import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Bot,
  Database,
  FileText,
  Home,
  Layers,
  Lock,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { fetchMe } from '../lib/api';
import { subscribeRealtime } from '../lib/realtime';
import { formatBytes } from '../lib/storage';
import {
  createBrainMemory,
  deleteBrainMemory,
  distillBrainMemory,
  errorMessage,
  fetchBrainMemories,
  fetchIndexedDocuments,
  formatMemoryAge,
  formatScore,
  LAYER_META,
  LAYER_ORDER,
  layerCount,
  memoryExcerpt,
  parseTags,
  saveAutoDistill,
  searchKnowledgeIndex,
  summarizeDocuments,
  tagsToText,
  updateBrainMemory,
  type BrainLayer,
  type BrainLayerFilter,
  type BrainMemory,
  type BrainMemoryHit,
  type BrainMemoriesResponse,
  type KnowledgeDocumentSummary,
  type KnowledgeSearchHit,
} from '../lib/memoryRag';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Modal,
  SearchField,
  SelectInput,
  Spinner,
  Switch,
  Textarea,
  TextInput,
  type BadgeTone,
} from './ui';

const statCard = 'rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5';

const LAYER_ICON: Record<BrainLayer, LucideIcon> = {
  private: Lock,
  agent: Bot,
  household: Home,
};

const LAYER_TONE: Record<BrainLayer, BadgeTone> = {
  private: 'neutral',
  agent: 'accent',
  household: 'success',
};

function StatBlock({
  label,
  value,
  detail,
  icon,
  extra,
}: {
  label: string;
  value: ReactNode;
  detail: string;
  icon: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div className={statCard}>
      <div className="flex items-center gap-1.5 text-[11px] text-[#8C877E]">
        {icon}
        {label}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-tight text-[#1E1D1B]">
        {value}
        {extra}
      </div>
      <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
    </div>
  );
}

/**
 * Memória & RAG: memórias reais do Segundo Cérebro (`/brain/memories`), camadas,
 * auto-destilação e recuperação semântica nos documentos indexados.
 */
export function MemoryRagPage() {
  const [memoryData, setMemoryData] = useState<BrainMemoriesResponse | null>(null);
  const [documents, setDocuments] = useState<KnowledgeDocumentSummary[]>([]);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [query, setQuery] = useState('');
  const [layer, setLayer] = useState<BrainLayerFilter>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ memory: BrainMemory | null } | null>(null);
  const [distillOpen, setDistillOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BrainMemory | null>(null);
  const [ragQuery, setRagQuery] = useState('');
  const [ragResults, setRagResults] = useState<KnowledgeSearchHit[] | null>(null);
  const [ragLoading, setRagLoading] = useState(false);
  const [ragError, setRagError] = useState<string | null>(null);

  // A busca do cérebro roda no servidor: debounce para não disparar por tecla.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchDraft.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  const loadMemories = useCallback(async () => {
    setRefreshing(true);
    try {
      setMemoryData(await fetchBrainMemories({ q: query, layer, pinnedOnly }));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar as memórias do Segundo Cérebro.'));
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [query, layer, pinnedOnly]);

  const loadDocuments = useCallback(async () => {
    try {
      setDocuments(await fetchIndexedDocuments());
      setDocumentsError(null);
    } catch (reason) {
      setDocumentsError(errorMessage(reason, 'Falha ao carregar os documentos indexados.'));
    }
  }, []);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    let active = true;
    fetchMe()
      .then((me) => {
        if (active) setCurrentUser(me.username ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // O backend emite brain_memory_updated para qualquer cliente: mantém a lista viva.
  const loadRef = useRef(loadMemories);
  useEffect(() => {
    loadRef.current = loadMemories;
  }, [loadMemories]);
  useEffect(
    () =>
      subscribeRealtime((event) => {
        if (event.type === 'brain_memory_updated') void loadRef.current();
      }),
    []
  );

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const counts = memoryData?.counts ?? {
    total: 0,
    private: 0,
    agent: 0,
    household: 0,
    pinned: 0,
  };
  const memories = memoryData?.memories ?? [];
  const autoDistill = memoryData?.auto_distill_enabled ?? false;
  const docSummary = summarizeDocuments(documents);
  const showScore = query.length > 0;

  /** PUT/DELETE de memória só valem para o dono (regra do backend). */
  const canManage = (memory: BrainMemory): boolean =>
    !currentUser || !memory.owner_user_id || memory.owner_user_id === currentUser;

  const handleRefresh = () => {
    void loadMemories();
    void loadDocuments();
  };

  const handleAutoDistill = async (next: boolean) => {
    setBusy('auto-distill');
    try {
      const result = await saveAutoDistill(next);
      setMemoryData((prev) =>
        prev ? { ...prev, auto_distill_enabled: result.auto_distill_enabled } : prev
      );
      setNotice(next ? 'Auto-destilação ativada.' : 'Auto-destilação desativada.');
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao atualizar a auto-destilação.'));
    } finally {
      setBusy(null);
    }
  };

  const handleTogglePin = async (memory: BrainMemory) => {
    setBusy(`pin:${memory.id}`);
    try {
      await updateBrainMemory(memory.id, { pinned: !memory.pinned });
      setNotice(memory.pinned ? `"${memory.title}" desafixada.` : `"${memory.title}" fixada no topo.`);
      setError(null);
      await loadMemories();
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao atualizar a fixação da memória.'));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setBusy(`delete:${target.id}`);
    try {
      const result = await deleteBrainMemory(target.id);
      if (!result.deleted) throw new Error('O servidor não confirmou a exclusão da memória.');
      setDeleteTarget(null);
      setNotice(`Memória "${target.title}" esquecida.`);
      setError(null);
      await loadMemories();
    } catch (reason) {
      setDeleteTarget(null);
      setError(errorMessage(reason, 'Falha ao excluir a memória.'));
    } finally {
      setBusy(null);
    }
  };

  const handleMemorySaved = async (saved: BrainMemory, created: boolean) => {
    setEditor(null);
    setNotice(created ? `Memória "${saved.title}" adicionada.` : `Memória "${saved.title}" atualizada.`);
    await loadMemories();
  };

  const handleDistilled = async (saved: BrainMemory) => {
    setDistillOpen(false);
    setNotice(`Conversa destilada em "${saved.title}".`);
    await loadMemories();
  };

  const runRagSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = ragQuery.trim();
    if (!term || ragLoading) return;
    setRagLoading(true);
    setRagError(null);
    try {
      setRagResults(await searchKnowledgeIndex(term));
    } catch (reason) {
      setRagResults(null);
      setRagError(errorMessage(reason, 'Falha na busca semântica dos documentos.'));
    } finally {
      setRagLoading(false);
    }
  };

  const emptyTitle = error
    ? 'Não foi possível carregar as memórias'
    : counts.total === 0
      ? 'O Segundo Cérebro está vazio'
      : 'Nenhuma memória encontrada';
  const emptyDescription = error
    ? 'Verifique a conexão com o backend e tente novamente.'
    : counts.total === 0
      ? 'Adicione uma memória ou destile uma conversa para começar a alimentar o cérebro.'
      : 'Ajuste a busca, a camada selecionada ou o filtro de fixadas.';
  const hasFilters = Boolean(query || pinnedOnly || layer !== 'all');
  const clearFilters = () => {
    setSearchDraft('');
    setQuery('');
    setPinnedOnly(false);
    setLayer('all');
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
            Memória de longo prazo do Segundo Cérebro e recuperação semântica da base de
            conhecimento local.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={handleRefresh}
              disabled={refreshing}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
            >
              Atualizar
            </Button>
            <Button
              size="sm"
              onClick={() => setDistillOpen(true)}
              icon={<Wand2 className="h-3.5 w-3.5" />}
            >
              Destilar
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => setEditor({ memory: null })}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              Nova Memória
            </Button>
          </div>
        </div>

        {error ? (
          <Alert tone="danger" title="Falha no Segundo Cérebro">
            {error}
          </Alert>
        ) : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatBlock
            label="Memórias no Cérebro"
            value={loading ? '…' : counts.total}
            detail={
              loading
                ? 'Carregando memórias…'
                : `${counts.pinned} fixadas • ${memories.length} exibidas agora`
            }
            icon={<Database className="h-3 w-3" aria-hidden="true" />}
          />
          <StatBlock
            label="Camadas da Memória"
            value="3 camadas"
            detail={`${counts.private} privadas • ${counts.agent} por agente • ${counts.household} da casa`}
            icon={<Layers className="h-3 w-3" aria-hidden="true" />}
          />
          <StatBlock
            label="Documentos Indexados"
            value={documents.length}
            detail={`${docSummary.chunks} trechos • ${formatBytes(docSummary.bytes)} na base local`}
            icon={<FileText className="h-3 w-3" aria-hidden="true" />}
          />
          <StatBlock
            label="Auto-destilação"
            value={autoDistill ? 'Ativada' : 'Desativada'}
            detail="Destila conversas em memórias automaticamente"
            icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
            extra={
              <Switch
                checked={autoDistill}
                onChange={(next) => void handleAutoDistill(next)}
                disabled={busy === 'auto-distill' || !memoryData}
                label="Auto-destilação de memórias"
              />
            }
          />
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Camadas do Segundo Cérebro
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Coleções reais da memória: privada, por agente e da casa
            </p>

            <div className="mt-2.5 flex flex-col gap-2">
              {LAYER_ORDER.map((id) => {
                const Icon = LAYER_ICON[id];
                const active = layer === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setLayer(active ? 'all' : id)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A6C]/60 ${
                      active
                        ? 'border-[#D9CBB8] bg-[#FBF6EF]'
                        : 'border-[#EAE6DF] bg-white hover:border-[#CFC9BD]'
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#EFECE5] text-[#57534E]">
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11.5px] font-medium text-[#1E1D1B]">
                        {LAYER_META[id].label}
                      </span>
                      <span className="block text-[10px] text-[#8C877E]">
                        {LAYER_META[id].description}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#EFECE5] px-1.5 py-0.5 text-[9.5px] text-[#57534E]">
                      {layerCount(counts, id)}
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="m-0 mt-2 text-[10px] text-[#8C877E]">
              {counts.pinned} fixadas no cérebro • clique numa camada para filtrar as memórias
            </p>
          </section>

          <section className="flex min-h-0 flex-col rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Recuperação Semântica (RAG)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Consulta os trechos indexados dos documentos da base local
            </p>

            <form onSubmit={(event) => void runRagSearch(event)} className="mt-2.5 flex flex-wrap gap-1.5">
              <SearchField
                aria-label="Consulta de recuperação"
                placeholder="Ex.: como funciona a arquitetura de replicação offline?"
                value={ragQuery}
                onChange={(event) => setRagQuery(event.target.value)}
                containerClassName="flex-1"
              />
              <Button
                size="sm"
                variant="primary"
                type="submit"
                className="h-9"
                disabled={ragLoading || !ragQuery.trim()}
                icon={
                  ragLoading ? (
                    <Spinner className="h-3.5 w-3.5" label="Buscando trechos" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )
                }
              >
                {ragLoading ? 'Buscando…' : 'Buscar'}
              </Button>
            </form>

            {ragError ? (
              <Alert tone="danger" className="mt-2">
                {ragError}
              </Alert>
            ) : null}
            {documentsError ? (
              <Alert tone="warning" className="mt-2">
                Documentos indisponíveis para indexação: {documentsError}
              </Alert>
            ) : null}

            <p className="m-0 mt-3 text-[10.5px] text-[#6E6A63]">
              {ragResults === null
                ? 'Resultados de Recuperação (trechos ordenados por score):'
                : `Resultados de Recuperação (${ragResults.length} trechos):`}
            </p>

            {ragResults === null ? (
              <p className="m-0 mt-1.5 flex items-center gap-1 text-[10.5px] text-[#8C877E]">
                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" /> Faça uma consulta para ver
                os trechos recuperados.
              </p>
            ) : ragResults.length === 0 ? (
              <EmptyState
                className="mt-1.5 border-0 bg-transparent px-3 py-6"
                title="Nenhum trecho encontrado"
                description="Reformule a consulta ou indexe novos documentos em Conhecimento › Documentos."
              />
            ) : (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-2 p-0">
                {ragResults.map((result, index) => (
                  <li
                    key={`${result.doc_name}-${index}`}
                    className="rounded-xl border border-[#EAE6DF] bg-white p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <p
                        className="m-0 min-w-0 flex-1 truncate text-[10.5px] font-medium text-[#4A4640]"
                        title={result.doc_name}
                      >
                        {result.doc_name}
                      </p>
                      <span className="shrink-0 rounded-full bg-[#EFECE5] px-1.5 py-0.5 text-[9.5px] font-normal text-[#57534E]">
                        Score: {formatScore(result.score)}
                      </span>
                    </div>
                    <p className="m-0 mt-0.5 text-[9.5px] text-[#8C877E]">
                      Categoria: {result.category || 'geral'}
                    </p>
                    <p className="m-0 mt-1 text-[10.5px] leading-relaxed text-[#6E6A63]">
                      {result.snippet || 'Sem trecho disponível.'}
                    </p>
                  </li>
                ))}
              </ul>
            )}

            <p className="m-0 mt-auto flex items-center gap-1 pt-2 text-[9.5px] text-[#8C877E]">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" /> Recuperação local • nenhuma
              consulta sai da máquina
            </p>
          </section>
        </div>

        <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
                Memórias do Segundo Cérebro
              </h2>
              <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
                Busca semântica e filtros reais sobre as memórias persistidas
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span role="status" className="text-[10.5px] text-[#8C877E]">
                {refreshing
                  ? 'Sincronizando…'
                  : `${memories.length} exibidas • ${counts.total} no total`}
              </span>
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3 w-3" />}
                onClick={() => setEditor({ memory: null })}
              >
                Adicionar memória
              </Button>
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <SearchField
              aria-label="Buscar memórias"
              placeholder="Buscar memórias por título, conteúdo ou tag..."
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
            />
            <Button
              variant="chip"
              size="sm"
              className="h-9"
              active={pinnedOnly}
              onClick={() => setPinnedOnly((value) => !value)}
              icon={<Pin className="h-3 w-3" />}
            >
              Fixadas
            </Button>
            {layer !== 'all' ? (
              <Button
                variant="chip"
                size="sm"
                className="h-9"
                active
                onClick={() => setLayer('all')}
                aria-label={`Limpar filtro da camada ${LAYER_META[layer].label}`}
                icon={<X className="h-3 w-3" />}
              >
                {LAYER_META[layer].label}
              </Button>
            ) : null}
          </div>

          {loading || (refreshing && memories.length === 0) ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2 px-5 py-10 text-[12px] text-[#7A756C]"
            >
              <Spinner label="Carregando memórias" /> Carregando memórias…
            </div>
          ) : memories.length === 0 ? (
            <EmptyState
              className="mt-2 border-0 bg-transparent"
              icon={<Database size={26} aria-hidden="true" />}
              title={emptyTitle}
              description={emptyDescription}
              action={
                error ? (
                  <Button size="sm" onClick={() => void loadMemories()}>
                    Tentar novamente
                  </Button>
                ) : hasFilters ? (
                  <Button size="sm" onClick={clearFilters}>
                    Limpar filtros
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setEditor({ memory: null })}>
                    Adicionar memória
                  </Button>
                )
              }
            />
          ) : (
            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
              {memories.map((hit) => (
                <MemoryRow
                  key={hit.memory.id}
                  hit={hit}
                  showScore={showScore}
                  manageable={canManage(hit.memory)}
                  busy={busy}
                  onPin={(memory) => void handleTogglePin(memory)}
                  onEdit={(memory) => setEditor({ memory })}
                  onDelete={setDeleteTarget}
                />
              ))}
            </ul>
          )}
        </section>
      </div>

      {editor ? (
        <MemoryEditorModal
          memory={editor.memory}
          onClose={() => setEditor(null)}
          onSaved={(saved, created) => void handleMemorySaved(saved, created)}
        />
      ) : null}

      {distillOpen ? (
        <DistillModal onClose={() => setDistillOpen(false)} onSaved={(saved) => void handleDistilled(saved)} />
      ) : null}

      {deleteTarget ? (
        <Modal
          title="Esquecer memória?"
          description={deleteTarget.title}
          onClose={() => {
            if (busy !== `delete:${deleteTarget.id}`) setDeleteTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={busy === `delete:${deleteTarget.id}`}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDelete()}
                disabled={busy === `delete:${deleteTarget.id}`}
              >
                {busy === `delete:${deleteTarget.id}` ? 'Esquecendo…' : 'Esquecer'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            A memória sai do Segundo Cérebro
            {deleteTarget.owner_name ? ` de ${deleteTarget.owner_name}` : ''} e não poderá ser
            recuperada depois.
          </p>
        </Modal>
      ) : null}
    </main>
  );
}

function MemoryRow({
  hit,
  showScore,
  manageable,
  busy,
  onPin,
  onEdit,
  onDelete,
}: {
  hit: BrainMemoryHit;
  showScore: boolean;
  manageable: boolean;
  busy: string | null;
  onPin: (memory: BrainMemory) => void;
  onEdit: (memory: BrainMemory) => void;
  onDelete: (memory: BrainMemory) => void;
}) {
  const { memory, score } = hit;
  const meta = [
    memory.agent_name || memory.agent_role,
    memory.source_label,
    `atualizada ${formatMemoryAge(memory.updated_at)}`,
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <li className="rounded-xl border border-[#EAE6DF] bg-white p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 text-[11.5px] font-medium text-[#1E1D1B]">
          {memory.pinned ? (
            <Pin
              className="h-3 w-3 shrink-0 text-[#B5663F]"
              fill="currentColor"
              role="img"
              aria-label="Fixada"
            />
          ) : null}
          <span className="min-w-0 truncate">{memory.title}</span>
          <Badge tone={LAYER_TONE[memory.layer]}>{LAYER_META[memory.layer].label}</Badge>
          {showScore ? (
            <span className="shrink-0 rounded-full bg-[#EFECE5] px-1.5 py-0.5 text-[9.5px] font-normal text-[#57534E]">
              Score {formatScore(score)}
            </span>
          ) : null}
        </p>
        {manageable ? (
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              label={memory.pinned ? `Desafixar ${memory.title}` : `Fixar ${memory.title}`}
              disabled={busy === `pin:${memory.id}`}
              onClick={() => onPin(memory)}
              className={memory.pinned ? 'text-[#B5663F]' : undefined}
            >
              {busy === `pin:${memory.id}` ? (
                <Spinner className="h-3 w-3" label="Atualizando fixação" />
              ) : (
                <Pin className="h-3 w-3" />
              )}
            </IconButton>
            <IconButton
              label={`Editar ${memory.title}`}
              disabled={busy !== null}
              onClick={() => onEdit(memory)}
            >
              <Pencil className="h-3 w-3" />
            </IconButton>
            <IconButton
              label={`Excluir ${memory.title}`}
              disabled={busy !== null}
              onClick={() => onDelete(memory)}
              className="hover:text-[#B4473A]"
            >
              <Trash2 className="h-3 w-3" />
            </IconButton>
          </div>
        ) : (
          <span className="shrink-0 text-[9.5px] text-[#8C877E]">
            somente leitura{memory.owner_name ? ` • ${memory.owner_name}` : ''}
          </span>
        )}
      </div>
      <p className="m-0 mt-1 text-[10.5px] leading-relaxed text-[#6E6A63]">
        {memoryExcerpt(memory.content)}
      </p>
      {memory.tags.length > 0 ? (
        <div className="mt-1 flex flex-wrap gap-1">
          {memory.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md border border-[#E8E4DC] bg-[#F3F0EA] px-1.5 py-0.5 text-[9.5px] text-[#57534E]"
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}
      <p className="m-0 mt-1 text-[9.5px] text-[#8C877E]">{meta}</p>
    </li>
  );
}

function LayerSelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: BrainLayer;
  onChange: (layer: BrainLayer) => void;
  disabled?: boolean;
}) {
  return (
    <SelectInput
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value as BrainLayer)}
      disabled={disabled}
    >
      {LAYER_ORDER.map((layer) => (
        <option key={layer} value={layer}>
          {LAYER_META[layer].label} — {LAYER_META[layer].description}
        </option>
      ))}
    </SelectInput>
  );
}

function MemoryEditorModal({
  memory,
  onClose,
  onSaved,
}: {
  memory: BrainMemory | null;
  onClose: () => void;
  onSaved: (memory: BrainMemory, created: boolean) => void;
}) {
  const [title, setTitle] = useState(memory?.title ?? '');
  const [content, setContent] = useState(memory?.content ?? '');
  const [layer, setLayer] = useState<BrainLayer>(memory?.layer ?? 'private');
  const [tags, setTags] = useState(memory ? tagsToText(memory.tags) : '');
  const [pinned, setPinned] = useState(memory?.pinned ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = 'memory-editor-form';

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle || !trimmedContent) {
      setError('Informe título e conteúdo para salvar.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const tagList = parseTags(tags);
      const saved = memory
        ? await updateBrainMemory(memory.id, {
            title: trimmedTitle,
            content: trimmedContent,
            layer,
            pinned,
            tags: tagList,
          })
        : await createBrainMemory({
            title: trimmedTitle,
            content: trimmedContent,
            layer,
            pinned,
            tags: tagList,
          });
      onSaved(saved, memory === null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível salvar a memória.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={memory ? 'Editar memória' : 'Nova memória'}
      description={
        memory
          ? 'Atualize o conhecimento persistido no Segundo Cérebro.'
          : 'Grave um conhecimento no Segundo Cérebro.'
      }
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form={formId}
            disabled={saving || !title.trim() || !content.trim()}
          >
            {saving ? 'Salvando…' : memory ? 'Salvar alterações' : 'Adicionar memória'}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível salvar">
            {error}
          </Alert>
        ) : null}
        <Field label="Título" htmlFor="memory-title">
          <TextInput
            id="memory-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Ex.: Arquitetura de replicação offline"
            disabled={saving}
          />
        </Field>
        <Field label="Conteúdo" htmlFor="memory-content">
          <Textarea
            id="memory-content"
            rows={4}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="O que deve ser lembrado…"
            disabled={saving}
            className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2"
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Camada" htmlFor="memory-layer">
            <LayerSelect id="memory-layer" value={layer} onChange={setLayer} disabled={saving} />
          </Field>
          <Field label="Tags" htmlFor="memory-tags" hint="Separadas por vírgula">
            <TextInput
              id="memory-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="projeto, arquitetura"
              disabled={saving}
            />
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={pinned}
            onChange={setPinned}
            label="Fixar memória no topo"
            disabled={saving}
          />
          <span className="text-[11.5px] text-[#6E6A63]">
            {pinned ? 'Fixada no topo' : 'Sem fixação'}
          </span>
        </div>
      </form>
    </Modal>
  );
}

function DistillModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (memory: BrainMemory) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [layer, setLayer] = useState<BrainLayer>('private');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = 'distill-memory-form';
  const canSubmit = Boolean(prompt.trim() || answer.trim());

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || saving) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await distillBrainMemory({ prompt: prompt.trim(), answer: answer.trim(), layer }));
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível destilar a conversa.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Destilar conversa"
      description="Transforme uma conversa em memória resumida no Segundo Cérebro."
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form={formId}
            disabled={saving || !canSubmit}
          >
            {saving ? 'Destilando…' : 'Destilar memória'}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível destilar">
            {error}
          </Alert>
        ) : null}
        <Field
          label="Pergunta / contexto"
          htmlFor="distill-prompt"
          hint="Preencha ao menos a pergunta ou a resposta."
        >
          <Textarea
            id="distill-prompt"
            rows={3}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="O que foi perguntado…"
            disabled={saving}
            className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2"
          />
        </Field>
        <Field label="Resposta" htmlFor="distill-answer">
          <Textarea
            id="distill-answer"
            rows={4}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder="O que foi aprendido…"
            disabled={saving}
            className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2"
          />
        </Field>
        <Field label="Camada" htmlFor="distill-layer">
          <LayerSelect id="distill-layer" value={layer} onChange={setLayer} disabled={saving} />
        </Field>
      </form>
    </Modal>
  );
}
