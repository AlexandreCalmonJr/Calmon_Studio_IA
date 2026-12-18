import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  LayoutGrid,
  List,
  Mic,
  Pencil,
  Plus,
  Presentation,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';

type PanelTab = 'roteiro' | 'layout' | 'estilos';
type SlideVariant = 'title' | 'agents' | 'metrics' | 'timeline' | 'architecture' | 'compare' | 'table';

interface SlideSummary {
  id: number;
  title: string;
  variant: SlideVariant;
}

const SLIDES: SlideSummary[] = [
  { id: 1, title: 'Introdução & Visão Geral', variant: 'title' },
  { id: 2, title: 'Arquitetura Local', variant: 'agents' },
  { id: 3, title: 'Modelos & Hardware', variant: 'architecture' },
  { id: 4, title: 'Métricas de Eficiência', variant: 'metrics' },
  { id: 5, title: 'Roadmap 2026', variant: 'timeline' },
  { id: 6, title: 'Comparativo de Custos', variant: 'compare' },
  { id: 7, title: 'Próximos Passos', variant: 'table' },
  { id: 8, title: 'Encerramento', variant: 'title' },
];

const OUTLINE = [
  { id: 1, label: 'Slide 1: Introdução & Visão Geral', state: 'Atual', expanded: true },
  { id: 2, label: 'Slide 2: Arquitetura Local', state: 'Próximo' },
  { id: 3, label: 'Slide 3: Modelos & Hardware', state: '' },
  { id: 4, label: 'Slide 4: Métricas de Eficiência', state: '' },
];

const LAYOUT_CARDS = [
  { id: 'two-col', title: 'Título + 2 Colunas' },
  { id: 'metric', title: 'Título + Destaque Métrico' },
  { id: 'topics', title: 'Lista de Tópicos' },
  { id: 'media', title: 'Mídia + Texto Lateral' },
];

const PALETTE = [
  { name: 'Alabastro', color: '#F7F5F0' },
  { name: 'Off-White', color: '#FDFBF7' },
  { name: 'Carvão', color: '#1E1D1B' },
  { name: 'Areia', color: '#E8E0D2' },
];

/** Miniatura de slide: wireframe curto por variante. */
function SlideThumb({ variant }: { variant: SlideVariant }) {
  return (
    <div className="flex aspect-[16/9] w-full flex-col gap-1 overflow-hidden rounded-md border border-[#EAE6DF] bg-white p-2">
      <div className="h-1.5 w-2/3 rounded-sm bg-[#1E1D1B]" />
      <div className="h-1 w-1/2 rounded-sm bg-[#B8B2A6]" />
      {variant === 'metrics' ? (
        <div className="mt-auto grid grid-cols-3 gap-1">
          <div className="h-4 rounded-sm bg-[#EFECE5]" />
          <div className="h-4 rounded-sm bg-[#EFECE5]" />
          <div className="h-4 rounded-sm bg-[#EFECE5]" />
        </div>
      ) : variant === 'architecture' ? (
        <div className="mt-auto flex gap-1">
          <div className="h-4 flex-1 rounded-sm bg-[#E8E0D2]" />
          <div className="h-4 flex-1 rounded-sm bg-[#EFECE5]" />
        </div>
      ) : variant === 'timeline' ? (
        <div className="mt-auto flex items-center gap-1">
          <div className="h-1 flex-1 rounded-sm bg-[#D9CBB8]" />
          <div className="h-2 w-2 rounded-full bg-[#D98A6C]" />
        </div>
      ) : variant === 'table' ? (
        <div className="mt-auto flex flex-col gap-0.5">
          <div className="h-1 w-full rounded-sm bg-[#EFECE5]" />
          <div className="h-1 w-full rounded-sm bg-[#EFECE5]" />
          <div className="h-1 w-3/4 rounded-sm bg-[#EFECE5]" />
        </div>
      ) : variant === 'compare' ? (
        <div className="mt-auto flex gap-1">
          <div className="h-4 flex-1 rounded-sm bg-[#F7E9E1]" />
          <div className="h-4 flex-1 rounded-sm bg-[#EFECE5]" />
        </div>
      ) : (
        <div className="mt-auto flex gap-1">
          <div className="h-3 flex-1 rounded-sm bg-[#EFECE5]" />
          <div className="h-3 flex-1 rounded-sm bg-[#EFECE5]" />
        </div>
      )}
    </div>
  );
}

