import { useState } from 'react';
import { Check, ChevronDown, Copy, Filter, Plus, Search, Star } from 'lucide-react';

type PromptSegment =
  | 'Todos'
  | 'Meus Prompts'
  | 'Compartilhados'
  | 'Sistema'
  | 'Comandos /Slash';

interface PromptCardItem {
  id: string;
  command: string;
  category: string;
  title: string;
  description: string;
  uses: number;
  author: string;
  starred: boolean;
  drawerGroup: string;
  segment: PromptSegment;
}

const DRAWER_CATEGORIES = [
  { id: 'all', label: 'Todos os Prompts', count: 42 },
  { id: 'fav', label: 'Favoritos', count: 12 },
  { id: 'write', label: 'Escrita & Conteúdo', count: 8 },
  { id: 'code', label: 'Código & Engenharia', count: 10 },
  { id: 'analysis', label: 'Análise & Pesquisa', count: 7 },
  { id: 'trans', label: 'Tradução & Revisão', count: 5 },
  { id: 'system', label: 'Prompts de Sistema', count: 6 },
];

const INITIAL_PROMPTS: PromptCardItem[] = [
  {
    id: 'pr1',
    command: '/resumir',
    category: 'Análise',
    title: 'Resumo Executivo & Pontos Chave',
    description:
      'Analise o texto fornecido e extraia os principais argumentos, decisões e ações em tópicos concisos, seguido por uma síntese de um parágrafo...',
    uses: 142,
    author: 'Criado por você',
    starred: false,
    drawerGroup: 'analysis',
    segment: 'Meus Prompts',
  },
  {
    id: 'pr2',
    command: '/refatorar',
    category: 'Código',
    title: 'Refatoração de Código com Boas Práticas',
    description:
      'Analise o trecho de código a seguir, identifique gargalos de performance, aplique princípios SOLID e reescreva-o com comentários claros...',
    uses: 89,
    author: 'Criado por Dante',
    starred: false,
    drawerGroup: 'code',
    segment: 'Compartilhados',
  },
  {
    id: 'pr3',
    command: '/explicar',
    category: 'Educação',
    title: 'Explicação Conceitual para Iniciantes',
    description:
      'Explique o seguinte conceito complexo como se eu estivesse iniciando na área, usando analogias do dia a dia e sem jargões técnicos...',
    uses: 64,
    author: 'Sistema',
    starred: false,
    drawerGroup: 'system',
    segment: 'Sistema',
  },
  {
    id: 'pr4',
    command: '/traduzir',
    category: 'Tradução',
    title: 'Tradução Técnica Contextualizada',
    description:
      'Traduza o texto para o idioma selecionado mantendo a terminologia técnica da área e adaptando expressões idiomáticas naturalmente...',
    uses: 53,
    author: 'Criado por Clara',
    starred: true,
    drawerGroup: 'trans',
    segment: 'Compartilhados',
  },
  {
    id: 'pr5',
    command: '/auditar',
    category: 'Segurança',
    title: 'Auditoria de Segurança & Vulnerabilidades',
    description:
      'Examine o trecho de código ou arquitetura em busca de falhas conhecidas, OWASP Top 10 e vulnerabilidades de injeção, sugerindo correções...',
    uses: 41,
    author: 'Criado por Sentinela',
    starred: true,
    drawerGroup: 'code',
    segment: 'Comandos /Slash',
  },
  {
    id: 'pr6',
    command: '/briefing',
    category: 'Conteúdo',
    title: 'Estruturação de Briefing Criativo',
    description:
      'Gere um briefing de projeto detalhado com base no tema fornecido, incluindo objetivos, público-alvo, tom de voz, entregas e cronograma sugerido...',
    uses: 38,
    author: 'Criado por Maya',
    starred: false,
    drawerGroup: 'write',
    segment: 'Compartilhados',
  },
];

export function PromptsLibraryPage() {
  const [prompts, setPrompts] = useState<PromptCardItem[]>(INITIAL_PROMPTS);
  const [drawerCat, setDrawerCat] = useState('all');
  const [segment, setSegment] = useState<PromptSegment>('Todos');
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const toggleStar = (id: string) => {
    setPrompts((prev) =>
      prev.map((p) => (p.id === id ? { ...p, starred: !p.starred } : p))
    );
  };

  const handleCopyCommand = (id: string, cmd: string) => {
    navigator.clipboard?.writeText(cmd).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1400);
  };

  const filtered = prompts.filter((p) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      p.command.toLowerCase().includes(q) ||
      p.title.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q);
    const matchesDrawer =
      drawerCat === 'all'
        ? true
        : drawerCat === 'fav'
          ? p.starred
          : p.drawerGroup === drawerCat;
    const matchesSegment = segment === 'Todos' ? true : p.segment === segment;
    return matchesSearch && matchesDrawer && matchesSegment;
  });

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
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar prompts..."
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo prompt"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[1.75]" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll px-2.5 py-3 flex flex-col gap-0.5">
          {DRAWER_CATEGORIES.map((cat) => {
            const active = drawerCat === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setDrawerCat(cat.id)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#EFECE5] text-[#1E1D1B] font-medium'
                    : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                }`}
              >
                <span>{cat.label}</span>
                <span className="text-[11.5px] text-[#8C877E] tabular-nums">
                  {cat.count}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            className="mt-3 px-3 py-2 rounded-xl text-[12.5px] font-medium text-[#4A4640] hover:text-[#1E1D1B] hover:bg-[#EFECE5]/60 flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Criar Categoria</span>
          </button>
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
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar"
                  className="w-full h-9 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
                />
              </div>

              <button
                type="button"
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Filter</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
              </button>

              <button
                type="button"
                className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
                <span>Novo Prompt</span>
              </button>
            </div>
          </div>

          {/* Segmented Pills */}
          <div className="inline-flex items-center bg-[#F1EEE8] border border-[#E5E0D6] rounded-xl p-0.5 self-start flex-wrap">
            {(
              [
                'Todos',
                'Meus Prompts',
                'Compartilhados',
                'Sistema',
                'Comandos /Slash',
              ] as PromptSegment[]
            ).map((tab) => {
              const active = segment === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSegment(tab)}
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
            {filtered.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg bg-[#EFECE5] text-[12px] font-medium text-[#1E1D1B] font-mono">
                      {item.command}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-full bg-[#F3F0EA] border border-[#E8E4DC] text-[10.5px] text-[#57534E]">
                        {item.category}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleStar(item.id)}
                        className="text-[#7A756C] hover:text-[#D98A6C] cursor-pointer"
                      >
                        <Star
                          className={`w-4 h-4 ${
                            item.starred ? 'fill-[#D98A6C] text-[#D98A6C]' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  <h2 className="mt-3.5 text-[14.5px] font-semibold text-[#1E1D1B] leading-snug">
                    {item.title}
                  </h2>

                  <p className="mt-2 text-[12px] leading-[1.48] text-[#4A4640]">
                    {item.description}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-[#EFECE5] text-[11px] text-[#7A756C] flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    Usado {item.uses} vezes • {item.author}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand(item.id, item.command)}
                    className="flex items-center gap-1 text-[#4A4640] hover:text-[#1E1D1B] font-medium cursor-pointer"
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="w-3 h-3 text-[#3A7D52]" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copiar comando</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
