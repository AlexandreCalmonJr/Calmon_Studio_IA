import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Clapperboard,
  Clock,
  Download,
  Film,
  Maximize2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Video,
  Volume2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Alert, Badge, EmptyState, Modal, Spinner } from './ui';
import { fetchHardwareAdvisor, fetchModelsInventory, type HardwareAdvisor } from '../lib/models';
import {
  deleteMediaAsset,
  fetchMediaGallery,
  fetchVideoFile,
  formatMediaDate,
  pollStudioVideo,
  shortModelName,
  startStudioVideo,
  VIDEO_STATUS_LABEL,
  videoFilePath,
  type StudioVideoJob,
} from '../lib/media';
import { usePageVisibility } from '../hooks/usePageVisibility';

const PROMPT_EXAMPLE =
  'Câmera em movimento suave de traveling lateral revelando um pavilhão contemporâneo em concreto e madeira ao amanhecer, névoa leve subindo pelos campos ao fundo, luz solar dourada suave, atmosfera tranquila, qualidade cinematográfica de alta fidelidade...';

const PROMPT_TAGS = ['Cinematográfico', 'Luz Natural', '4K Local', 'Câmera Lenta', 'Traveling'];

const ASPECT_OPTIONS: Array<{ id: '16:9' | '9:16'; label: string }> = [
  { id: '16:9', label: '16:9 Cinema' },
  { id: '9:16', label: '9:16 Vertical' },
];

const DURATIONS: Array<'5s' | '8s' | '10s'> = ['5s', '8s', '10s'];

const DEFAULT_VIDEO_MODELS = [
  { value: 'gemini-omni-1.2-flash', label: 'Gemini Omni 1.2 Flash' },
];

const CAMERA_MOVES = [
  'Traveling Lateral (Pan Left to Right)',
  'Zoom In',
  'Orbita 360°',
  'Dolly In',
];

const FRAMINGS = ['Estático', 'Handheld sutil', 'Tripé panorâmico'];

const cardClass = 'rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]';
const selectClass =
  'h-8 w-full rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[12px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60';

interface ReferenceImage {
  name: string;
  base64: string;
  mimeType: string;
  dataUrl: string;
}

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function formatClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function readFileAsReference(file: File): Promise<ReferenceImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!match) {
        reject(new Error('Não foi possível ler a imagem selecionada.'));
        return;
      }
      resolve({ name: file.name, mimeType: match[1], base64: match[2], dataUrl });
    };
    reader.onerror = () => reject(new Error('Erro ao ler a imagem local.'));
    reader.readAsDataURL(file);
  });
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

