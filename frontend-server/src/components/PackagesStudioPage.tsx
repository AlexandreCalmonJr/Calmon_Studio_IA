import { useState } from 'react';
import {
  Bell,
  Camera,
  Check,
  Clock,
  Copy,
  Download,
  Layers,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Phone,
  Plus,
  Scan,
  Search,
  Type,
} from 'lucide-react';
import { OrbAvatar } from './OrbAvatar';

type PackageFilterTab = 'Todos' | 'Ativos' | 'Modelos' | 'Arquivados';

interface BrandPackage {
  id: string;
  name: string;
  meta: string;
  status: 'Ativo' | 'Rascunho' | 'Arquivado';
  version: string;
  description: string;
}

const PACKAGES_LIST: BrandPackage[] = [
  {
    id: 'pk1',
    name: 'Minimalismo Claro',
    meta: 'Ativo • Marca Principal',
    status: 'Ativo',
    version: 'Marca Ativa • v1.4',
    description:
      'Estilo institucional focado em simplicidade, espaços amplos e tons naturais.',
  },
  {
    id: 'pk2',
    name: 'Identidade Corporativa v2',
    meta: 'Ativo',
    status: 'Ativo',
    version: 'Ativo • v2.0',
    description:
      'Diretrizes visuais para apresentações executivas, relatórios e portais corporativos.',
  },
  {
    id: 'pk3',
    name: 'Design System - Mobile',
    meta: 'Rascunho',
    status: 'Rascunho',
    version: 'Rascunho • v0.8',
    description:
      'Tokens de interface responsiva e componentes otimizados para iOS e Android.',
  },
  {
    id: 'pk4',
    name: 'Kit Campanha Q1',
    meta: 'Ativo',
    status: 'Ativo',
    version: 'Ativo • v1.1',
    description:
      'Assets de campanha, variações tipográficas e peças de lançamento Q1.',
  },
  {
    id: 'pk5',
    name: 'Estilo Editorial',
    meta: 'Arquivado',
    status: 'Arquivado',
    version: 'Arquivado • v1.0',
    description:
      'Paleta clássica com serifa editorial utilizada nas publicações anteriores.',
  },
];

const COLOR_SWATCHES = [
  { name: 'Fundo Alabastro', role: 'Primary BG', hex: '#F4F1EA' },
  { name: 'Superfície Suave', role: 'Card Surface', hex: '#FDFBF7' },
  { name: 'Carvão Tipográfico', role: 'Text Primary', hex: '#1E1D1B' },
  { name: 'Cinza Secundário', role: 'Text Secondary', hex: '#9C9488' },
  { name: 'Destaque Quente', role: 'Accent', hex: '#E8CCBA' },
  { name: 'Contornos & Linhas', role: 'Dividers', hex: '#E5E1D8' },
];

const TYPOGRAPHY_SCALE = [
  {
    label: 'Título Principal',
    spec: 'Inter 600 • 24px',
    sample: 'Como posso ajudar hoje?',
    sampleClass: 'text-[17px] font-semibold text-[#1E1D1B]',
  },
  {
    label: 'Subtítulo / Seção',
    spec: 'Inter 500 • 16px',
    sample: 'Converse naturalmente, digite @',
    sampleClass: 'text-[14px] font-medium text-[#1E1D1B]',
  },
  {
    label: 'Corpo de Texto',
    spec: 'Inter 400 • 14px',
    sample: 'Pergunte ao Calmon IA, digite @ para chamar um especialista...',
    sampleClass: 'text-[12.5px] font-normal text-[#4A4640]',
  },
  {
    label: 'Legenda / Micro',
    spec: 'Inter 400 • 12px',
    sample: 'Última edição: Há 1 hora por Maya',
    sampleClass: 'text-[11.5px] font-normal text-[#7A756C]',
  },
];