/** Estúdio de Apresentações: slides, canvas e painel de IA/layout/estilos. */
export function PresentationStudioPage() {
  const [selected, setSelected] = useState(0);
  const [tab, setTab] = useState<PanelTab>('roteiro');
  const [fit, setFit] = useState('Fit (68%)');
  const [layoutChoice, setLayoutChoice] = useState('two-col');
  const [styleTheme, setStyleTheme] = useState('Minimalista Claro · Inter / Inter Mono');

  const slide = SLIDES[selected] ?? SLIDES[0];

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0] thin-scroll">
      <div className="shrink-0 border-b border-[#EAE6DF] px-5 py-2.5 text-[12.5px]">
        <span className="text-[#7A756C]">Projetos</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="text-[#7A756C]">Apresentação Q1</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Estúdio de Apresentações</span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EAE6DF] px-5 py-3">
        <div className="flex items-center gap-2">
          <h1 className="m-0 text-[16px] font-semibold tracking-[-0.01em] text-[#1E1D1B]">
            Apresentação Institucional v2
          </h1>
          <span className="text-[11px] text-[#8C877E]">• Salvo localmente</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
            {[
              { id: 'grid', icon: LayoutGrid, label: 'Grade de slides' },
              { id: 'columns', icon: Columns2, label: 'Dois painéis' },
              { id: 'list', icon: List, label: 'Lista de slides' },
            ].map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]"
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
          <button
            type="button"
            className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
          >
            <Presentation className="h-3.5 w-3.5" /> Apresentar
          </button>
          <button
            type="button"
            className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
          >
            <Download className="h-3.5 w-3.5" /> Exportar PPTX / PDF
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[190px_minmax(0,1fr)_300px]">
        {/* Coluna de slides */}
        <aside className="flex min-h-0 flex-col border-r border-[#EAE6DF] bg-[#FAF8F4]">
          <div className="flex items-center justify-between px-3 pb-1 pt-3">
            <div>
              <p className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">Slides</p>
              <p className="m-0 text-[10.5px] text-[#8C877E]">{SLIDES.length} slides</p>
            </div>
            <button type="button" aria-label="Adicionar slide" className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]">
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 thin-scroll">
            {SLIDES.map((item, index) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelected(index)}
                aria-current={index === selected ? 'true' : undefined}
                className={`flex items-start gap-1.5 rounded-lg border p-1 text-left ${
                  index === selected
                    ? 'border-[#D98A6C] bg-white'
                    : 'border-transparent hover:border-[#E5E0D6]'
                }`}
              >
                <span className="w-3 shrink-0 pt-1 text-[10px] tabular-nums text-[#8C877E]">
                  {item.id}
                </span>
                <SlideThumb variant={item.variant} />
              </button>
            ))}
          </div>
        </aside>

        {/* Canvas do slide */}
        <section className="flex min-h-0 items-center justify-center overflow-auto bg-[#F1EEE8] p-6 thin-scroll">
          <article
            aria-label={`Slide ${slide.id}: ${slide.title}`}
            className="aspect-[16/10] w-full max-w-[680px] rounded-xl bg-white p-9 shadow-[0_10px_30px_rgba(30,29,27,0.08)]"
          >
            {selected === 0 ? (
              <div className="flex h-full flex-col">
                <p className="m-0 text-[10px] uppercase tracking-[0.18em] text-[#8C877E]">
                  Estratégia &amp; Visão
                </p>
                <h2 className="mb-2 mt-3 text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] text-[#1E1D1B]">
                  A Nova Era do Trabalho
                  <br />
                  Local-First
                </h2>
                <p className="m-0 text-[12.5px] text-[#57534E]">
                  Privacidade absoluta, autonomia computacional e inteligência sob seu controle.
                </p>
                <div className="mt-7 grid grid-cols-2 gap-8">
                  <div>
                    <p className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                      01. Soberania de Dados
                    </p>
                    <p className="m-0 mt-1.5 text-[11px] leading-relaxed text-[#6E6A63]">
                      Toda a inferência, indexação e armazenamento ocorrem inteiramente no hardware
                      local, sem dependência de conexões externas.
                    </p>
                  </div>
                  <div>
                    <p className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                      02. Latência Ultra-Baixa
                    </p>
                    <p className="m-0 mt-1.5 text-[11px] leading-relaxed text-[#6E6A63]">
                      Aceleração dedicada e modelos quantizados proporcionam respostas instantâneas,
                      eliminando latências de rede e filas na nuvem.
                    </p>
                  </div>
                </div>
                <div className="mt-auto flex items-center justify-between border-t border-[#EFECE5] pt-2 text-[9.5px] text-[#8C877E]">
                  <span>Calmon Studio • 2026</span>
                  <span className="tabular-nums">01</span>
                </div>
              </div>
            ) : (
              <div className="flex h-full flex-col">
                <p className="m-0 text-[10px] uppercase tracking-[0.18em] text-[#8C877E]">
                  Seção {slide.id}
                </p>
                <h2 className="mb-3 mt-3 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
                  {slide.title}
                </h2>
                <div className="flex flex-col gap-2">
                  {[0, 1, 2].map((line) => (
                    <div key={line} className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#D98A6C]" aria-hidden="true" />
                      <div className="h-2 rounded-sm bg-[#EFECE5]" style={{ width: `${70 - line * 12}%` }} />
                    </div>
                  ))}
                </div>
                <div className="mt-auto flex items-center justify-between border-t border-[#EFECE5] pt-2 text-[9.5px] text-[#8C877E]">
                  <span>Calmon Studio • 2026</span>
                  <span className="tabular-nums">{String(slide.id).padStart(2, '0')}</span>
                </div>
              </div>
            )}
          </article>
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
                    <p className="m-0 text-[10.5px] text-[#8C877E]">Pedir ajuste à IA:</p>
                    <div className="mt-1 flex items-start gap-1.5">
                      <p className="m-0 flex-1 text-[11px] italic text-[#57534E]">
                        “Adicione uma seção sobre conformidade e segurança no slide atual...”
                      </p>
                      <Mic className="h-3 w-3 shrink-0 text-[#8C877E]" aria-hidden="true" />
                      <Send className="h-3 w-3 shrink-0 text-[#8C877E]" aria-hidden="true" />
                    </div>
                  </div>
                </div>

                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[11px]">
                  {OUTLINE.map((item) => (
                    <li key={item.id}>
                      <div className="flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-[#F7F5F0]">
                        {item.expanded ? (
                          <ChevronDown className="h-3 w-3 text-[#8C877E]" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3 w-3 text-[#B8B2A6]" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-[#4A4640]">{item.label}</span>
                        {item.state ? (
                          <span className="shrink-0 text-[9.5px] text-[#8C877E]">{item.state}</span>
                        ) : null}
                        {item.expanded ? (
                          <>
                            <Pencil className="h-3 w-3 shrink-0 text-[#8C877E]" aria-hidden="true" />
                            <Trash2 className="h-3 w-3 shrink-0 text-[#8C877E]" aria-hidden="true" />
                          </>
                        ) : null}
                      </div>
                      {item.expanded ? (
                        <ul className="m-0 ml-6 mt-0.5 flex list-none flex-col gap-0.5 p-0 text-[10.5px] text-[#6E6A63]">
                          <li className="flex items-center gap-1.5">
                            <ChevronRight className="h-2.5 w-2.5" aria-hidden="true" /> Seção:
                            Soberania de Dados
                          </li>
                          <li className="flex items-center gap-1.5">
                            <ChevronRight className="h-2.5 w-2.5" aria-hidden="true" /> Seção:
                            Latência Ultra-Baixa
                          </li>
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : tab === 'layout' ? (
              <div>
                <h2 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                  Layouts Recomendados pela IA
                </h2>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {LAYOUT_CARDS.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => setLayoutChoice(card.id)}
                      className={`flex flex-col gap-1 rounded-xl border p-1.5 text-left ${
                        layoutChoice === card.id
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
                  <h2 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">Estilo &amp; Tipografia</h2>
                  <select
                    aria-label="Tema do slide"
                    value={styleTheme}
                    onChange={(event) => setStyleTheme(event.target.value)}
                    className="mt-2 h-8 w-full rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B]"
                  >
                    <option>Minimalista Claro · Inter / Inter Mono</option>
                    <option>Editorial · Inter / DM Serif</option>
                    <option>Técnico · JetBrains Mono</option>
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
              </>
            )}

            <div className="mt-auto flex items-center gap-1.5 border-t border-[#EFECE5] pt-2 text-[10px] text-[#8C877E]">
              <Sparkles className="h-3 w-3" aria-hidden="true" /> Sugestões da IA se adaptam ao
              slide selecionado.
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
