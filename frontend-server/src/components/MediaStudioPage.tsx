import { useState } from 'react';
import {
  ChevronDown,
  Download,
  ExternalLink,
  History,
  LayoutGrid,
  Maximize2,
  Plus,
  RefreshCw,
  Scan,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface RecentMediaItem {
  id: string;
  title: string;
  url: string;
  gradient: string;
  resolution: string;
  ratio: string;
  seed: string;
}

const RECENT_MEDIA: RecentMediaItem[] = [
  {
    id: 'm1',
    title: 'Pavilhão minimalista concreto & madeira',
    url: 'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #d8d2c7 0%, #9fa89c 55%, #6b736c 100%)',
    resolution: '1920×1080',
    ratio: '16:9',
    seed: '0:30:09 / 6 Seed',
  },
  {
    id: 'm2',
    title: 'Sala minimalista luz natural',
    url: 'https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #ede7de 0%, #cfc6b8 100%)',
    resolution: '1920×1080',
    ratio: '16:9',
    seed: '0:24:12 / 14 Seed',
  },
  {
    id: 'm3',
    title: 'Costa rochosa ao amanhecer',
    url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #b9cad3 0%, #7d96a3 100%)',
    resolution: '1920×1080',
    ratio: '16:9',
    seed: '0:19:45 / 31 Seed',
  },
  {
    id: 'm4',
    title: 'Escultura orgânica em cerâmica',
    url: 'https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #e9e1d5 0%, #cbbca8 100%)',
    resolution: '1080×1080',
    ratio: '1:1',
    seed: '0:15:02 / 8 Seed',
  },
  {
    id: 'm5',
    title: 'Montanhas com neblina matinal',
    url: 'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #c9d2cc 0%, #7a8980 100%)',
    resolution: '1920×1080',
    ratio: '16:9',
    seed: '0:28:19 / 42 Seed',
  },
  {
    id: 'm6',
    title: 'Residência contemporânea em concreto',
    url: 'https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #d5d7d4 0%, #8a948a 100%)',
    resolution: '1920×1080',
    ratio: '16:9',
    seed: '0:33:11 / 19 Seed',
  },
  {
    id: 'm7',
    title: 'Botânica minimalista em sombra',
    url: 'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=1200&q=80',
    gradient: 'linear-gradient(135deg, #eae6df 0%, #c6bfb3 100%)',
    resolution: '1440×1080',
    ratio: '4:3',
    seed: '0:12:40 / 5 Seed',
  },
];

const ASPECT_OPTIONS = [
  { id: '16:9', label: '16:9 (Paisagem / Cinema)' },
  { id: '4:3', label: '4:3 (Clássico)' },
  { id: '1:1', label: '1:1 (Quadrado)' },
  { id: '3:4', label: '3:4 (Retrato)' },
  { id: '9:16', label: '9:16 (Vertical)' },
];

const PROMPT_TAGS = [
  'Fotográfico',
  'Cinematográfico',
  'Luz Natural',
  'Arquitetura',
  'Arte Digital',
];

export function MediaStudioPage() {
  const [selectedMediaId, setSelectedMediaId] = useState('m1');
  const [zoom, setZoom] = useState(100);
  const [aspect, setAspect] = useState('16:9');
  const [stylePreset, setStylePreset] = useState('Fotografia de arquitetura');
  const [prompt, setPrompt] = useState(
    'Uma composição minimalista de arquitetura contemporânea em concreto e madeira, banhada pela luz suave da manhã, integrada à natureza com neblina ao fundo, fotografia cinematográfica de alta fidelidade...'
  );
  const [isGenerating, setIsGenerating] = useState(false);

  const selectedMedia =
    RECENT_MEDIA.find((m) => m.id === selectedMediaId) ?? RECENT_MEDIA[0];

  const handleGenerate = () => {
    setIsGenerating(true);
    setTimeout(() => setIsGenerating(false), 900);
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Header */}
      <header className="px-7 pt-4 pb-3.5 border-b border-[#EAE6DF] flex items-center justify-between gap-4 flex-wrap shrink-0">
        <div>
          <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
            Estúdio de Mídias
          </h1>
          <div className="text-[12px] text-[#7A756C] mt-0.5">
            Ferramentas <span className="mx-1">/</span> Estúdio de Mídias
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleGenerate}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
            <span>Gerar Nova</span>
          </button>
          <button
            type="button"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <History className="w-3.5 h-3.5 text-[#57534E]" />
            <span>Histórico de Mídias</span>
          </button>
          <button
            type="button"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#57534E]" />
            <span>Configurações avançadas</span>
          </button>
        </div>
      </header>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Preview Stage */}
        <section className="flex flex-col items-center gap-3">
          <div
            className="w-full max-w-[520px] aspect-video rounded-2xl overflow-hidden border border-[#E5E0D6] shadow-[0_10px_28px_rgba(30,29,27,0.08)] relative transition-transform"
            style={{
              background: selectedMedia.gradient,
              transform: `scale(${zoom / 100})`,
            }}
          >
            <img
              src={selectedMedia.url}
              alt={selectedMedia.title}
              className="w-full h-full object-cover"
            />

            {/* Top Overlays */}
            <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px] font-medium">
              {selectedMedia.resolution}
            </div>

            <div className="absolute top-3 right-3 flex items-center gap-1.5">
              <button
                type="button"
                title="Baixar mídia"
                className="w-7 h-7 rounded-lg bg-black/45 backdrop-blur-sm text-white flex items-center justify-center hover:bg-black/65 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Tela cheia"
                className="w-7 h-7 rounded-lg bg-black/45 backdrop-blur-sm text-white flex items-center justify-center hover:bg-black/65 transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Bottom Overlays */}
            <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px] flex items-center gap-1.5">
              <Scan className="w-3 h-3" />
              <span>{aspect}</span>
            </div>

            <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px]">
              {selectedMedia.seed}
            </div>
          </div>

          {/* Preview Controls Bar */}
          <div className="w-full flex items-center justify-between gap-3 flex-wrap pt-1">
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(70, z - 10))}
                  className="text-[#6E6A63] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="tabular-nums font-medium">{zoom}%</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(130, z + 10))}
                  className="text-[#6E6A63] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => setZoom(100)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <Scan className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Fit</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleGenerate}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#57534E] ${
                    isGenerating ? 'animate-spin' : ''
                  }`}
                />
                <span>Regenerate</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[#57534E]" />
                <span>Variações</span>
              </button>
            </div>
          </div>
        </section>

        {/* Prompt & Settings Card */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Prompt Column */}
            <div className="lg:col-span-7">
              <label className="block text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
                Prompt de criação
              </label>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                className="w-full rounded-xl bg-white border border-[#E5E0D6] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#2C2A27] resize-none focus:outline-none focus:border-[#C9C2B6]"
              />
              <div className="mt-2.5 flex items-center flex-wrap gap-1.5">
                {PROMPT_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      setPrompt((prev) =>
                        prev.includes(tag) ? prev : `${prev.trim()} ${tag}`
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-[#F3F0EA] hover:bg-[#EAE5DC] border border-[#E8E4DC] text-[11px] text-[#4A4640] transition-colors cursor-pointer"
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            {/* Aspect Ratio Column */}
            <div className="lg:col-span-5">
              <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
                Proporção da imagem
              </div>
              <div className="flex flex-wrap gap-2">
                {ASPECT_OPTIONS.map((opt) => {
                  const active = aspect === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAspect(opt.id)}
                      className={`px-3 py-1.5 rounded-xl border text-[12px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium'
                          : 'bg-white border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Bottom Controls Row */}
          <div className="mt-4 pt-4 border-t border-[#EFECE5] flex items-center justify-between gap-2.5 flex-wrap">
            <div className="flex items-center flex-wrap gap-2">
              <div className="relative">
                <select
                  value={stylePreset}
                  onChange={(e) => setStylePreset(e.target.value)}
                  className="appearance-none h-9 pl-3 pr-8 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6] cursor-pointer"
                >
                  <option>Estilo: Fotografia de arquitetura</option>
                  <option>Estilo: Editorial minimalista</option>
                  <option>Estilo: Ilustração conceitual</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              <div className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] flex items-center text-[12px] text-[#4A4640]">
                Fidelidade do prompt (Guidance):{' '}
                <strong className="ml-1 font-semibold text-[#1E1D1B]">7.5</strong>
              </div>

              <button
                type="button"
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#57534E]" />
                <span>Adicionar imagem de referência (Image-to-Image)</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleGenerate}
              className="h-9 px-4 rounded-xl bg-[#ECE7DD] hover:bg-[#E2DCD0] border border-[#DDD6C8] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isGenerating ? 'animate-spin' : ''}`}
              />
              <span>{isGenerating ? 'Gerando...' : 'Gerar Mídia'}</span>
            </button>
          </div>
        </section>

        {/* Gerações Recentes */}
        <section className="pb-4">
          <div className="text-[12.5px] font-medium text-[#1E1D1B] mb-2.5">
            Gerações Recentes <span className="text-[#8C877E] font-normal">• 12 mídias</span>
          </div>
          <div className="flex items-center gap-3 overflow-x-auto thin-scroll pb-2">
            {RECENT_MEDIA.map((item) => {
              const active = item.id === selectedMediaId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedMediaId(item.id)}
                  className={`relative w-[136px] h-[82px] shrink-0 rounded-xl overflow-hidden border transition-all cursor-pointer group ${
                    active
                      ? 'border-[#8C877E] ring-2 ring-[#8C877E]/30'
                      : 'border-[#E5E0D6] hover:border-[#CFC9BD]'
                  }`}
                  style={{ background: item.gradient }}
                >
                  <img
                    src={item.url}
                    alt={item.title}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-md bg-black/45 text-white flex items-center justify-center opacity-85 group-hover:opacity-100">
                    <ExternalLink className="w-3 h-3" />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
