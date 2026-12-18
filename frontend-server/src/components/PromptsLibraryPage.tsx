import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  Copy,
  Filter,
  History,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { Alert, Button, EmptyState, Field, Modal, Spinner, Textarea, TextInput } from './ui';
import {
  createPrompt,
  deletePrompt,
  extractPromptVariables,
  fetchPromptVersions,
  fetchPrompts,
  filterPrompts,
  formatPromptDate,
  loadFavoritePromptIds,
  markPromptUsed,
  saveFavoritePromptIds,
  updatePrompt,
  type PromptSegmentFilter,
  type PromptTemplate,
  type PromptVersion,
} from '../lib/prompts';

type PromptSegment = 'Todos' | 'Favoritos' | 'Com variáveis';

const SEGMENTS: readonly PromptSegment[] = ['Todos', 'Favoritos', 'Com variáveis'];

const SEGMENT_FILTER: Record<PromptSegment, PromptSegmentFilter> = {
  Todos: 'all',
  Favoritos: 'favorites',
  'Com variáveis': 'variables',
};

const ALL_CATEGORIES = '__all__';

interface PromptCardProps {
  prompt: PromptTemplate;
  starred: boolean;
  copied: boolean;
  onToggleStar: () => void;
  onCopy: () => void;
  onOpen: () => void;
}