/** Estúdio de Vídeo ligado aos jobs de vídeo do domínio `/media`. */
export function VideoStudioPage() {
  const [videos, setVideos] = useState<StudioVideoJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [duration, setDuration] = useState<'5s' | '8s' | '10s'>('8s');
  const [resolution, setResolution] = useState<'720p' | '1080p'>('720p');
  const [model, setModel] = useState(DEFAULT_VIDEO_MODELS[0].value);
  const [videoModels, setVideoModels] = useState<Array<{ name: string; provider: string }>>([]);
  const [reference, setReference] = useState<ReferenceImage | null>(null);
  const [starting, setStarting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [cameraMove, setCameraMove] = useState(CAMERA_MOVES[0]);
  const [framing, setFraming] = useState(FRAMINGS[0]);
  const [fps, setFps] = useState('24 fps');
  const [hardware, setHardware] = useState<HardwareAdvisor | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [volume, setVolume] = useState(60);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelSelectRef = useRef<HTMLSelectElement>(null);
  const visible = usePageVisibility();

  const load = useCallback(async () => {
    const [galleryRes, hardwareRes] = await Promise.allSettled([
      fetchMediaGallery(),
      fetchHardwareAdvisor(),
    ]);
    if (galleryRes.status === 'fulfilled') {
      setVideos(Array.isArray(galleryRes.value.videos) ? galleryRes.value.videos : []);
      setLoadError(null);
    } else {
      setLoadError(
        errorMessage(galleryRes.reason, 'Falha ao carregar os vídeos do servidor.')
      );
    }
    if (hardwareRes.status === 'fulfilled') setHardware(hardwareRes.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    fetchModelsInventory()
      .then((inventory) => {
        if (!active) return;
        setVideoModels(
          (inventory.online_models ?? [])
            .filter((item) => item.name && item.capabilities?.includes('video'))
            .map((item) => ({ name: item.name, provider: item.provider }))
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const modelOptions = useMemo(() => {
    const options = [...DEFAULT_VIDEO_MODELS];
    const seen = new Set(options.map((option) => option.value));
    for (const item of videoModels) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      options.push({ value: item.name, label: `${item.name} (${item.provider})` });
    }
    return options;
  }, [videoModels]);

  const selected = videos.find((job) => job.id === selectedId) ?? videos[0] ?? null;
  const selectedReady = Boolean(selected && (selected.status === 'completed' || selected.videoUrl));
  const activeProfile =
    hardware?.profiles?.find((profile) => profile.id === hardware.active_profile_id) ??
    hardware?.profiles?.[0] ??
    null;

  const runningKey = useMemo(
    () =>
      videos
        .filter((job) => job.status === 'running')
        .map((job) => job.id)
        .join(','),
    [videos]
  );

  useEffect(() => {
    if (!visible || !runningKey) return;
    const ids = runningKey.split(',');
    let cancelled = false;
    const tick = async () => {
      for (const id of ids) {
        try {
          const job = await pollStudioVideo(id);
          if (cancelled) return;
          setVideos((prev) => prev.map((item) => (item.id === job.id ? job : item)));
        } catch {
          // Job pode ter saído da memória do servidor.
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [runningKey, visible]);

  // Reinicia os controles de reprodução ao trocar de vídeo.
  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setMediaDuration(0);
  }, [selected?.id]);

  const handleGenerate = async () => {
    const clean = prompt.trim();
    if (!clean) {
      setActionError('Descreva a cena do vídeo antes de iniciar a geração.');
      return;
    }
    const cameraSuffix = [
      cameraMove ? `Câmera: ${cameraMove}` : '',
      framing && framing !== FRAMINGS[0] ? `Enquadramento: ${framing}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    setStarting(true);
    setActionError(null);
    setNotice(null);
    try {
      const job = await startStudioVideo({
        prompt: cameraSuffix ? `${clean} · ${cameraSuffix}` : clean,
        model,
        aspectRatio: aspect,
        duration,
        resolution,
        referenceImageBase64: reference?.base64,
        referenceMimeType: reference?.mimeType,
      });
      setVideos((prev) => [job, ...prev.filter((item) => item.id !== job.id)].slice(0, 12));
      setSelectedId(job.id);
      setNotice('Geração de vídeo iniciada. O progresso é atualizado automaticamente.');
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível iniciar a geração do vídeo.'));
    } finally {
      setStarting(false);
    }
  };

  const handleDownload = async (job: StudioVideoJob) => {
    setActionError(null);
    if (job.status !== 'completed' && !job.videoUrl) {
      setNotice('O vídeo ainda está sendo gerado; o download libera quando ficar pronto.');
      return;
    }
    try {
      const blob = await fetchVideoFile(job.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `calmon-${job.id}.mp4`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setNotice('Download do vídeo iniciado.');
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível baixar o vídeo.'));
    }
  };

  const handleDelete = async (job: StudioVideoJob) => {
    setDeletingId(job.id);
    setActionError(null);
    try {
      await deleteMediaAsset(job.id);
      setVideos((prev) => prev.filter((item) => item.id !== job.id));
      if (selectedId === job.id) setSelectedId(null);
      setNotice('Vídeo removido da galeria.');
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível remover o vídeo.'));
    } finally {
      setDeletingId(null);
    }
  };

  const handleReferenceFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setActionError('Imagem de referência muito grande (máx. 5 MB).');
      return;
    }
    try {
      setReference(await readFileAsReference(file));
      setActionError(null);
    } catch (reason) {
      setActionError(errorMessage(reason, 'Falha ao carregar a imagem inicial.'));
    }
  };

  const togglePlay = () => {
    const element = videoRef.current;
    if (!element) return;
    if (element.paused) {
      void element.play();
    } else {
      element.pause();
    }
  };

  const restart = () => {
    const element = videoRef.current;
    if (!element) return;
    element.currentTime = 0;
    setCurrentTime(0);
  };

  const changeVolume = (value: number) => {
    setVolume(value);
    if (videoRef.current) videoRef.current.volume = value / 100;
  };

  const newClip = () => {
    setPrompt('');
    setReference(null);
    setActionError(null);
    setNotice(null);
  };

  const openRenderSettings = () => {
    document
      .getElementById('video-generation-settings')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    modelSelectRef.current?.focus();
  };

  const applyTag = (tag: string) => {
    setPrompt((prev) => (prev.includes(tag) ? prev : `${prev.trim()} ${tag}`.trim()));
  };

  const durationIndex = DURATIONS.indexOf(duration);
  const clipWidth = Math.round(120 * timelineZoom);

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
              onClick={newClip}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Plus className="h-3.5 w-3.5" /> Novo Clipe
            </button>
            <button
              type="button"
              onClick={() => (selected ? void handleDownload(selected) : undefined)}
              disabled={!selectedReady}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Exportar Vídeo
            </button>
            <button
              type="button"
              onClick={openRenderSettings}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Settings2 className="h-3.5 w-3.5" /> Configurações de Render
            </button>
          </div>
        </div>

        {loadError ? (
          <Alert tone="danger" title="Vídeos indisponíveis">
            <div className="flex flex-wrap items-center gap-2">
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void load();
                }}
                className="underline underline-offset-2"
              >
                Tentar novamente
              </button>
            </div>
          </Alert>
        ) : null}
        {actionError ? <Alert tone="danger">{actionError}</Alert> : null}
        {notice ? <Alert tone="info">{notice}</Alert> : null}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Coluna esquerda: player + timeline */}
          <div className="flex min-w-0 flex-col gap-4 lg:col-span-8">
            <section className={`${cardClass} overflow-hidden`}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE5] px-4 py-2 text-[11.5px] text-[#6E6A63]">
                <span>
                  Visualização ·{' '}
                  <strong className="font-medium text-[#1E1D1B]">
                    {selected
                      ? `${selected.resolution} · ${selected.duration}`
                      : 'nenhum vídeo selecionado'}
                  </strong>
                </span>
                <span className="tabular-nums">
                  {formatClock(currentTime)} / {formatClock(mediaDuration)}
                </span>
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAspect((prev) => (prev === '16:9' ? '9:16' : '16:9'))}
                    className="rounded-md border border-[#E5E0D6] bg-white px-2 py-0.5 text-[11px]"
                  >
                    {aspect}
                  </button>
                  <button
                    type="button"
                    aria-label="Expandir vídeo"
                    onClick={() => setFullscreenOpen(true)}
                    disabled={!selectedReady}
                    className="rounded-md p-0.5 disabled:opacity-40"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>

              <div className="relative aspect-video w-full bg-gradient-to-br from-[#D9CBB8] via-[#C9BBA8] to-[#8E9A8B]">
                {loading ? (
                  <div className="absolute inset-0 flex items-center justify-center gap-2 text-[12px] text-white">
                    <Spinner label="Carregando vídeos" className="text-white" /> Carregando vídeos…
                  </div>
                ) : selectedReady && selected ? (
                  <video
                    ref={videoRef}
                    key={selected.id}
                    src={selected.videoUrl || `/api/v1${videoFilePath(selected.id)}`}
                    onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                    onLoadedMetadata={(event) => {
                      setMediaDuration(event.currentTarget.duration || 0);
                      event.currentTarget.volume = volume / 100;
                    }}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                    playsInline
                    className="h-full w-full bg-black object-contain"
                  />
                ) : selected ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 text-center text-white">
                    <Clapperboard className="h-10 w-10 opacity-70" aria-hidden="true" />
                    <p className="m-0 text-[13px] font-medium">
                      {VIDEO_STATUS_LABEL[selected.status]}
                    </p>
                    <p className="m-0 max-w-[80%] text-[11px] opacity-85">
                      {selected.progressMessage || selected.error || 'Processando no servidor…'}
                    </p>
                    {selected.status === 'running' ? (
                      <Spinner label="Gerando vídeo" className="text-white" />
                    ) : null}
                  </div>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-white">
                    <Clapperboard className="h-10 w-10 opacity-70" aria-hidden="true" />
                    <p className="m-0 text-[12.5px]">
                      Nenhum vídeo gerado ainda. Descreva a cena e clique em Gerar Vídeo.
                    </p>
                  </div>
                )}

                {selectedReady ? (
                  <div className="absolute inset-x-0 bottom-0 flex items-center gap-2.5 bg-gradient-to-t from-black/45 to-transparent px-3 py-2 text-white">
                    <button
                      type="button"
                      aria-label={playing ? 'Pausar prévia' : 'Reproduzir prévia'}
                      onClick={togglePlay}
                      className="flex h-6 w-6 items-center justify-center rounded-full bg-white/20"
                    >
                      {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    </button>
                    <button type="button" aria-label="Reiniciar prévia" onClick={restart}>
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <input
                        type="range"
                        aria-label="Volume da prévia"
                        min={0}
                        max={100}
                        value={volume}
                        onChange={(event) => changeVolume(Number(event.target.value))}
                        className="w-full accent-[#D98A6C]"
                      />
                    </div>
                    <span className="shrink-0 text-[11px] tabular-nums">
                      {formatClock(currentTime)} / {formatClock(mediaDuration)}
                    </span>
                    <Film className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                ) : null}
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
                  placeholder={PROMPT_EXAMPLE}
                  className="w-full resize-none rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[12px] leading-relaxed text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => applyTag(tag)}
                        className="rounded-full border border-[#EAE6DF] bg-white px-2.5 py-0.5 text-[11px] text-[#57534E] hover:border-[#CFC9BD]"
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="flex items-center gap-1 text-[11px] text-[#7A756C]">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {selected?.status === 'running'
                        ? selected.progressMessage || 'Gerando…'
                        : `${duration} · ${resolution}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleGenerate()}
                      disabled={starting || !prompt.trim()}
                      className="flex h-8 items-center gap-1.5 rounded-lg bg-[#1E1D1B] px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {starting ? (
                        <Spinner label="Iniciando vídeo" className="h-3 w-3 text-white" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      {starting ? 'Iniciando…' : 'Gerar Vídeo'}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <section className={`${cardClass} overflow-hidden`}>
              <div className="flex flex-wrap items-center gap-2 border-b border-[#EFECE5] px-3 py-2 text-[#6E6A63]">
                <button
                  type="button"
                  aria-label="Reproduzir linha do tempo"
                  onClick={togglePlay}
                  disabled={!selectedReady}
                  className="rounded-md p-1 hover:bg-[#EFECE5] disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Pausar linha do tempo"
                  onClick={() => videoRef.current?.pause()}
                  disabled={!selectedReady}
                  className="rounded-md p-1 hover:bg-[#EFECE5] disabled:opacity-40"
                >
                  <Pause className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Reiniciar linha do tempo"
                  onClick={restart}
                  disabled={!selectedReady}
                  className="rounded-md p-1 hover:bg-[#EFECE5] disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <span className="ml-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-0.5 text-[11px] tabular-nums">
                  {formatClock(currentTime)}
                </span>
                <span className="ml-auto flex items-center gap-1.5">
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <input
                    type="range"
                    aria-label="Zoom da linha do tempo"
                    min={0.8}
                    max={1.6}
                    step={0.2}
                    value={timelineZoom}
                    onChange={(event) => setTimelineZoom(Number(event.target.value))}
                    className="w-20 accent-[#B49A86]"
                  />
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </div>

              <TrackRow label="Vídeo 1" icon={<Video className="h-3 w-3" aria-hidden="true" />}>
                {videos.length === 0 ? (
                  <span className="text-[10.5px] text-[#8C877E]">
                    Nenhum clipe gerado ainda.
                  </span>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto thin-scroll">
                    {videos.map((job) => {
                      const active = job.id === selected?.id;
                      return (
                        <button
                          key={job.id}
                          type="button"
                          onClick={() => setSelectedId(job.id)}
                          style={{ width: clipWidth }}
                          className={`min-w-[96px] shrink-0 rounded-md border px-2 py-1.5 text-left ${
                            active
                              ? 'border-[#D98A6C] bg-[#F7E9E1]'
                              : 'border-[#E5E0D6] bg-white hover:border-[#CFC9BD]'
                          }`}
                        >
                          <p className="m-0 truncate text-[10.5px] font-medium text-[#8C5B3E]">
                            {job.prompt || 'Clipe gerado'}
                          </p>
                          <p className="m-0 text-[9.5px] text-[#A9846F]">
                            {job.duration} · {VIDEO_STATUS_LABEL[job.status]}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </TrackRow>

              <TrackRow label="Áudio 1" icon={<Music className="h-3 w-3" aria-hidden="true" />}>
                <span className="text-[10.5px] text-[#8C877E]">
                  Sem trilha de áudio no backend de vídeo.
                </span>
              </TrackRow>

              <TrackRow label="Voz 1" icon={<Mic className="h-3 w-3" aria-hidden="true" />}>
                <span className="text-[10.5px] text-[#8C877E]">
                  Sem faixa de voz no backend de vídeo.
                </span>
              </TrackRow>
            </section>
          </div>

          {/* Coluna direita: configurações de geração */}
          <aside
            id="video-generation-settings"
            className={`${cardClass} flex flex-col gap-4 p-4 lg:col-span-4`}
          >
            <h2 className="m-0 text-[14px] font-semibold text-[#1E1D1B]">
              Configurações de Geração
            </h2>

            <div className="flex flex-col gap-1">
              <label htmlFor="video-model" className="text-[12px] font-medium text-[#1E1D1B]">
                Modelo de Vídeo
              </label>
              <select
                id="video-model"
                ref={modelSelectRef}
                value={model}
                onChange={(event) => setModel(event.target.value)}
                className={selectClass}
              >
                {modelOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
                Modelos com capacidade de vídeo vêm do inventário do servidor.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Resolução &amp; Proporção</span>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={aspect === option.id}
                    onClick={() => setAspect(option.id)}
                    className={`rounded-lg border px-2 py-1 text-[11px] ${
                      aspect === option.id
                        ? 'border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                        : 'border-[#E5E0D6] bg-white text-[#4A4640] hover:border-[#CFC9BD]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <select
                aria-label="Resolução de saída"
                value={resolution}
                onChange={(event) => setResolution(event.target.value as '720p' | '1080p')}
                className={selectClass}
              >
                <option value="1080p">1080p (Full HD)</option>
                <option value="720p">720p (Mais rápido)</option>
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Parâmetros de Vídeo</span>
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="w-[74px] shrink-0 text-[#6E6A63]">Duração</span>
                <input
                  type="range"
                  aria-label="Duração"
                  min={0}
                  max={DURATIONS.length - 1}
                  step={1}
                  value={durationIndex}
                  onChange={(event) => setDuration(DURATIONS[Number(event.target.value)])}
                  className="min-w-0 flex-1 accent-[#B49A86]"
                />
                <span className="w-[86px] shrink-0 text-right font-medium text-[#1E1D1B]">
                  {duration.replace('s', '')} segundos
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="w-[74px] shrink-0 text-[#6E6A63]">Taxa</span>
                <select
                  aria-label="Taxa de quadros"
                  value={fps}
                  onChange={(event) => setFps(event.target.value)}
                  className={selectClass}
                >
                  <option>24 fps</option>
                  <option>30 fps</option>
                  <option>60 fps</option>
                </select>
              </div>
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="w-[74px] shrink-0 text-[#6E6A63]">Movimento</span>
                <input
                  type="range"
                  aria-label="Movimento"
                  min={0}
                  max={10}
                  step={0.5}
                  value={0}
                  disabled
                  title="O backend de vídeo não expõe controle de movimento; use o prompt."
                  className="min-w-0 flex-1 accent-[#B49A86] disabled:opacity-50"
                />
                <span className="w-[86px] shrink-0 text-right font-medium text-[#8C877E]">
                  via prompt
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="w-[74px] shrink-0 text-[#6E6A63]">Qualidade</span>
                <input
                  type="range"
                  aria-label="Qualidade"
                  min={0}
                  max={50}
                  step={1}
                  value={0}
                  disabled
                  title="A qualidade é definida pelo modelo/provedor de vídeo."
                  className="min-w-0 flex-1 accent-[#B49A86] disabled:opacity-50"
                />
                <span className="w-[86px] shrink-0 text-right font-medium text-[#8C877E]">
                  do provedor
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">Controle de Câmera</span>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Movimento de câmera"
                  value={cameraMove}
                  onChange={(event) => setCameraMove(event.target.value)}
                  className={selectClass}
                >
                  {CAMERA_MOVES.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
                <select
                  aria-label="Enquadramento"
                  value={framing}
                  onChange={(event) => setFraming(event.target.value)}
                  className={selectClass}
                >
                  {FRAMINGS.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              </div>
              <p className="m-0 text-[10px] text-[#8C877E]">
                Câmera e enquadramento são anexados ao prompt enviado ao modelo.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[#1E1D1B]">
                Referência Visual (Imagem-to-Vídeo)
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => void handleReferenceFile(event)}
              />
              {reference ? (
                <div className="flex items-center gap-2 rounded-xl border border-[#E5E0D6] bg-white px-2 py-1.5">
                  <img
                    src={reference.dataUrl}
                    alt="Referência visual selecionada"
                    className="h-9 w-9 rounded-lg border border-[#E5E0D6] object-cover"
                  />
                  <span className="min-w-0 flex-1 truncate text-[11px] text-[#4A4640]">
                    {reference.name}
                  </span>
                  <button
                    type="button"
                    aria-label="Remover imagem inicial"
                    onClick={() => setReference(null)}
                    className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-2 rounded-xl border border-dashed border-[#D6D0C4] bg-white px-3 py-2.5 text-[11.5px] text-[#8C877E] hover:border-[#CFC9BD]"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Arrastar imagem ou quadro de referência
                </button>
              )}
            </div>

            <div className="mt-auto flex flex-col gap-1 border-t border-[#EFECE5] pt-3 text-[11px] text-[#8C877E]">
              <span className="flex items-center gap-1.5">
                <Wand2 className="h-3 w-3" aria-hidden="true" />
                {selected?.status === 'running'
                  ? `Render em andamento: ${selected.progressMessage || 'processando'}`
                  : 'Nenhum render em andamento'}
              </span>
              <span>
                Hardware:{' '}
                <strong className="font-medium text-[#6E6A63]">
                  {activeProfile
                    ? `${activeProfile.gpu_name || 'GPU local'} · ${activeProfile.vram_gb ?? '?'} GB VRAM`
                    : 'perfil de hardware não informado'}
                </strong>
              </span>
              <span className="flex items-center gap-1.5">
                <Badge tone={selectedReady ? 'success' : 'neutral'}>
                  {selected ? VIDEO_STATUS_LABEL[selected.status] : 'sem vídeo'}
                </Badge>
                {selected ? (
                  <span className="text-[10px]">
                    {shortModelName(selected.model)} · {formatMediaDate(selected.createdAt)}
                  </span>
                ) : null}
              </span>
            </div>
          </aside>
        </div>

        {/* Galeria de vídeos gerados */}
        <section className="pb-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-medium text-[#1E1D1B]">
              Vídeos Gerados{' '}
              <span className="font-normal text-[#8C877E]">• {videos.length} clipes</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void load();
              }}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11.5px] text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> Atualizar
            </button>
          </div>

          {loading && videos.length === 0 ? (
            <div className="flex items-center gap-2 text-[12px] text-[#8C877E]">
              <Spinner label="Carregando vídeos" /> Carregando vídeos…
            </div>
          ) : videos.length === 0 ? (
            <EmptyState
              icon={<Film size={22} aria-hidden="true" />}
              title="Nenhum vídeo gerado"
              description="Descreva a cena no prompt e clique em Gerar Vídeo. Os clipes desta sessão aparecem aqui."
            />
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {videos.map((job) => {
                const active = job.id === selected?.id;
                return (
                  <div
                    key={job.id}
                    className={`flex items-center gap-2 rounded-xl border bg-[#FDFBF7] px-2.5 py-2 ${
                      active ? 'border-[#D98A6C]' : 'border-[#EAE6DF]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(job.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EFECE5] text-[#6E6A63]">
                        <Film className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[11.5px] font-medium text-[#1E1D1B]">
                          {job.prompt || 'Clipe gerado'}
                        </span>
                        <span className="block text-[10px] text-[#8C877E]">
                          {job.aspectRatio} · {job.duration} · {VIDEO_STATUS_LABEL[job.status]} ·{' '}
                          {formatMediaDate(job.createdAt)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label="Baixar vídeo"
                      disabled={job.status !== 'completed' && !job.videoUrl}
                      onClick={() => void handleDownload(job)}
                      className="rounded-lg border border-[#E5E0D6] bg-white p-1 text-[#6E6A63] hover:border-[#CFC9BD] disabled:opacity-40"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Excluir vídeo"
                      disabled={deletingId === job.id}
                      onClick={() => void handleDelete(job)}
                      className="rounded-lg border border-[#E5E0D6] bg-white p-1 text-[#6E6A63] hover:border-[#E8C3BE] hover:text-[#B4473A] disabled:opacity-40"
                    >
                      {deletingId === job.id ? (
                        <Spinner label="Excluindo" className="h-3 w-3" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {fullscreenOpen && selected && selectedReady ? (
        <Modal
          title="Prévia do vídeo"
          description={`${selected.aspectRatio} · ${selected.duration} · ${selected.resolution}`}
          onClose={() => setFullscreenOpen(false)}
          size="lg"
        >
          <video
            src={selected.videoUrl || `/api/v1${videoFilePath(selected.id)}`}
            controls
            autoPlay
            playsInline
            className="max-h-[70vh] w-full rounded-xl bg-black"
          />
        </Modal>
      ) : null}
    </main>
  );
}
