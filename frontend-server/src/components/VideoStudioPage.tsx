import { useState } from 'react';
import {
  Clapperboard,
  Clock,
  Film,
  Maximize2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Upload,
  Video,
  Volume2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const PROMPT_EXAMPLE =
  'Câmera em movimento suave de traveling lateral revelando um pavilhão contemporâneo em concreto e madeira ao amanhecer, névoa leve subindo pelos campos ao fundo, luz solar dourada suave, atmosfera tranquila, qualidade cinematográfica de alta fidelidade...';

const PROMPT_TAGS = ['Cinematográfico', 'Luz Natural', '4K Local', 'Câmera Lenta', 'Traveling'];

const TIMELINE_CLIPS = [
  { id: 'c1', name: 'cena_01_amanhecer.mp4', range: '0:00 – 0:04' },
  { id: 'c2', name: 'cena_02_pavilhon.mp4', range: '0:04 – 0:08' },
  { id: 'c3', name: 'cena_03_detalhe_luz.mp4', range: '0:08 – 0:12' },
];

const ASPECT_OPTIONS = ['16:9 Cinema', '9:16 Vertical', '1:1 Quadrado'];

const cardClass = 'rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]';
const selectClass =
  'h-8 w-full rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[12px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none';

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  readout,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  readout: string;
}) {
  const [current, setCurrent] = useState(value);
  return (
    <div className="flex items-center gap-2 text-[11.5px]">
      <span className="w-[74px] shrink-0 text-[#6E6A63]">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={current}
        onChange={(event) => setCurrent(Number(event.target.value))}
        className="min-w-0 flex-1 accent-[#B49A86]"
      />
      <span className="w-[86px] shrink-0 text-right font-medium text-[#1E1D1B]">{readout}</span>
    </div>
  );
}