export function PackagesStudioPage() {
  const [activeTab, setActiveTab] = useState<PackageFilterTab>('Todos');
  const [search, setSearch] = useState('');
  const [selectedPkgId, setSelectedPkgId] = useState('pk1');
  const [copiedPalette, setCopiedPalette] = useState(false);

  const selectedPkg =
    PACKAGES_LIST.find((p) => p.id === selectedPkgId) ?? PACKAGES_LIST[0];

  const filteredPackages = PACKAGES_LIST.filter((pkg) => {
    const q = search.trim().toLowerCase();
    const matchesSearch = !q || pkg.name.toLowerCase().includes(q);
    const matchesTab =
      activeTab === 'Todos'
        ? true
        : activeTab === 'Ativos'
          ? pkg.status === 'Ativo'
          : activeTab === 'Arquivados'
            ? pkg.status === 'Arquivado'
            : pkg.status === 'Rascunho';
    return matchesSearch && matchesTab;
  });

  const handleCopyPalette = () => {
    const css = COLOR_SWATCHES.map(
      (c) => `--${c.name.toLowerCase().replace(/\s+/g, '-')}: ${c.hex};`
    ).join('\n');
    navigator.clipboard?.writeText(css).catch(() => {});
    setCopiedPalette(true);
    setTimeout(() => setCopiedPalette(false), 1500);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Packages Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
        <div className="px-3.5 pt-4 pb-2.5 text-[14px] font-semibold text-[#1E1D1B]">
          Pacotes &amp; Kits
        </div>

        {/* Search + Plus */}
        <div className="px-3 pb-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar pacotes..."
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo pacote"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[1.75]" />
          </button>
        </div>

        {/* Underline Filter Tabs */}
        <div className="px-3 border-b border-[#EAE6DF] flex items-center justify-between gap-1">
          {(['Todos', 'Ativos', 'Modelos', 'Arquivados'] as PackageFilterTab[]).map(
            (tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`pb-2 text-[11.5px] border-b-2 transition-colors cursor-pointer ${
                    active
                      ? 'border-[#1E1D1B] text-[#1E1D1B] font-medium'
                      : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            }
          )}
        </div>

        {/* Packages List */}
        <div className="flex-1 overflow-y-auto thin-scroll px-2.5 py-2.5 flex flex-col gap-1">
          {filteredPackages.map((pkg) => {
            const active = pkg.id === selectedPkgId;
            return (
              <button
                key={pkg.id}
                type="button"
                onClick={() => setSelectedPkgId(pkg.id)}
                className={`w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer ${
                  active ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                }`}
              >
                <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug">
                  {pkg.name}
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">{pkg.meta}</div>
              </button>
            );
          })}

          <button
            type="button"
            className="mt-2 px-2.5 py-2 rounded-xl text-[12.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#EFECE5]/60 flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Novo Pacote</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
        {/* Breadcrumb */}
        <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
          <span className="text-[#7A756C]">Estúdio de Pacotes</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">{selectedPkg.name}</span>
        </div>

        <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
          {/* Header Row */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
                Estúdio de Pacotes
              </h1>
              <p className="text-[12.5px] text-[#7A756C] mt-1">
                Gerencie kits de marca, paletas de cores, tipografia e diretrizes de design.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Download className="w-3.5 h-3.5 stroke-[1.75]" />
                <span>Exportar Kit</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
                <span>Adicionar Item</span>
              </button>
            </div>
          </div>

          {/* Package Summary Banner */}
          <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-[15px] font-semibold text-[#1E1D1B]">
                Pacote: {selectedPkg.name}
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-[#EFECE5] text-[11px] font-medium text-[#4A4640]">
                {selectedPkg.version}
              </span>
            </div>
            <p className="text-[12.5px] text-[#6E6A63] mt-1">
              {selectedPkg.description}
            </p>
            <div className="mt-3 flex items-center flex-wrap gap-5 text-[11.5px] text-[#6E6A63]">
              <span className="flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-[#7A756C]" />
                Cores: 6
              </span>
              <span className="flex items-center gap-1.5">
                <Type className="w-3.5 h-3.5 text-[#7A756C]" />
                Tipografia: Inter
              </span>
              <span className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#7A756C]" />
                Componentes: 24
              </span>
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#7A756C]" />
                Atualizado: Hoje
              </span>
            </div>
          </section>

          {/* Middle 2-Column Row: Paleta de Cores + Tipografia & Escala */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Paleta de Cores */}
            <section className="lg:col-span-5 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col justify-between shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
                  Paleta de Cores
                </h2>
                <p className="text-[11.5px] text-[#8C877E] mt-0.5">
                  Cores institucionais e neutros
                </p>

                <div className="mt-4 grid grid-cols-3 gap-3">
                  {COLOR_SWATCHES.map((swatch) => (
                    <div key={swatch.name}>
                      <div
                        className="h-12 rounded-xl border border-[#E5E0D6]"
                        style={{ backgroundColor: swatch.hex }}
                        title={swatch.hex}
                      />
                      <div className="mt-1.5 text-[11.5px] font-medium text-[#1E1D1B] leading-tight">
                        {swatch.name}
                      </div>
                      <div className="text-[10.5px] text-[#8C877E] mt-0.5">
                        {swatch.role}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleCopyPalette}
                className="mt-5 flex items-center gap-1.5 text-[11.5px] text-[#57534E] hover:text-[#1E1D1B] transition-colors cursor-pointer self-start"
              >
                {copiedPalette ? (
                  <Check className="w-3.5 h-3.5 text-[#3A7D52]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>
                  {copiedPalette
                    ? 'Paleta copiada para a área de transferência!'
                    : 'Copiar paleta completa • CSS / Figma'}
                </span>
              </button>
            </section>

            {/* Tipografia & Escala */}
            <section className="lg:col-span-7 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
              <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
                Tipografia &amp; Escala
              </h2>
              <p className="text-[11.5px] text-[#8C877E] mt-0.5">
                Família tipográfica principal: Inter
              </p>

              <div className="mt-3 divide-y divide-[#EFECE5]">
                {TYPOGRAPHY_SCALE.map((row) => (
                  <div
                    key={row.label}
                    className="py-3.5 grid grid-cols-12 items-center gap-3"
                  >
                    <div className="col-span-5 flex items-center gap-3 min-w-0">
                      <span className="text-[19px] font-medium text-[#2C2A27] w-7 shrink-0">
                        Aa
                      </span>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#1E1D1B] truncate">
                          {row.label}
                        </div>
                        <div className="text-[11px] text-[#8C877E] mt-0.5">
                          {row.spec}
                        </div>
                      </div>
                    </div>
                    <div className={`col-span-7 truncate ${row.sampleClass}`}>
                      {row.sample}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Bottom Card: Componentes & Elementos do Kit */}
          <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)] mb-4">
            <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
              Componentes &amp; Elementos do Kit
            </h2>
            <p className="text-[11.5px] text-[#8C877E] mt-0.5">
              Asset Packages &amp; Assets Preview
            </p>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
              {/* 1. Ícones Customizados */}
              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE6DF] p-3.5">
                <div className="h-20 rounded-lg bg-white border border-[#EAE6DF] p-2.5 grid grid-cols-5 gap-2 place-items-center text-[#4A4640]">
                  <Search className="w-3.5 h-3.5" />
                  <Phone className="w-3.5 h-3.5" />
                  <Scan className="w-3.5 h-3.5" />
                  <Camera className="w-3.5 h-3.5" />
                  <Bell className="w-3.5 h-3.5" />
                  <Clock className="w-3.5 h-3.5" />
                  <MessageCircle className="w-3.5 h-3.5" />
                  <MessageSquare className="w-3.5 h-3.5" />
                  <Copy className="w-3.5 h-3.5" />
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </div>
                <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Ícones Customizados
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">
                  Minimal outline icons, 32 itens
                </div>
              </div>

              {/* 2. Botões & Controles */}
              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE6DF] p-3.5">
                <div className="h-20 rounded-lg bg-white border border-[#EAE6DF] px-2.5 flex items-center justify-center gap-1.5">
                  <span className="px-2.5 py-1 rounded-lg bg-[#1E1D1B] text-white text-[10.5px] font-medium">
                    Standard
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-white border border-[#D4CEC3] text-[#1E1D1B] text-[10.5px]">
                    Outline
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-[#EFECE5] text-[#4A4640] text-[10.5px]">
                    Pill
                  </span>
                </div>
                <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Botões &amp; Controles
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">
                  Standard, Outline, Pill states
                </div>
              </div>

              {/* 3. Cards & Contêineres */}
              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE6DF] p-3.5">
                <div className="h-20 rounded-lg bg-[#FAF8F4] border border-[#EAE6DF] p-2.5 flex items-center justify-center gap-2">
                  <div className="w-12 h-12 rounded-lg bg-white border border-[#E5E0D6] shadow-xs" />
                  <div className="w-12 h-12 rounded-lg bg-white border border-[#E5E0D6] shadow-xs" />
                  <div className="w-12 h-12 rounded-lg bg-white border border-[#E5E0D6] shadow-xs" />
                </div>
                <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Cards &amp; Contêineres
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">
                  Superfícies e elevações suaves
                </div>
              </div>

              {/* 4. Logos & Marcas d'Água */}
              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE6DF] p-3.5">
                <div className="h-20 rounded-lg bg-white border border-[#EAE6DF] flex items-center justify-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#FAF8F4] border border-[#EAE6DF] flex items-center justify-center">
                    <OrbAvatar size="sm" />
                  </div>
                  <div className="w-10 h-10 rounded-xl bg-[#1E1D1B] flex items-center justify-center">
                    <OrbAvatar size="sm" />
                  </div>
                </div>
                <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Logos &amp; Marcas d&apos;Água
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">
                  Variações claro/escuro
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