function PromptCard({ prompt, starred, copied, onToggleStar, onCopy, onOpen }: PromptCardProps) {
  const updated = formatPromptDate(prompt.updated_at ?? prompt.created_at);
  return (
    <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]">
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="px-2.5 py-0.5 rounded-lg bg-[#EFECE5] text-[12px] font-medium text-[#1E1D1B] font-mono">
            v{prompt.version}
          </span>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-full bg-[#F3F0EA] border border-[#E8E4DC] text-[10.5px] text-[#57534E]">
              {prompt.category}
            </span>
            <button
              type="button"
              onClick={onToggleStar}
              aria-pressed={starred}
              aria-label={
                starred
                  ? `Remover ${prompt.title} dos favoritos`
                  : `Favoritar ${prompt.title}`
              }
              className="text-[#7A756C] hover:text-[#D98A6C] cursor-pointer"
            >
              <Star
                className={`w-4 h-4 ${starred ? 'fill-[#D98A6C] text-[#D98A6C]' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <h2 className="mt-3.5 text-[14.5px] font-semibold text-[#1E1D1B] leading-snug">
          <button
            type="button"
            onClick={onOpen}
            title="Abrir prompt"
            className="text-left cursor-pointer hover:underline decoration-[#D6CFC3] underline-offset-2"
          >
            {prompt.title}
          </button>
        </h2>

        <p className="mt-2 text-[12px] leading-[1.48] text-[#4A4640] line-clamp-3">
          {prompt.description || prompt.content}
        </p>
      </div>

      <div className="mt-4 pt-3 border-t border-[#EFECE5] text-[11px] text-[#7A756C] flex items-center justify-between gap-2 flex-wrap">
        <span>
          Usado {prompt.usage_count} {prompt.usage_count === 1 ? 'vez' : 'vezes'}
          {updated ? ` • Atualizado ${updated}` : ''}
        </span>
        <button
          type="button"
          onClick={onCopy}
          className="flex items-center gap-1 text-[#4A4640] hover:text-[#1E1D1B] font-medium cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[#3A7D52]" aria-hidden="true" />
              <span>Copiado</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" aria-hidden="true" />
              <span>Copiar prompt</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

interface PromptEditorModalProps {
  prompt: PromptTemplate | null;
  onClose: () => void;
  onSaved: (saved: PromptTemplate, mode: 'create' | 'update') => void;
  onDeleted: (deleted: PromptTemplate) => void;
}

function PromptEditorModal({ prompt, onClose, onSaved, onDeleted }: PromptEditorModalProps) {
  const mode = prompt ? 'edit' : 'create';
  const [title, setTitle] = useState(prompt?.title ?? '');
  const [category, setCategory] = useState(prompt?.category ?? 'Geral');
  const [description, setDescription] = useState(prompt?.description ?? '');
  const [content, setContent] = useState(prompt?.content ?? '');
  const [tags, setTags] = useState((prompt?.tags ?? []).join(', '));
  const [changeNote, setChangeNote] = useState(mode === 'create' ? 'Versão inicial' : '');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<PromptVersion[] | null>(null);
  const [loadingVersions, setLoadingVersions] = useState(false);

  const variables = useMemo(() => extractPromptVariables(content), [content]);

  const save = async () => {
    setError(null);
    if (!title.trim() || !content.trim()) {
      setError('Informe o título e o conteúdo do prompt.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        category: category.trim() || 'Geral',
        description: description.trim(),
        content: content.trim(),
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        change_note: changeNote.trim() || undefined,
      };
      const saved = prompt
        ? await updatePrompt(prompt.id, payload)
        : await createPrompt(payload);
      onSaved(saved, prompt ? 'update' : 'create');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar o prompt.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!prompt) return;
    setDeleting(true);
    setError(null);
    try {
      await deletePrompt(prompt.id);
      onDeleted(prompt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao excluir o prompt.');
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const toggleVersions = async () => {
    if (versions !== null) {
      setVersions(null);
      return;
    }
    if (!prompt) return;
    setLoadingVersions(true);
    setError(null);
    try {
      setVersions(await fetchPromptVersions(prompt.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o histórico de versões.');
    } finally {
      setLoadingVersions(false);
    }
  };

  return (
    <Modal
      title={prompt ? `Editar prompt · v${prompt.version}` : 'Novo prompt'}
      description={
        prompt
          ? prompt.title
          : 'Template reutilizável; use {{nome}} para campos preenchíveis.'
      }
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={saving || deleting}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void save()}
            disabled={saving || deleting}
          >
            {saving ? 'Salvando…' : mode === 'create' ? 'Criar prompt' : 'Salvar versão'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível concluir">
            {error}
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px]">
          <Field label="Título" htmlFor="prompt-title">
            <TextInput
              id="prompt-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Ex.: Revisão de PR com foco em performance"
            />
          </Field>
          <Field label="Categoria" htmlFor="prompt-category" hint="Agrupa na barra lateral.">
            <TextInput
              id="prompt-category"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              placeholder="Geral"
            />
          </Field>
        </div>

        <Field label="Descrição" htmlFor="prompt-description">
          <TextInput
            id="prompt-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Quando usar este template."
          />
        </Field>

        <Field
          label="Conteúdo do prompt"
          htmlFor="prompt-content"
          hint={
            variables.length > 0
              ? `Variáveis detectadas: ${variables.map((name) => `{{${name}}}`).join(', ')}`
              : 'Use {{nome_variavel}} para criar campos preenchíveis.'
          }
        >
          <Textarea
            id="prompt-content"
            rows={6}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Analise {{modulo}} considerando {{criterio}} e proponha melhorias práticas."
            className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 font-mono text-[11.5px]"
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Tags" htmlFor="prompt-tags" hint="Separadas por vírgula (máx. 8).">
            <TextInput
              id="prompt-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="review, arquitetura"
            />
          </Field>
          <Field label="Nota desta versão" htmlFor="prompt-change-note">
            <TextInput
              id="prompt-change-note"
              value={changeNote}
              onChange={(event) => setChangeNote(event.target.value)}
              placeholder="Ex.: Adicionado critério de segurança"
            />
          </Field>
        </div>

        {prompt ? (
          <div className="flex flex-col gap-2 border-t border-[#EAE6DF] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] text-[#2C2A27]">
                Histórico de versões (atual v{prompt.version})
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void toggleVersions()}
                disabled={loadingVersions}
                icon={<History size={12} aria-hidden="true" />}
              >
                {loadingVersions ? 'Carregando…' : versions !== null ? 'Ocultar versões' : 'Ver versões'}
              </Button>
            </div>
            {versions !== null ? (
              versions.length === 0 ? (
                <p className="m-0 text-[11.5px] text-[#8C877E]">Nenhuma versão registrada.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {versions.map((version) => (
                    <li
                      key={version.id}
                      className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-medium text-[#1E1D1B]">
                        <span>
                          v{version.version_number} · {version.change_note || 'Alteração'}
                        </span>
                        <span className="text-[#8C877E]">
                          {formatPromptDate(version.created_at)}
                        </span>
                      </div>
                      <p className="m-0 mt-1 text-[11px] leading-relaxed text-[#7A756C] line-clamp-2">
                        {version.content}
                      </p>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        ) : null}

        {prompt ? (
          <div className="border-t border-[#EAE6DF] pt-3">
            {confirmingDelete ? (
              <div className="flex flex-col gap-2">
                <Alert tone="warning" title="Excluir este prompt?">
                  O template e o histórico de versões serão removidos; esta ação não pode ser
                  desfeita.
                </Alert>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setConfirmingDelete(false)}
                    disabled={deleting}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void remove()}
                    disabled={deleting}
                  >
                    {deleting ? 'Excluindo…' : 'Excluir definitivamente'}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmingDelete(true)}
                icon={<Trash2 size={12} aria-hidden="true" />}
                className="text-[#B4473A] hover:bg-[#F9E7E5]"
              >
                Excluir prompt
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

export function PromptsLibraryPage() {
  const [prompts, setPrompts] = useState<PromptTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; message: string } | null>(
    null
  );
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [segment, setSegment] = useState<PromptSegment>('Todos');
  const [favoriteIds, setFavoriteIds] = useState<ReadonlySet<string>>(
    () => new Set(loadFavoritePromptIds())
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ prompt: PromptTemplate | null } | null>(null);

  const closeEditor = useCallback(() => setEditor(null), []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPrompts(await fetchPrompts());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao carregar a biblioteca de prompts.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const prompt of prompts) {
      counts.set(prompt.category, (counts.get(prompt.category) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([label, count]) => ({ id: label, label, count }));
  }, [prompts]);

  // Categoria pode desaparecer ao excluir/editar o último prompt dela.
  useEffect(() => {
    if (category === ALL_CATEGORIES) return;
    if (!prompts.some((prompt) => prompt.category === category)) setCategory(ALL_CATEGORIES);
  }, [prompts, category]);

  const filtered = useMemo(
    () =>
      filterPrompts(prompts, {
        search,
        category: category === ALL_CATEGORIES ? undefined : category,
        favorites: favoriteIds,
        segment: SEGMENT_FILTER[segment],
      }),
    [prompts, search, category, favoriteIds, segment]
  );

  const toggleFavorite = (id: string) => {
    const next = new Set(favoriteIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFavoriteIds(next);
    saveFavoritePromptIds([...next]);
  };

  const handleCopy = (prompt: PromptTemplate) => {
    navigator.clipboard?.writeText(prompt.content).catch(() => {});
    setCopiedId(prompt.id);
    window.setTimeout(() => setCopiedId(null), 1400);
    void markPromptUsed(prompt.id).then((counted) => {
      if (!counted) return;
      setPrompts((prev) =>
        prev.map((item) =>
          item.id === prompt.id ? { ...item, usage_count: item.usage_count + 1 } : item
        )
      );
    });
  };

  const handleSaved = (saved: PromptTemplate, mode: 'create' | 'update') => {
    setPrompts((prev) =>
      mode === 'create' ? [saved, ...prev] : prev.map((item) => (item.id === saved.id ? saved : item))
    );
    setNotice({
      tone: 'success',
      message:
        mode === 'create'
          ? `Prompt "${saved.title}" criado (v${saved.version}).`
          : `Prompt "${saved.title}" atualizado para v${saved.version}.`,
    });
    setEditor(null);
  };

  const handleDeleted = (deleted: PromptTemplate) => {
    setPrompts((prev) => prev.filter((item) => item.id !== deleted.id));
    if (favoriteIds.has(deleted.id)) {
      const next = new Set(favoriteIds);
      next.delete(deleted.id);
      setFavoriteIds(next);
      saveFavoritePromptIds([...next]);
    }
    setNotice({ tone: 'info', message: `Prompt "${deleted.title}" excluído.` });
    setEditor(null);
  };

  const clearFilters = () => {
    setSearch('');
    setCategory(ALL_CATEGORIES);
    setSegment('Todos');
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Prompts Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
        <div className="px-3 pt-3 pb-3 flex items-center gap-2 border-b border-[#EAE6DF]">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar prompts..."
              aria-label="Buscar prompts"
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo prompt"
            aria-label="Novo prompt"
            onClick={() => setEditor({ prompt: null })}
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll px-2.5 py-3 flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => setCategory(ALL_CATEGORIES)}
            aria-pressed={category === ALL_CATEGORIES}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] transition-colors cursor-pointer ${
              category === ALL_CATEGORIES
                ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
            }`}
          >
            <span>Todos os Prompts</span>
            <span className="text-[11.5px] text-[#8C877E] tabular-nums">
              {loading ? '…' : prompts.length}
            </span>
          </button>

          {categories.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                aria-pressed={active}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                    : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                }`}
              >
                <span className="truncate">{cat.label}</span>
                <span className="text-[11.5px] text-[#8C877E] tabular-nums">{cat.count}</span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
        {/* Breadcrumb */}
        <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Biblioteca de Prompts</span>
        </div>

        <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-4">
          {/* Header Row */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div>
              <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
                Biblioteca de Prompts
              </h1>
              <p className="text-[12.5px] text-[#7A756C] mt-1 max-w-[460px]">
                Catálogo de comandos e instruções reutilizáveis para agilizar suas interações com a IA.
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <div className="relative w-[190px]">
                <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Buscar"
                  aria-label="Buscar na biblioteca"
                  className="w-full h-9 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
                />
              </div>

              <div className="relative">
                <Filter className="w-3.5 h-3.5 text-[#6E6A63] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  aria-label="Filtrar por categoria"
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  className="h-9 pl-8 pr-7 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] appearance-none hover:border-[#CFC9BD] cursor-pointer focus:outline-none focus:border-[#C9C2B6]"
                >
                  <option value={ALL_CATEGORIES}>Categoria</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              <button
                type="button"
                onClick={() => setEditor({ prompt: null })}
                className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.8]" aria-hidden="true" />
                <span>Novo Prompt</span>
              </button>
            </div>
          </div>

          {error ? (
            <Alert tone="danger" title="Não foi possível carregar a biblioteca">
              <div className="flex flex-wrap items-center gap-2">
                <span>{error}</span>
                <Button size="sm" variant="secondary" onClick={() => void load()}>
                  Tentar novamente
                </Button>
              </div>
            </Alert>
          ) : null}

          {notice ? (
            <Alert tone={notice.tone === 'success' ? 'success' : 'info'}>{notice.message}</Alert>
          ) : null}

          {/* Segmented Pills */}
          <div className="inline-flex items-center bg-[#F1EEE8] border border-[#E5E0D6] rounded-xl p-0.5 self-start flex-wrap">
            {SEGMENTS.map((tab) => {
              const active = segment === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSegment(tab)}
                  aria-pressed={active}
                  className={`px-3 py-1 rounded-lg text-[12px] transition-all cursor-pointer ${
                    active
                      ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>

          {/* 3-Column Prompt Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pb-6">
            {loading ? (
              <div className="col-span-full flex items-center justify-center gap-2 py-16 text-[12px] text-[#7A756C]">
                <Spinner label="Carregando prompts" />
                <span>Carregando prompts…</span>
              </div>
            ) : filtered.length === 0 ? (
              <div className="col-span-full">
                <EmptyState
                  icon={<BookMarked size={26} aria-hidden="true" />}
                  title={
                    prompts.length === 0
                      ? 'Nenhum prompt na biblioteca'
                      : 'Nenhum prompt encontrado'
                  }
                  description={
                    prompts.length === 0
                      ? 'Crie o primeiro template reutilizável para reaproveitar instruções com variáveis.'
                      : 'Ajuste a busca, a categoria ou o filtro selecionado para ver outros prompts.'
                  }
                  action={
                    prompts.length === 0 ? (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => setEditor({ prompt: null })}
                        icon={<Plus size={12} aria-hidden="true" />}
                      >
                        Novo prompt
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={clearFilters}>
                        Limpar filtros
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              filtered.map((item) => (
                <PromptCard
                  key={item.id}
                  prompt={item}
                  starred={favoriteIds.has(item.id)}
                  copied={copiedId === item.id}
                  onToggleStar={() => toggleFavorite(item.id)}
                  onCopy={() => handleCopy(item)}
                  onOpen={() => setEditor({ prompt: item })}
                />
              ))
            )}
          </div>
        </div>
      </main>

      {editor ? (
        <PromptEditorModal
          key={editor.prompt?.id ?? 'new'}
          prompt={editor.prompt}
          onClose={closeEditor}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
        />
      ) : null}
    </div>
  );
}
