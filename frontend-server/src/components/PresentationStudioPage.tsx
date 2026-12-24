import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  Presentation,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  Alert,
  Badge,
  EmptyState,
  Field,
  Modal,
  SelectInput,
  Spinner,
  TextInput,
} from './ui';
import {
  addPresentationSlide,
  aiEditPresentation,
  createPresentation,
  deletePresentation,
  deletePresentationSlide,
  exportPresentation,
  exportPresentationFile,
  fetchPresentations,
  isBinaryExportUnavailable,
  SLIDE_LAYOUTS,
  updatePresentation,
  updatePresentationSlide,
  type PresentationDeck,
  type PresentationSlide,
  type StructuredArtifact,
} from '../lib/presentations';
import {
  artifactSizeLabel,
  downloadPythonArtifact,
  generatePythonPdf,
  generatePythonSlides,
} from '../lib/pythonArtifacts';

type PanelTab = 'roteiro' | 'layout' | 'estilos';
type ViewMode = 'grid' | 'columns' | 'list';

const THEMES = [
  'Minimalista Claro · Inter / Inter Mono',
  'Editorial · Inter / DM Serif',
  'Técnico · JetBrains Mono',
];

const PALETTE = [
  { name: 'Alabastro', color: '#F7F5F0' },
  { name: 'Off-White', color: '#FDFBF7' },
  { name: 'Carvão', color: '#1E1D1B' },
  { name: 'Areia', color: '#E8E0D2' },
];

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

/** Miniatura do slide: título + primeiras linhas do conteúdo real. */
function SlideThumb({ slide, compact }: { slide: PresentationSlide; compact: boolean }) {
  return (
    <div
      className={`flex w-full flex-col gap-1 overflow-hidden rounded-md border border-[#EAE6DF] bg-white p-2 ${
        compact ? 'aspect-[16/9]' : 'aspect-[16/10]'
      }`}
    >
      <div className="h-1.5 w-2/3 truncate rounded-sm bg-[#1E1D1B]" />
      <p className="m-0 truncate text-[9px] font-medium text-[#4A4640]">{slide.title}</p>
      {slide.bullets.slice(0, compact ? 2 : 3).map((bullet) => (
        <div key={bullet} className="flex items-center gap-1">
          <span className="h-1 w-1 shrink-0 rounded-full bg-[#D98A6C]" aria-hidden="true" />
          <span className="truncate text-[8px] text-[#8C877E]">{bullet}</span>
        </div>
      ))}
    </div>
  );
}