function TrackRow({
  label,
  icon,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-stretch border-b border-[#EFECE5] last:border-b-0">
      <div className="flex w-[92px] shrink-0 items-center gap-1.5 border-r border-[#EFECE5] px-3 py-2 text-[11.5px] text-[#57534E]">
        {icon}
        {label}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-2">{children}</div>
    </div>
  );
}

/** Estúdio de Vídeo: geração, edição e composição local (mockup do novo frontend). */
export function VideoStudioPage() {
  const [prompt, setPrompt] = useState(PROMPT_EXAMPLE);
  const [playing, setPlaying] = useState(false);
  const [aspect, setAspect] = useState(ASPECT_OPTIONS[0]);
  const [model, setModel] = useState('Calmon Video 2.1 (Local · Diffusers)');
  const [fps, setFps] = useState('24 fps');

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Estúdio de Vídeo</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Estúdio de Vídeo
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Geração, edição e composição de vídeo local por inteligência artificial.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Plus className="h-3.5 w-3.5" /> Novo Clipe
            </button>
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Upload className="h-3.5 w-3.5" /> Exportar Vídeo
            </button>
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Settings2 className="h-3.5 w-3.5" /> Configurações de Render
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Coluna esquerda: player + prompt */}
          <div className="flex min-w-0 flex-col gap-4 lg:col-span-8">
            <section className={`${cardClass} overflow-hidden`}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE5] px-4 py-2 text-[11.5px] text-[#6E6A63]">
                <span>
                  Visualização · <strong className="font-medium text-[#1E1D1B]">1080p · 24 fps</strong>
                </span>
                <span className="tabular-nums">00:04:12 / 00:12:00</span>
                <span className="flex items-center gap-1.5">
                  <button type="button" className="rounded-md border border-[#E5E0D6] bg-white px-2 py-0.5 text-[11px]">
                    16:9
                  </button>
                  <Maximize2 className="h-3.5 w-3.5" aria-label="Expandir" />
                  <Maximize2 className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
                </span>
              </div>

              <div className="relative aspect-video w-full bg-gradient-to-br from-[#D9CBB8] via-[#C9BBA8] to-[#8E9A8B]">
                <div className="absolute inset-0 flex items-center justify-center">
                  <Clapperboard className="h-12 w-12 text-white/60" aria-hidden="true" />
                </div>
                <div className="absolute inset-x-0 bottom-0 flex items-center gap-2.5 bg-gradient-to-t from-black/45 to-transparent px-3 py-2 text-white">
                  <button
                    type="button"
                    aria-label={playing ? 'Pausar prévia' : 'Reproduzir prévia'}
                    onClick={() => setPlaying((prev) => !prev)}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-white/20"
                  >
                    {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  </button>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <div className="h-1 min-w-0 flex-1 rounded-full bg-white/30">
                    <div className="h-full w-[35%] rounded-full bg-[#D98A6C]" />
                  </div>
                  <span className="shrink-0 text-[11px] tabular-nums">00:04:12 / 00:12:00</span>
                  <Film className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
              </div>

              <div className="flex flex-col gap-2.5 px-4 py-3">
                <p className="m-0 text-[12px] font-medium text-[#1E1D1B]">
                  Prompt de Vídeo (Geração Local)
                </p>
                <textarea
                  rows={3}
                  aria-label="Prompt de vídeo"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  className="w-full resize-none rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[12px] leading-relaxed text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_TAGS.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-[#EAE6DF] bg-white px-2.5 py-0.5 text-[11px] text-[#57534E]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="flex items-center gap-1 text-[11px] text-[#7A756C]">
                      <Clock className="h-3 w-3" aria-hidden="true" /> Est. 1m 20s
                    </span>
                    <button
                      type="button"
                      className="flex h-8 items-center gap-1.5 rounded-lg bg-[#1E1D1B] px-3.5 text-[12px] font-medium text-white hover:opacity-90"
                    >
                      <Play className="h-3 w-3" /> Gerar Vídeo
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <section className={`${cardClass} overflow-hidden`}>
              <div className="flex flex-wrap items-center gap-2 border-b border-[#EFECE5] px-3 py-2 text-[#6E6A63]">
                <button type="button" aria-label="Reproduzir linha do tempo" className="rounded-md p-1 hover:bg-[#EFECE5]">
                  <Play className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label="Pausar linha do tempo" className="rounded-md p-1 hover:bg-[#EFECE5]">
                  <Pause className="h-3.5 w-3.5" />
                </button>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="ml-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-0.5 text-[11px] tabular-nums">
                  00:04:12
                </span>
                <span className="ml-auto flex items-center gap-1.5">
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <input type="range" aria-label="Zoom da linha do tempo" defaultValue={35} className="w-20 accent-[#B49A86]" />
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span className="flex items-center gap-1.5">
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <input type="range" aria-label="Volume da linha do tempo" defaultValue={60} className="w-16 accent-[#B49A86]" />
                </span>
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1 text-[11px]"
                >
                  <Plus className="h-3 w-3" /> Adicionar Faixa
                </button>
              </div>

              <TrackRow label="Vídeo 1" icon={<Video className="h-3 w-3" aria-hidden="true" />}>
                {TIMELINE_CLIPS.map((clip) => (
                  <div
                    key={clip.id}
                    className="min-w-0 flex-1 rounded-md border border-[#E5C9B8] bg-[#F7E9E1] px-2 py-1.5"
                  >
                    <p className="m-0 truncate text-[11px] font-medium text-[#8C5B3E]">{clip.name}</p>
                    <p className="m-0 text-[10px] text-[#A9846F]">{clip.range}</p>
                  </div>
                ))}
              </TrackRow>

              <TrackRow label="Áudio 1" icon={<Music className="h-3 w-3" aria-hidden="true" />}>
                <div className="min-w-0 flex-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1.5">
                  <p className="m-0 truncate text-[11px] text-[#57534E]">trilha_ambiente_manha.wav · Música de fundo</p>
                  <div className="mt-1 flex h-3 items-end gap-[2px] overflow-hidden" aria-hidden="true">
                    {Array.from({ length: 42 }).map((_, index) => (
                      <span
                        key={index}
                        className="w-[3px] rounded-sm bg-[#C9C2B6]"
                        style={{ height: `${20 + ((index * 37) % 80)}%` }}
                      />
                    ))}
                  </div>
                </div>
              </TrackRow>

              <TrackRow label="Voz 1" icon={<Mic className="h-3 w-3" aria-hidden="true" />}>
                <div className="min-w-0 flex-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1.5">
                  <p className="m-0 truncate text-[11px] text-[#57534E]">locucao_orion_intro.wav · Voz do Agente</p>
                  <div className="mt-1 flex h-3 items-end gap-[2px] overflow-hidden" aria-hidden="true">
                    {Array.from({ length: 26 }).map((_, index) => (
                      <span
                        key={index}
                        className="w-[3px] rounded-sm bg-[#D6C8B8]"
                        style={{ height: `${15 + ((index * 53) % 85)}%` }}
                      />
                    ))}
                  </div>
                </div>
              </TrackRow>
            </section>
          </div>

          {/* Coluna direita: configurações de geração */}
          <aside className={`${cardClass} flex flex-col gap-4 p-4 lg:col-span-4`}>
            <h2 className="m-0 text-[14px] font-semibold text-[#1E1D1B]">Configurações de Geração</h2>

            <div className="flex flex-col gap-1">
              <label htmlFor="video-model" className="text-[12px] font-medium text-[#1E1D1B]">
                Modelo Local
              </label>
              <select
                id="video-model"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                className={selectClass}
              >
                <option>Calmon Video 2.1 (Local · Diffusers)</option>
                <option>Calmon Video 2.0 (Local · Diffusers)</option>
                <option>Wan 2.1 (Local)</option>
              </select>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
                Otimizado para aceleração local na GPU
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Resolução &amp; Proporção</span>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={aspect === option}
                    onClick={() => setAspect(option)}
                    className={`rounded-lg border px-2 py-1 text-[11px] ${
                      aspect === option
                        ? 'border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                        : 'border-[#E5E0D6] bg-white text-[#4A4640] hover:border-[#CFC9BD]'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
              <select aria-label="Resolução de saída" className={selectClass} defaultValue="1080p (1920x1080)">
                <option>1080p (1920x1080)</option>
                <option>720p (1280x720)</option>
                <option>4K (3840x2160)</option>
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Parâmetros de Vídeo</span>
              <SliderRow label="Duração" value={8} min={2} max={30} step={1} readout="8 segundos" />
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="w-[74px] shrink-0 text-[#6E6A63]">Taxa</span>
                <select aria-label="Taxa de quadros" value={fps} onChange={(event) => setFps(event.target.value)} className={selectClass}>
                  <option>24 fps</option>
                  <option>30 fps</option>
                  <option>60 fps</option>
                </select>
              </div>
              <SliderRow label="Movimento" value={4.5} min={0} max={10} step={0.5} readout="Médio (4.5)" />
              <SliderRow label="Qualidade" value={30} min={10} max={50} step={1} readout="Alta (30 passos)" />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Controle de Câmera</span>
              <div className="grid grid-cols-2 gap-2">
                <select aria-label="Movimento de câmera" className={selectClass} defaultValue="Traveling Lateral (Pan Left to Right)">
                  <option>Traveling Lateral (Pan Left to Right)</option>
                  <option>Zoom In</option>
                  <option>Orbita 360°</option>
                  <option>Dolly In</option>
                </select>
                <select aria-label="Enquadramento" className={selectClass} defaultValue="Estático">
                  <option>Estático</option>
                  <option>Handheld sutil</option>
                  <option>Tripé panorâmico</option>
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">
                Referência Visual (Imagen-to-Vídeo)
              </span>
              <div className="flex items-center gap-2 rounded-xl border border-dashed border-[#D6D0C4] bg-white px-3 py-2.5 text-[11.5px] text-[#8C877E]">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Arrastar imagem ou quadro de referência
              </div>
            </div>

            <div className="mt-auto flex items-center gap-1.5 border-t border-[#EFECE5] pt-3 text-[11px] text-[#8C877E]">
              <Wand2 className="h-3 w-3" aria-hidden="true" />
              Tempo de render estimado: <strong className="font-medium text-[#6E6A63]">82s</strong> · VRAM
              necessária: <strong className="font-medium text-[#6E6A63]">7.8 GB</strong>
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