/** Estúdio de Apresentações ligado aos decks persistidos do backend. */
export function PresentationStudioPage() {
  const [decks, setDecks] = useState<PresentationDeck[]>([]);
  const [deckId, setDeckId] = useState<string | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<PanelTab>('roteiro');
  const [fit, setFit] = useState('Fit (68%)');
  const [viewMode, setViewMode] = useState<ViewMode>('columns');
  const [deckTitleDraft, setDeckTitleDraft] = useState('');
  const [aiInstruction, setAiInstruction] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editBullets, setEditBullets] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportKind, setExportKind] = useState<'pptx' | 'pdf' | 'png'>('pptx');
  const [artifact, setArtifact] = useState<StructuredArtifact | null>(null);
  const [presentOpen, setPresentOpen] = useState(false);
  const [presentIndex, setPresentIndex] = useState(0);
  const [newDeckOpen, setNewDeckOpen] = useState(false);
  const [newDeckTitle, setNewDeckTitle] = useState('Apresentação Institucional');

  const load = useCallback(async () => {
    try {
      const data = await fetchPresentations();
      const list = Array.isArray(data.decks) ? data.decks : [];
      setDecks(list);
      setDeckId((prev) => prev ?? list[0]?.id ?? null);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar as apresentações.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const deck = decks.find((item) => item.id === deckId) ?? decks[0] ?? null;
  const slide = deck?.slides[Math.min(slideIndex, Math.max(0, deck.slides.length - 1))] ?? null;

  useEffect(() => {
    setDeckTitleDraft(deck?.title ?? '');
    setSlideIndex(0);
  }, [deck?.id]);

  const applyDeck = (updated: PresentationDeck) => {
    setDecks((prev) =>
      prev.some((item) => item.id === updated.id)
        ? prev.map((item) => (item.id === updated.id ? updated : item))
        : [updated, ...prev]
    );
    setDeckId(updated.id);
  };

  const themeOptions = useMemo(() => {
    const options = [...THEMES];
    if (deck?.theme && !options.includes(deck.theme)) options.unshift(deck.theme);
    return options;
  }, [deck?.theme]);

  const saveDeckTitle = async () => {
    if (!deck || deckTitleDraft.trim() === deck.title) return;
    setBusy('deck-title');
    try {
      const { deck: updated } = await updatePresentation(deck.id, {
        title: deckTitleDraft.trim(),
      });
      applyDeck(updated);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível renomear a apresentação.'));
    } finally {
      setBusy(null);
    }
  };

  const handleCreateDeck = async () => {
    setBusy('create-deck');
    setError(null);
    try {
      const { deck: created } = await createPresentation({ title: newDeckTitle.trim() });
      setDecks((prev) => [created, ...prev]);
      setDeckId(created.id);
      setNewDeckOpen(false);
      setNotice(`Apresentação "${created.title}" criada.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível criar a apresentação.'));
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteDeck = async () => {
    if (!deck) return;
    setBusy('delete-deck');
    try {
      await deletePresentation(deck.id);
      setDecks((prev) => prev.filter((item) => item.id !== deck.id));
      setDeckId(null);
      setNotice('Apresentação removida do cérebro.');
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível excluir a apresentação.'));
    } finally {
      setBusy(null);
    }
  };

  const handleAddSlide = async () => {
    if (!deck) {
      setNewDeckOpen(true);
      return;
    }
    setBusy('add-slide');
    try {
      const { deck: updated } = await addPresentationSlide(deck.id, {
        title: `Slide ${deck.slides.length + 1}`,
        bullets: ['Novo tópico'],
        layout: 'topicos',
      });
      applyDeck(updated);
      setSlideIndex(Math.max(0, updated.slides.length - 1));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível adicionar o slide.'));
    } finally {
      setBusy(null);
    }
  };

  const openSlideEditor = (target: PresentationSlide) => {
    setEditTitle(target.title);
    setEditBullets(target.bullets.join('\n'));
    setEditOpen(true);
  };

  const handleSaveSlide = async () => {
    if (!deck || !slide) return;
    setBusy('save-slide');
    try {
      const { deck: updated } = await updatePresentationSlide(deck.id, slide.id, {
        title: editTitle.trim(),
        bullets: editBullets
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      });
      applyDeck(updated);
      setEditOpen(false);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível salvar o slide.'));
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSlide = async () => {
    if (!deck || !slide) return;
    setBusy('delete-slide');
    try {
      const { deck: updated } = await deletePresentationSlide(deck.id, slide.id);
      applyDeck(updated);
      setSlideIndex((prev) => Math.max(0, prev - 1));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível excluir o slide.'));
    } finally {
      setBusy(null);
    }
  };

  const handleAiEdit = async () => {
    if (!deck || !aiInstruction.trim()) return;
    setBusy('ai');
    setError(null);
    setNotice(null);
    try {
      const result = await aiEditPresentation(deck.id, aiInstruction.trim(), slide?.id);
      applyDeck(result.deck);
      setAiInstruction('');
      setNotice(`${result.updated} slide(s) ajustado(s) por ${result.model_used}.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível ajustar o roteiro com IA.'));
    } finally {
      setBusy(null);
    }
  };

  const patchLayout = async (layout: string) => {
    if (!deck || !slide) return;
    setBusy('layout');
    try {
      const { deck: updated } = await updatePresentationSlide(deck.id, slide.id, { layout });
      applyDeck(updated);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível trocar o layout.'));
    } finally {
      setBusy(null);
    }
  };

  const patchTheme = async (theme: string) => {
    if (!deck) return;
    setBusy('theme');
    try {
      const { deck: updated } = await updatePresentation(deck.id, { theme });
      applyDeck(updated);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível salvar o tema.'));
    } finally {
      setBusy(null);
    }
  };

  const handleExport = async () => {
    if (!deck) return;
    setBusy('export');
    setArtifact(null);
    setError(null);
    try {
      const result = await exportPresentation(deck.id, exportKind);
      setArtifact(result.artifact);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível gerar a estrutura de exportação.'));
    } finally {
      setBusy(null);
    }
  };

  const downloadArtifact = () => {
    if (!artifact) return;
    const blob = new Blob([JSON.stringify(artifact, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${artifact.kind}-${artifact.id}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const runPythonExport = async (kind: 'pptx' | 'pdf', prefix = ''): Promise<boolean> => {
    if (!deck) return false;
    setBusy(`python-export:${kind}`);
    setError(null);
    setNotice(null);
    try {
      const file =
        kind === 'pptx'
          ? await generatePythonSlides({
              title: deck.title,
              subtitle: deck.subtitle,
              slides: deck.slides.map((item) => ({
                title: item.title,
                bullets: item.bullets,
                notes: item.notes ?? '',
              })),
            })
          : await generatePythonPdf({
              title: deck.title,
              sections: deck.slides.map((item) => ({
                title: item.title,
                bullets: item.bullets,
              })),
            });
      downloadPythonArtifact(file);
      setNotice(`${prefix}${file.filename} gerado pelo Python (${artifactSizeLabel(file.size_bytes)}).`);
      return true;
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível gerar o arquivo pelo Python.'));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleBinaryExport = async (kind: 'pptx' | 'pdf') => {
    if (!deck) return;
    setBusy(`export-file:${kind}`);
    setError(null);
    setNotice(null);
    try {
      const blob = await exportPresentationFile(deck.id, kind);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${deck.title
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'apresentacao'}.${kind}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setNotice(`Arquivo ${kind.toUpperCase()} gerado e baixado.`);
    } catch (reason) {
      if (isBinaryExportUnavailable(reason)) {
        setBusy(null);
        const generated = await runPythonExport(kind, 'Export Rust indisponível; ');
        if (!generated) {
          setNotice(
            'Export binário indisponível neste runtime; gere a estrutura JSON abaixo.'
          );
        }
      } else {
        setError(errorMessage(reason, 'Não foi possível gerar o arquivo binário.'));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDeckTitleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
  };

  const viewColumns =
    viewMode === 'list'
      ? 'lg:grid-cols-[230px_minmax(0,1fr)_300px]'
      : viewMode === 'grid'
        ? 'lg:grid-cols-[160px_minmax(0,1fr)_300px]'
        : 'lg:grid-cols-[190px_minmax(0,1fr)_300px]';

  const presentSlide = deck?.slides[Math.min(presentIndex, Math.max(0, deck.slides.length - 1))] ?? null;

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0] thin-scroll">
      <div className="shrink-0 border-b border-[#EAE6DF] px-5 py-2.5 text-[12.5px]">
        <span className="text-[#7A756C]">Projetos</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="text-[#7A756C]">{deck ? deck.title : 'Apresentações'}</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Estúdio de Apresentações</span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EAE6DF] px-5 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <input
            aria-label="Título da apresentação"
            value={deckTitleDraft}
            onChange={(event) => setDeckTitleDraft(event.target.value)}
            onBlur={() => void saveDeckTitle()}
            onKeyDown={handleDeckTitleKey}
            placeholder="Nova apresentação"
            disabled={!deck || busy === 'deck-title'}
            className="m-0 h-7 min-w-0 max-w-[340px] rounded-lg border border-transparent bg-transparent px-1 text-[16px] font-semibold tracking-[-0.01em] text-[#1E1D1B] focus:border-[#C9C2B6] focus:bg-white focus:outline-none disabled:opacity-60"
          />
          <span className="shrink-0 text-[11px] text-[#8C877E]">
            {deck ? '• Salvo no cérebro' : loading ? '• Carregando…' : '• Nenhuma apresentação'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {decks.length > 0 ? (
            <select
              aria-label="Apresentação"
              value={deck?.id ?? ''}
              onChange={(event) => setDeckId(event.target.value)}
              className="h-7 max-w-[200px] rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B]"
            >
              {decks.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          ) : null}
          <select
            aria-label="Zoom do slide"
            value={fit}
            onChange={(event) => setFit(event.target.value)}
            className="h-7 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B]"
          >
            <option>Fit (68%)</option>
            <option>100%</option>
            <option>125%</option>
          </select>
          <div className="flex items-center gap-0.5 rounded-lg border border-[#E5E0D6] bg-white p-0.5">
            {(
              [
                { id: 'grid' as const, icon: LayoutGrid, label: 'Grade de slides' },
                { id: 'columns' as const, icon: Columns2, label: 'Dois painéis' },
                { id: 'list' as const, icon: List, label: 'Lista de slides' },
              ]
            ).map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                aria-pressed={viewMode === id}
                onClick={() => setViewMode(id)}
                className={`rounded-md p-1 ${
                  viewMode === id
                    ? 'bg-[#EFECE5] text-[#1E1D1B]'
                    : 'text-[#6E6A63] hover:bg-[#EFECE5]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setPresentIndex(slideIndex);
              setPresentOpen(true);
            }}
            disabled={!deck || deck.slides.length === 0}
            className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
          >
            <Presentation className="h-3.5 w-3.5" /> Apresentar
          </button>
          <button
            type="button"
            onClick={() => {
              setArtifact(null);
              setExportOpen(true);
            }}
            disabled={!deck}
            className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> Exportar PPTX / PDF
          </button>
        </div>
      </div>

      {error ? (
        <div className="px-5 pt-3">
          <Alert tone="danger">{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="px-5 pt-3">
          <Alert tone="info">{notice}</Alert>
        </div>
      ) : null}

      <div className={`grid min-h-0 flex-1 grid-cols-1 ${viewColumns}`}>
        {/* Coluna de slides */}
        <aside className="flex min-h-0 flex-col border-r border-[#EAE6DF] bg-[#FAF8F4]">
          <div className="flex items-center justify-between px-3 pb-1 pt-3">
            <div>
              <p className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">Slides</p>
              <p className="m-0 text-[10.5px] text-[#8C877E]">
                {deck ? `${deck.slides.length} slides` : 'sem apresentação'}
              </p>
            </div>
            <button
              type="button"
              aria-label="Adicionar slide"
              onClick={() => void handleAddSlide()}
              disabled={busy === 'add-slide'}
              className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5] disabled:opacity-50"
            >
              {busy === 'add-slide' ? (
                <Spinner label="Adicionando slide" className="h-3.5 w-3.5" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 thin-scroll">
            {loading ? (
              <div className="flex items-center gap-1.5 text-[11px] text-[#8C877E]">
                <Spinner label="Carregando apresentações" /> Carregando…
              </div>
            ) : !deck ? (
              <EmptyState
                className="py-6"
                icon={<Presentation size={20} aria-hidden="true" />}
                title="Nenhuma apresentação"
                description="Crie a primeira apresentação para começar."
                action={
                  <button
                    type="button"
                    onClick={() => setNewDeckOpen(true)}
                    className="rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                  >
                    Criar apresentação
                  </button>
                }
              />
            ) : (
              deck.slides.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSlideIndex(index)}
                  aria-current={index === slideIndex ? 'true' : undefined}
                  className={`flex items-start gap-1.5 rounded-lg border p-1 text-left ${
                    index === slideIndex
                      ? 'border-[#D98A6C] bg-white'
                      : 'border-transparent hover:border-[#E5E0D6]'
                  }`}
                >
                  <span className="w-3 shrink-0 pt-1 text-[10px] tabular-nums text-[#8C877E]">
                    {index + 1}
                  </span>
                  <SlideThumb slide={item} compact={viewMode === 'grid'} />
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Canvas do slide */}
        <section className="flex min-h-0 flex-col overflow-hidden bg-[#F1EEE8]">
          {deck && slide ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#EAE6DF] bg-[#F7F5F0] px-4 py-1.5 text-[11px] text-[#6E6A63]">
              <span>
                Slide {slideIndex + 1} de {deck.slides.length} · {slide.layout}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSlideIndex((prev) => Math.max(0, prev - 1))}
                  disabled={slideIndex === 0}
                  className="rounded-md border border-[#E5E0D6] bg-white p-1 hover:border-[#CFC9BD] disabled:opacity-40"
                  aria-label="Slide anterior"
                >
                  <ChevronRight className="h-3 w-3 rotate-180" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSlideIndex((prev) => Math.min(deck.slides.length - 1, prev + 1))
                  }
                  disabled={slideIndex >= deck.slides.length - 1}
                  className="rounded-md border border-[#E5E0D6] bg-white p-1 hover:border-[#CFC9BD] disabled:opacity-40"
                  aria-label="Próximo slide"
                >
                  <ChevronRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => openSlideEditor(slide)}
                  className="flex items-center gap-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1 hover:border-[#CFC9BD]"
                >
                  <Pencil className="h-3 w-3" /> Editar
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteSlide()}
                  disabled={busy === 'delete-slide'}
                  className="flex items-center gap-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1 text-[#B4473A] hover:border-[#E8C3BE] disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" /> Excluir
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6 thin-scroll">
            {deck && slide ? (
              <article
                aria-label={`Slide ${slideIndex + 1}: ${slide.title}`}
                style={{
                  transform: `scale(${fit === '100%' ? 1 : fit === '125%' ? 1.25 : 0.68})`,
                }}
                className="aspect-[16/10] w-full max-w-[680px] rounded-xl bg-white p-9 shadow-[0_10px_30px_rgba(30,29,27,0.08)] transition-transform"
              >
                <div className="flex h-full flex-col">
                  <p className="m-0 text-[10px] uppercase tracking-[0.18em] text-[#8C877E]">
                    {deck.title}
                    {deck.subtitle ? ` · ${deck.subtitle}` : ''}
                  </p>
                  <h2 className="mb-2 mt-3 text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] text-[#1E1D1B]">
                    {slide.title}
                  </h2>
                  {slide.bullets.length === 0 ? (
                    <p className="m-0 text-[12.5px] text-[#57534E]">
                      Sem conteúdo ainda. Use “Editar” ou peça um ajuste à IA.
                    </p>
                  ) : slide.layout === 'duas-colunas' ? (
                    <div className="mt-2 grid grid-cols-2 gap-6">
                      {slide.bullets.map((bullet) => (
                        <p key={bullet} className="m-0 text-[12px] leading-relaxed text-[#57534E]">
                          {bullet}
                        </p>
                      ))}
                    </div>
                  ) : slide.layout === 'metrica' ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <p className="m-0 text-[30px] font-semibold text-[#B5663F]">
                        {slide.bullets[0] ?? '—'}
                      </p>
                      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                        {slide.bullets.slice(1).map((bullet) => (
                          <li key={bullet} className="flex items-center gap-2 text-[12px] text-[#57534E]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#D98A6C]" aria-hidden="true" />
                            {bullet}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : slide.layout === 'tabela' ? (
                    <table className="mt-2 w-full border-collapse text-left text-[11.5px]">
                      <tbody>
                        {slide.bullets.map((bullet, index) => (
                          <tr key={bullet} className="border-b border-[#EFECE5]">
                            <td className="py-1.5 pr-2 font-medium text-[#1E1D1B]">{index + 1}</td>
                            <td className="py-1.5 text-[#57534E]">{bullet}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
                      {slide.bullets.map((bullet) => (
                        <li key={bullet} className="flex items-start gap-2 text-[12px] leading-relaxed text-[#57534E]">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#D98A6C]" aria-hidden="true" />
                          {bullet}
                        </li>
                      ))}
                    </ul>
                  )}
                  {slide.notes ? (
                    <p className="m-0 mt-3 rounded-lg bg-[#F7F5F0] px-2 py-1.5 text-[10px] text-[#7A756C]">
                      Notas: {slide.notes}
                    </p>
                  ) : null}
                  <div className="mt-auto flex items-center justify-between border-t border-[#EFECE5] pt-2 text-[9.5px] text-[#8C877E]">
                    <span>Calmon Studio • 2026</span>
                    <span className="tabular-nums">{String(slideIndex + 1).padStart(2, '0')}</span>
                  </div>
                </div>
              </article>
            ) : (
              <p className="m-0 text-[12px] text-[#8C877E]">
                Selecione ou crie uma apresentação para editar os slides.
              </p>
            )}
          </div>
        </section>

        {/* Painel direito */}
        <aside className="flex min-h-0 flex-col border-l border-[#EAE6DF] bg-white">
          <div className="flex shrink-0 items-center gap-4 border-b border-[#EAE6DF] px-3 text-[12px]">
            {(
              [
                ['roteiro', 'Roteiro IA'],
                ['layout', 'Layout'],
                ['estilos', 'Estilos'],
              ] as Array<[PanelTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-selected={tab === id}
                role="tab"
                className={`border-b-2 py-2.5 ${
                  tab === id
                    ? 'border-[#1E1D1B] font-medium text-[#1E1D1B]'
                    : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 thin-scroll">
            {tab === 'roteiro' ? (
              <>
                <div>
                  <h2 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                    Estrutura &amp; Conteúdo (AI Outline)
                  </h2>
                  <div className="mt-2 rounded-xl border border-[#E5E0D6] bg-white px-2.5 py-2">
                    <label className="m-0 text-[10.5px] text-[#8C877E]" htmlFor="ai-instruction">
                      Pedir ajuste à IA:
                    </label>
                    <div className="mt-1 flex items-start gap-1.5">
                      <input
                        id="ai-instruction"
                        value={aiInstruction}
                        onChange={(event) => setAiInstruction(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void handleAiEdit();
                        }}
                        placeholder="Ex.: adicione uma seção sobre segurança no slide atual"
                        className="min-w-0 flex-1 bg-transparent text-[11px] text-[#2C2A27] placeholder:italic placeholder:text-[#9A948A] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label="Enviar ajuste para a IA"
                        onClick={() => void handleAiEdit()}
                        disabled={!deck || !aiInstruction.trim() || busy === 'ai'}
                        className="shrink-0 text-[#8C877E] hover:text-[#1E1D1B] disabled:opacity-40"
                      >
                        {busy === 'ai' ? (
                          <Spinner label="Ajustando roteiro" className="h-3 w-3" />
                        ) : (
                          <Send className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[11px]">
                  {deck?.slides.map((item, index) => (
                    <li key={item.id}>
                      <div
                        className={`flex items-center gap-1.5 rounded-md px-1 py-1 ${
                          index === slideIndex ? 'bg-[#F7F5F0]' : 'hover:bg-[#F7F5F0]'
                        }`}
                      >
                        {index === slideIndex ? (
                          <ChevronDown className="h-3 w-3 text-[#8C877E]" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3 w-3 text-[#B8B2A6]" aria-hidden="true" />
                        )}
                        <button
                          type="button"
                          onClick={() => setSlideIndex(index)}
                          className="min-w-0 flex-1 truncate text-left text-[#4A4640]"
                        >
                          Slide {index + 1}: {item.title}
                        </button>
                        <button
                          type="button"
                          aria-label={`Editar slide ${index + 1}`}
                          onClick={() => openSlideEditor(item)}
                          className="shrink-0 text-[#8C877E] hover:text-[#1E1D1B]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Excluir slide ${index + 1}`}
                          onClick={() => {
                            setSlideIndex(index);
                            void handleDeleteSlide();
                          }}
                          className="shrink-0 text-[#8C877E] hover:text-[#B4473A]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setNewDeckOpen(true)}
                    className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-1 text-[10.5px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                  >
                    Nova apresentação
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteDeck()}
                    disabled={!deck || busy === 'delete-deck'}
                    className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-1 text-[10.5px] text-[#B4473A] hover:border-[#E8C3BE] disabled:opacity-40"
                  >
                    Excluir apresentação
                  </button>
                </div>
              </>
            ) : tab === 'layout' ? (
              <div>
                <h2 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                  Layouts do Slide
                </h2>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {SLIDE_LAYOUTS.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => void patchLayout(card.id)}
                      disabled={!slide || busy === 'layout'}
                      aria-pressed={slide?.layout === card.id}
                      className={`flex flex-col gap-1 rounded-xl border p-1.5 text-left disabled:opacity-50 ${
                        slide?.layout === card.id
                          ? 'border-[#D98A6C] bg-[#FDF6F2]'
                          : 'border-[#E5E0D6] bg-white hover:border-[#CFC9BD]'
                      }`}
                    >
                      <div className="flex aspect-[4/3] flex-col gap-1 rounded-md bg-[#F7F5F0] p-1.5">
                        <div className="h-1.5 w-2/3 rounded-sm bg-[#D6D0C4]" />
                        <div className="flex flex-1 gap-1">
                          <div className="flex-1 rounded-sm bg-[#E8E0D2]" />
                          <div className="flex-1 rounded-sm bg-[#EFECE5]" />
                        </div>
                      </div>
                      <span className="text-[10px] text-[#4A4640]">{card.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <h2 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                    Estilo &amp; Tipografia
                  </h2>
                  <select
                    aria-label="Tema do slide"
                    value={deck?.theme ?? ''}
                    onChange={(event) => void patchTheme(event.target.value)}
                    disabled={!deck || busy === 'theme'}
                    className="mt-2 h-8 w-full rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] disabled:opacity-50"
                  >
                    {themeOptions.map((theme) => (
                      <option key={theme} value={theme}>
                        {theme}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <p className="m-0 text-[11px] text-[#6E6A63]">Paleta de Cores do Slide</p>
                  <div className="mt-1.5 flex gap-2">
                    {PALETTE.map((item) => (
                      <div key={item.name} className="flex flex-col items-center gap-1">
                        <span
                          aria-hidden="true"
                          className="h-7 w-10 rounded-md border border-[#E5E0D6]"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-[9.5px] text-[#8C877E]">{item.name}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-2 text-[10.5px] text-[#7A756C]">
                  Tema e metadados são gravados no cérebro via PUT /presentations/:id.
                </div>
              </>
            )}

            <div className="mt-auto flex items-center gap-1.5 border-t border-[#EFECE5] pt-2 text-[10px] text-[#8C877E]">
              <Sparkles className="h-3 w-3" aria-hidden="true" /> Sugestões da IA se adaptam ao
              slide selecionado.
            </div>
          </div>
        </aside>
      </div>

      {newDeckOpen ? (
        <Modal
          title="Nova apresentação"
          description="Cria o deck no cérebro local com um slide inicial."
          onClose={() => setNewDeckOpen(false)}
          size="sm"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewDeckOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleCreateDeck()}
                disabled={busy === 'create-deck' || !newDeckTitle.trim()}
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
              >
                {busy === 'create-deck' ? 'Criando…' : 'Criar'}
              </button>
            </div>
          }
        >
          <Field label="Título" htmlFor="new-deck-title">
            <TextInput
              id="new-deck-title"
              value={newDeckTitle}
              onChange={(event) => setNewDeckTitle(event.target.value)}
              placeholder="Apresentação Institucional"
            />
          </Field>
        </Modal>
      ) : null}

      {editOpen && slide ? (
        <Modal
          title="Editar slide"
          description={`Slide ${slideIndex + 1}`}
          onClose={() => setEditOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleSaveSlide()}
                disabled={busy === 'save-slide'}
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
              >
                {busy === 'save-slide' ? 'Salvando…' : 'Salvar slide'}
              </button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Título" htmlFor="slide-title">
              <TextInput
                id="slide-title"
                value={editTitle}
                onChange={(event) => setEditTitle(event.target.value)}
              />
            </Field>
            <Field label="Tópicos (um por linha)" htmlFor="slide-bullets">
              <textarea
                id="slide-bullets"
                rows={6}
                value={editBullets}
                onChange={(event) => setEditBullets(event.target.value)}
                className="w-full resize-y rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[12px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
              />
            </Field>
          </div>
        </Modal>
      ) : null}

      {exportOpen ? (
        <Modal
          title="Exportar apresentação"
          description="O backend gera a estrutura do artefato a partir do deck salvo."
          onClose={() => setExportOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExportOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={busy === 'export' || !deck}
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
              >
                {busy === 'export' ? 'Gerando…' : 'Gerar estrutura'}
              </button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Formato" htmlFor="export-kind">
              <SelectInput
                id="export-kind"
                value={exportKind}
                onChange={(event) =>
                  setExportKind(event.target.value as 'pptx' | 'pdf' | 'png')
                }
              >
                <option value="pptx">PPTX</option>
                <option value="pdf">PDF</option>
                <option value="png">PNG</option>
              </SelectInput>
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              {(['pptx', 'pdf'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => void handleBinaryExport(kind)}
                  disabled={!deck || busy !== null}
                  className="flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === `export-file:${kind}` ? (
                    <Spinner label={`Gerando ${kind}`} className="h-3 w-3" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  Baixar {kind.toUpperCase()}
                </button>
              ))}
              <span className="text-[10px] text-[#8C877E]">
                PPTX/PDF binário: Rust no Axum, com fallback automático para o worker Python.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(['pptx', 'pdf'] as const).map((kind) => (
                <button
                  key={`python-${kind}`}
                  type="button"
                  onClick={() => void runPythonExport(kind)}
                  disabled={!deck || busy !== null}
                  className="flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === `python-export:${kind}` ? (
                    <Spinner label={`Gerando ${kind} com Python`} className="h-3 w-3" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  Python {kind.toUpperCase()}
                </button>
              ))}
              <span className="text-[10px] text-[#8C877E]">
                Gerado localmente pelo worker Python (python-pptx / reportlab).
              </span>
            </div>
            {artifact ? (
              <div className="rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="success">{artifact.kind}</Badge>
                  <span className="font-medium text-[#1E1D1B]">{artifact.title}</span>
                  {artifact.model_used ? (
                    <span className="text-[10px] text-[#8C877E]">{artifact.model_used}</span>
                  ) : null}
                </div>
                {artifact.subtitle ? (
                  <p className="m-0 mt-1 text-[#6E6A63]">{artifact.subtitle}</p>
                ) : null}
                <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
                  {(artifact.slides ?? []).map((item, index) => (
                    <li key={index} className="text-[11px] text-[#4A4640]">
                      <strong className="font-medium">{item.title ?? `Slide ${index + 1}`}</strong>
                      {item.bullets?.length ? ` · ${item.bullets.join('; ')}` : ''}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={downloadArtifact}
                  className="mt-2 flex items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2 py-1 text-[10.5px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                >
                  <Download className="h-3 w-3" /> Baixar JSON
                </button>
                <p className="m-0 mt-1.5 text-[10px] text-[#8C877E]">
                  O backend devolve a estrutura; a conversão binária para .pptx/.pdf ainda não é
                  produzida por esta rota.
                </p>
              </div>
            ) : (
              <p className="m-0 text-[11px] text-[#8C877E]">
                Escolha o formato e gere a estrutura a partir dos slides salvos.
              </p>
            )}
          </div>
        </Modal>
      ) : null}

      {presentOpen && deck && presentSlide ? (
        <Modal
          title="Modo Apresentação"
          description={`Slide ${presentIndex + 1} de ${deck.slides.length}`}
          onClose={() => setPresentOpen(false)}
          size="lg"
          footer={
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setPresentIndex((prev) => Math.max(0, prev - 1))}
                disabled={presentIndex === 0}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B] disabled:opacity-40"
              >
                Anterior
              </button>
              <button
                type="button"
                onClick={() =>
                  setPresentIndex((prev) => Math.min(deck.slides.length - 1, prev + 1))
                }
                disabled={presentIndex >= deck.slides.length - 1}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B] disabled:opacity-40"
              >
                Próximo
              </button>
            </div>
          }
        >
          <article className="aspect-[16/10] w-full rounded-xl bg-white p-8 shadow-[0_10px_30px_rgba(30,29,27,0.08)]">
            <p className="m-0 text-[10px] uppercase tracking-[0.18em] text-[#8C877E]">
              {deck.title}
            </p>
            <h2 className="mb-2 mt-3 text-[28px] font-semibold leading-tight text-[#1E1D1B]">
              {presentSlide.title}
            </h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {presentSlide.bullets.map((bullet) => (
                <li key={bullet} className="flex items-start gap-2 text-[12.5px] leading-relaxed text-[#57534E]">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#D98A6C]" aria-hidden="true" />
                  {bullet}
                </li>
              ))}
            </ul>
          </article>
        </Modal>
      ) : null}
    </main>
  );
}
